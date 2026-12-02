/* Pure ES5 Performance Engine + Profiler + Per-App FPS Controller */
(function (global) {
  /* 1. Fast Aligned Uint16 / Uint32 Memory Access */
  var testBuf = new ArrayBuffer(4);
  new Uint32Array(testBuf)[0] = 0x01020304;
  var isLE = (new Uint8Array(testBuf)[0] === 4);

  if (isLE && typeof global.EmuMemory === "function") {
    var OrigEmuMemory = global.EmuMemory;
    global.EmuMemory = function (totalSize) {
      var m = new OrigEmuMemory(totalSize);
      m.u16 = new Uint16Array(m.buffer);
      m.u32 = new Uint32Array(m.buffer);
      return m;
    };
    global.EmuMemory.prototype = OrigEmuMemory.prototype;

    EmuMemory.prototype.r16 = function (addr) {
      addr = addr >>> 0;
      if (addr + 1 >= this.size) return 0;
      return (addr & 1) === 0 ? this.u16[addr >>> 1] : (this.u8[addr] | (this.u8[addr + 1] << 8));
    };
    EmuMemory.prototype.r32 = function (addr) {
      addr = addr >>> 0;
      if (addr + 3 >= this.size) return 0;
      return (addr & 3) === 0 ? this.u32[addr >>> 2] : ((this.u8[addr] | (this.u8[addr + 1] << 8) | (this.u8[addr + 2] << 16) | (this.u8[addr + 3] << 24)) >>> 0);
    };
    EmuMemory.prototype.w16 = function (addr, val) {
      addr = addr >>> 0;
      if (addr + 1 < this.size) {
        if ((addr & 1) === 0) this.u16[addr >>> 1] = val;
        else { this.u8[addr] = val & 0xFF; this.u8[addr + 1] = (val >>> 8) & 0xFF; }
      }
    };
    EmuMemory.prototype.w32 = function (addr, val) {
      addr = addr >>> 0;
      if (addr + 3 < this.size) {
        if ((addr & 3) === 0) this.u32[addr >>> 2] = val;
        else {
          this.u8[addr] = val & 0xFF; this.u8[addr + 1] = (val >>> 8) & 0xFF;
          this.u8[addr + 2] = (val >>> 16) & 0xFF; this.u8[addr + 3] = (val >>> 24) & 0xFF;
        }
      }
    };
  }

  /* 2. Zero-Allocation CPU State Pool */
  ArmCpu.prototype.pushCpu = function () {
    if (!this.stackPool) this.stackPool = [];
    var st = this.stackPool.length > 0 ? this.stackPool.pop() : { r: new Uint32Array(16), cpsr: 0 };
    st.r.set(this.r);
    st.cpsr = this.getCPSR();
    this.stackStack.push(st);
  };
  ArmCpu.prototype.popCpu = function () {
    if (this.stackStack.length > 0) {
      var st = this.stackStack.pop();
      this.r.set(st.r);
      this.setCPSR(st.cpsr);
      if (this.stackPool) this.stackPool.push(st);
    }
  };

  function imul32Fast(a, b) {
    var ah = (a >>> 16) & 0xFFFF, al = a & 0xFFFF;
    var bh = (b >>> 16) & 0xFFFF, bl = b & 0xFFFF;
    return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0)) | 0;
  }

  /* 3. Fast Unified stepArm (Zero Wrapper, Inlined Memory) */
  ArmCpu.prototype.stepArm = function (pc, op) {
    var mem = this.mem, u8 = mem.u8, u32 = mem.u32, u16 = mem.u16, msz = mem.size, r = this.r;
    if (op === undefined) op = (u32 && (pc & 3) === 0 && pc + 3 < msz) ? u32[pc >>> 2] : mem.r32(pc);
    var cond = (op >>> 28) & 0xF;

    if (cond === 0xF) {
      if (((op >>> 25) & 7) === 5) {
        r[14] = (pc + 4) >>> 0;
        this.flagT = 1;
        r[15] = ((pc + 8 + ((op << 8) >> 6) + (((op >>> 24) & 1) << 1)) & ~1) >>> 0;
        return;
      }
      r[15] = (pc + 4) >>> 0;
      return;
    }

    if (cond !== 14 && !this.condPass(cond)) {
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* QADD / QSUB / QDADD / QDSUB */
    if ((op & 0x0F900FF0) === 0x01000050) {
      var qOp = (op >>> 21) & 3;
      var qa = r[op & 0xF] | 0, qb = r[(op >>> 16) & 0xF] | 0;
      if (qOp === 2 || qOp === 3) {
        qb = qb * 2;
        if (qb > 2147483647) qb = 2147483647; else if (qb < -2147483648) qb = -2147483648;
      }
      var qsum = (qOp === 0 || qOp === 2) ? (qa + qb) : (qa - qb);
      if (qsum > 2147483647) qsum = 2147483647; else if (qsum < -2147483648) qsum = -2147483648;
      r[(op >>> 12) & 0xF] = qsum >>> 0;
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* SMLAxy / SMULxy */
    if ((op & 0x0F900090) === 0x01000080 && (op & 0x00600000) !== 0x00200000) {
      var sub = (op >>> 21) & 3;
      var vx = r[op & 0xF], vy = r[(op >>> 8) & 0xF];
      var sx = (((op >>> 5) & 1 ? (vx >>> 16) : vx) << 16) >> 16;
      var sy = (((op >>> 6) & 1 ? (vy >>> 16) : vy) << 16) >> 16;
      if (sub === 0) { r[(op >>> 16) & 0xF] = (sx * sy + (r[(op >>> 12) & 0xF] | 0)) >>> 0; r[15] = (pc + 4) >>> 0; return; }
      if (sub === 3) { r[(op >>> 16) & 0xF] = (sx * sy) >>> 0; r[15] = (pc + 4) >>> 0; return; }
    }

    /* BX / BLX Rm */
    if ((op & 0x0FFFFFD0) === 0x012FFF10) {
      var bRm = op & 0xF;
      var target = (bRm === 15) ? ((pc + 8) >>> 0) : r[bRm];
      if ((op & 0x20) !== 0) r[14] = (pc + 4) >>> 0;
      this.writePC(target, true);
      return;
    }

    /* CLZ */
    if ((op & 0x0FFF0FF0) === 0x016F0F10) {
      var cRm = op & 0xF, vClz = ((cRm === 15) ? ((pc + 8) >>> 0) : r[cRm]) >>> 0, cnt = 0;
      if (vClz === 0) cnt = 32;
      else while ((vClz & 0x80000000) === 0) { vClz = (vClz << 1) >>> 0; cnt++; }
      r[(op >>> 12) & 0xF] = cnt;
      r[15] = (pc + 4) >>> 0;
      return;
    }

    var bits27_25 = (op >>> 25) & 7;

    /* B / BL */
    if (bits27_25 === 5) {
      if ((op >>> 24) & 1) r[14] = (pc + 4) >>> 0;
      r[15] = (pc + 8 + ((op << 8) >> 6)) >>> 0;
      return;
    }
    if (((op >>> 24) & 0xF) === 0xF) { r[15] = (pc + 4) >>> 0; return; }

    /* LDM / STM */
    if (bits27_25 === 4) {
      var P = (op >>> 24) & 1, U = (op >>> 23) & 1, W = (op >>> 21) & 1, L = (op >>> 20) & 1;
      var rn = (op >>> 16) & 0xF, rlist = op & 0xFFFF, base = r[rn] >>> 0, count = 0, i;
      for (i = 0; i < 16; i++) if ((rlist >>> i) & 1) count++;
      var startAddr = (U ? (P ? base + 4 : base) : (P ? base - count * 4 : base - count * 4 + 4)) >>> 0;
      var newBase = (U ? (base + count * 4) : (base - count * 4)) >>> 0;
      var cur = startAddr, wrotePC = false;
      for (i = 0; i < 16; i++) {
        if ((rlist >>> i) & 1) {
          if (L) {
            var loaded = (u32 && (cur & 3) === 0 && cur + 3 < msz) ? u32[cur >>> 2] : mem.r32(cur);
            if (i === 15) { this.writePC(loaded, true); wrotePC = true; } else r[i] = loaded;
          } else {
            var sv = (i === 15) ? ((pc + 12) >>> 0) : r[i];
            if (u32 && (cur & 3) === 0 && cur + 3 < msz) u32[cur >>> 2] = sv; else mem.w32(cur, sv);
          }
          cur = (cur + 4) >>> 0;
        }
      }
      if (W && !(L && ((rlist >>> rn) & 1))) r[rn] = newBase;
      if (!wrotePC) r[15] = (pc + 4) >>> 0;
      return;
    }

    /* MUL / MLA */
    if ((op & 0x0FC000F0) === 0x00000090) {
      var mres = imul32Fast(r[op & 0xF] | 0, r[(op >>> 8) & 0xF] | 0);
      if ((op >>> 21) & 1) mres = (mres + (r[(op >>> 12) & 0xF] | 0)) | 0;
      var rdM = (op >>> 16) & 0xF;
      r[rdM] = mres >>> 0;
      if ((op >>> 20) & 1) { this.flagN = (r[rdM] >>> 31) & 1; this.flagZ = r[rdM] === 0 ? 1 : 0; }
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* UMULL / UMLAL / SMULL / SMLAL */
    if ((op & 0x0F8000F0) === 0x00800090) {
      var signedL = (op >>> 22) & 1, accL = (op >>> 21) & 1, sL = (op >>> 20) & 1;
      var rdHi = (op >>> 16) & 0xF, rdLo = (op >>> 12) & 0xF;
      var p64 = signedL ? mul64s(r[op & 0xF] | 0, r[(op >>> 8) & 0xF] | 0) : mul64u(r[op & 0xF], r[(op >>> 8) & 0xF]);
      if (accL) p64 = add64(p64[0], p64[1], r[rdLo], r[rdHi]);
      r[rdLo] = p64[0]; r[rdHi] = p64[1];
      if (sL) { this.flagN = (p64[1] >>> 31) & 1; this.flagZ = (p64[0] === 0 && p64[1] === 0) ? 1 : 0; }
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* SWP / SWPB */
    if ((op & 0x0FB00FF0) === 0x01000090) {
      var swpB = (op >>> 22) & 1, swpAdr = r[(op >>> 16) & 0xF];
      var swpOld = swpB ? mem.r8(swpAdr) : mem.r32(swpAdr);
      if (swpB) mem.w8(swpAdr, r[op & 0xF]); else mem.w32(swpAdr, r[op & 0xF]);
      r[(op >>> 12) & 0xF] = swpOld;
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* LDRD / STRD */
    if ((op & 0x0E1000D0) === 0x000000D0) {
      var dP = (op >>> 24) & 1, dU = (op >>> 23) & 1, dI = (op >>> 22) & 1, dW = (op >>> 21) & 1;
      var dRn = (op >>> 16) & 0xF, dRd = (op >>> 12) & 0xF, isStrd = ((op >>> 5) & 1) === 1;
      var dOff = dI ? (((op >>> 4) & 0xF0) | (op & 0xF)) : (r[op & 0xF] >>> 0);
      var dBase = (dRn === 15) ? ((pc + 8) >>> 0) : (r[dRn] >>> 0);
      var dWb = dU ? (dBase + dOff) : (dBase - dOff);
      var dAddr = (dP ? dWb : dBase) >>> 0;
      if (isStrd) { mem.w32(dAddr, r[dRd]); mem.w32((dAddr + 4) >>> 0, r[(dRd + 1) & 0xF]); }
      else { r[dRd] = mem.r32(dAddr); r[(dRd + 1) & 0xF] = mem.r32((dAddr + 4) >>> 0); }
      if ((!dP || dW) && dRn !== 15 && (isStrd || (dRd !== dRn && ((dRd + 1) & 0xF) !== dRn))) r[dRn] = dWb >>> 0;
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* Halfword / Signed Byte */
    if (bits27_25 === 0 && (op & 0x90) === 0x90 && (op & 0x60) !== 0) {
      var hP = (op >>> 24) & 1, hU = (op >>> 23) & 1, hI = (op >>> 22) & 1, hW = (op >>> 21) & 1, hL = (op >>> 20) & 1;
      var hRn = (op >>> 16) & 0xF, hRd = (op >>> 12) & 0xF, hSH = (op >>> 5) & 3, hRm = op & 0xF;
      var hOff = hI ? (((op >>> 4) & 0xF0) | hRm) : (hRm === 15 ? ((pc + 8) >>> 0) : r[hRm]);
      var hBase = (hRn === 15) ? ((pc + 8) >>> 0) : r[hRn];
      var hWb = hU ? (hBase + hOff) : (hBase - hOff);
      var hAddr = (hP ? hWb : hBase) >>> 0;
      var hWrotePC = false;
      if (hL) {
        var hVal = (hSH === 1) ? ((u16 && (hAddr & 1) === 0 && hAddr + 1 < msz) ? u16[hAddr >>> 1] : mem.r16(hAddr))
                               : (hSH === 2 ? (mem.r8s(hAddr) >>> 0) : (mem.r16s(hAddr) >>> 0));
        if (hRd === 15) { this.writePC(hVal, true); hWrotePC = true; } else r[hRd] = hVal;
      } else if (hSH === 1) {
        mem.w16(hAddr, (hRd === 15) ? ((pc + 8) >>> 0) : r[hRd]);
      }
      if ((!hP || hW) && hRn !== 15 && !(hL && hRd === hRn)) r[hRn] = hWb >>> 0;
      if (!hWrotePC) r[15] = (pc + 4) >>> 0;
      return;
    }

    /* MRS / MSR */
    if ((op & 0x0FBF0FFF) === 0x010F0000) { r[(op >>> 12) & 0xF] = this.getCPSR(); r[15] = (pc + 4) >>> 0; return; }
    if ((op & 0x0DB0F000) === 0x0120F000) {
      var msrVal = (op & 0x02000000)
        ? ((((op & 0xFF) >>> (((op >>> 8) & 0xF) * 2)) | ((op & 0xFF) << (32 - ((op >>> 8) & 0xF) * 2))) >>> 0)
        : ((op & 0xF) === 15 ? ((pc + 8) >>> 0) : r[op & 0xF]);
      if ((op >>> 19) & 1) this.setCPSR(((this.getCPSR() & 0x0FFFFFFF) | (msrVal & 0xF0000000)) >>> 0);
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* Data Processing */
    if (bits27_25 === 0 || bits27_25 === 1) {
      var dpI = (op >>> 25) & 1, opcode = (op >>> 21) & 0xF, dpS = (op >>> 20) & 1;
      var dpRn = (op >>> 16) & 0xF, dpRd = (op >>> 12) & 0xF;
      var op1 = (dpRn === 15) ? ((pc + 8) >>> 0) : r[dpRn];
      var op2 = 0, shiftCarry = this.flagC;

      if (dpI) {
        var rot = ((op >>> 8) & 0xF) * 2, imm = op & 0xFF;
        if (rot === 0) op2 = imm;
        else { op2 = ((imm >>> rot) | (imm << (32 - rot))) >>> 0; shiftCarry = (op2 >>> 31) & 1; }
      } else {
        var dpRm = op & 0xF, stype = (op >>> 5) & 3, isRegSh = (op >>> 4) & 1;
        var rmVal = (dpRm === 15) ? ((pc + (isRegSh ? 12 : 8)) >>> 0) : r[dpRm];
        if (isRegSh && dpRn === 15) op1 = (pc + 12) >>> 0;
        var amt = isRegSh ? (r[(op >>> 8) & 0xF] & 0xFF) : ((op >>> 7) & 0x1F);
        if (amt === 0 && !isRegSh && stype === 0) {
          op2 = rmVal >>> 0;
        } else {
          var sr = this.shiftVal(rmVal, stype, amt, isRegSh === 1);
          op2 = sr[0]; shiftCarry = sr[1];
        }
      }

      var res = 0, writeRd = true, arith = false;
      switch (opcode) {
        case 0:  res = (op1 & op2) >>> 0; break;
        case 1:  res = (op1 ^ op2) >>> 0; break;
        case 2:  res = this.sub32(op1, op2, dpS); arith = true; break;
        case 3:  res = this.sub32(op2, op1, dpS); arith = true; break;
        case 4:  res = this.add32(op1, op2, dpS); arith = true; break;
        case 5:  res = this.adc32(op1, op2, this.flagC, dpS); arith = true; break;
        case 6:  res = this.sbc32(op1, op2, this.flagC, dpS); arith = true; break;
        case 7:  res = this.sbc32(op2, op1, this.flagC, dpS); arith = true; break;
        case 8:  res = (op1 & op2) >>> 0; writeRd = false; break;
        case 9:  res = (op1 ^ op2) >>> 0; writeRd = false; break;
        case 10: res = this.sub32(op1, op2, true); writeRd = false; arith = true; break;
        case 11: res = this.add32(op1, op2, true); writeRd = false; arith = true; break;
        case 12: res = (op1 | op2) >>> 0; break;
        case 13: res = op2 >>> 0; break;
        case 14: res = (op1 & (~op2)) >>> 0; break;
        case 15: res = (~op2) >>> 0; break;
      }
      if (dpS && !arith) { this.flagN = (res >>> 31) & 1; this.flagZ = res === 0 ? 1 : 0; this.flagC = shiftCarry; }
      if (writeRd) {
        if (dpRd === 15) { this.writePC(res, false); return; }
        r[dpRd] = res;
      }
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* Single Data Transfer */
    if (bits27_25 === 2 || bits27_25 === 3) {
      var lP = (op >>> 24) & 1, lU = (op >>> 23) & 1, lB = (op >>> 22) & 1, lW = (op >>> 21) & 1, lL = (op >>> 20) & 1;
      var lRn = (op >>> 16) & 0xF, lRd = (op >>> 12) & 0xF;
      var lOff = (bits27_25 === 2) ? (op & 0xFFF) : this.shiftVal(r[op & 0xF], (op >>> 5) & 3, (op >>> 7) & 0x1F, false)[0];
      var lBase = (lRn === 15) ? ((pc + 8) >>> 0) : r[lRn];
      var lWb = lU ? (lBase + lOff) : (lBase - lOff);
      var lAddr = (lP ? lWb : lBase) >>> 0;
      var lWrotePC = false;

      if (lL) {
        var lVal = lB ? (lAddr < msz ? u8[lAddr] : 0) : ((u32 && (lAddr & 3) === 0 && lAddr + 3 < msz) ? u32[lAddr >>> 2] : mem.r32(lAddr));
        if (lRd === 15) { this.writePC(lVal, true); lWrotePC = true; } else r[lRd] = lVal;
      } else {
        var sVal = (lRd === 15) ? ((pc + 12) >>> 0) : r[lRd];
        if (lB) { if (lAddr < msz) u8[lAddr] = sVal & 0xFF; }
        else if (u32 && (lAddr & 3) === 0 && lAddr + 3 < msz) u32[lAddr >>> 2] = sVal;
        else mem.w32(lAddr, sVal);
      }
      if ((!lP || lW) && lRn !== 15 && !(lL && lRd === lRn)) r[lRn] = lWb >>> 0;
      if (!lWrotePC) r[15] = (pc + 4) >>> 0;
      return;
    }

    r[15] = (pc + 4) >>> 0;
  };

  /* 4. Fast Pre-fetched stepThumb (Inlined Memory) */
  ArmCpu.prototype.stepThumb = function (pc, insn) {
    var mem = this.mem, u8 = mem.u8, u16 = mem.u16, u32 = mem.u32, msz = mem.size, r = this.r;
    if (insn === undefined) insn = (u16 && (pc & 1) === 0 && pc + 1 < msz) ? u16[pc >>> 1] : mem.r16(pc);
    var top5 = (insn >>> 11) & 0x1F;
    var top6 = (insn >>> 10) & 0x3F;
    var rd, rn, rs, imm, addr, res, val, cond, rlist, i, sr;

    if (top5 <= 2) {
      imm = (insn >>> 6) & 0x1F; rs = (insn >>> 3) & 7; rd = insn & 7;
      if (top5 === 0 && imm === 0) {
        val = r[rs] >>> 0; r[rd] = val;
      } else {
        sr = this.shiftVal(r[rs], top5, imm, false);
        val = sr[0]; r[rd] = val; this.flagC = sr[1];
      }
      this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0;
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 3) {
      var f2Op = (insn >>> 9) & 1, f2I = (insn >>> 10) & 1;
      rn = (insn >>> 6) & 7; rs = (insn >>> 3) & 7; rd = insn & 7;
      var rhs = f2I ? rn : r[rn];
      r[rd] = f2Op ? this.sub32(r[rs], rhs, true) : this.add32(r[rs], rhs, true);
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 >= 4 && top5 <= 7) {
      var f3Op = (insn >>> 11) & 3; rd = (insn >>> 8) & 7; imm = insn & 0xFF;
      if (f3Op === 0) { r[rd] = imm; this.flagN = 0; this.flagZ = imm === 0 ? 1 : 0; }
      else if (f3Op === 1) this.sub32(r[rd], imm, true);
      else if (f3Op === 2) r[rd] = this.add32(r[rd], imm, true);
      else r[rd] = this.sub32(r[rd], imm, true);
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top6 === 16) {
      var aluOp = (insn >>> 6) & 0xF; rs = (insn >>> 3) & 7; rd = insn & 7;
      var a = r[rd], b = r[rs];
      switch (aluOp) {
        case 0:  val = (a & b) >>> 0; r[rd] = val; this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0; break;
        case 1:  val = (a ^ b) >>> 0; r[rd] = val; this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0; break;
        case 2:  sr = this.shiftVal(a, 0, b & 0xFF, true); r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
        case 3:  sr = this.shiftVal(a, 1, b & 0xFF, true); r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
        case 4:  sr = this.shiftVal(a, 2, b & 0xFF, true); r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
        case 5:  r[rd] = this.adc32(a, b, this.flagC, true); break;
        case 6:  r[rd] = this.sbc32(a, b, this.flagC, true); break;
        case 7:  sr = this.shiftVal(a, 3, b & 0xFF, true); r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
        case 8:  val = (a & b) >>> 0; this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0; break;
        case 9:  r[rd] = this.sub32(0, b, true); break;
        case 10: this.sub32(a, b, true); break;
        case 11: this.add32(a, b, true); break;
        case 12: val = (a | b) >>> 0; r[rd] = val; this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0; break;
        case 13: val = imul32Fast(a | 0, b | 0) >>> 0; r[rd] = val; this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0; break;
        case 14: val = (a & (~b)) >>> 0; r[rd] = val; this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0; break;
        case 15: val = (~b) >>> 0; r[rd] = val; this.flagN = (val >>> 31) & 1; this.flagZ = val === 0 ? 1 : 0; break;
      }
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top6 === 17) {
      var f5Op = (insn >>> 8) & 3, h1 = (insn >>> 7) & 1, h2 = (insn >>> 6) & 1;
      rs = ((insn >>> 3) & 7) | (h2 << 3); rd = (insn & 7) | (h1 << 3);
      var srcVal = (rs === 15) ? ((pc + 4) >>> 0) : r[rs];
      if (f5Op === 3) { if (h1) r[14] = (pc + 2) | 1; this.writePC(srcVal, true); return; }
      if (f5Op === 0) {
        res = (((rd === 15) ? ((pc + 4) >>> 0) : r[rd]) + srcVal) >>> 0;
        if (rd === 15) { this.writePC(res, false); return; }
        r[rd] = res;
      } else if (f5Op === 1) {
        this.sub32((rd === 15) ? ((pc + 4) >>> 0) : r[rd], srcVal, true);
      } else if (f5Op === 2) {
        if (rd === 15) { this.writePC(srcVal, false); return; }
        r[rd] = srcVal;
      }
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 9) {
      addr = (((pc + 4) & ~3) + ((insn & 0xFF) << 2)) >>> 0;
      r[(insn >>> 8) & 7] = (u32 && (addr & 3) === 0 && addr + 3 < msz) ? u32[addr >>> 2] : mem.r32(addr);
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 10 || top5 === 11) {
      addr = (r[(insn >>> 3) & 7] + r[(insn >>> 6) & 7]) >>> 0; rd = insn & 7;
      if (((insn >>> 9) & 1) === 0) {
        var f7L = (insn >>> 11) & 1, f7B = (insn >>> 10) & 1;
        if (f7L) r[rd] = f7B ? (addr < msz ? u8[addr] : 0) : ((u32 && (addr & 3) === 0 && addr + 3 < msz) ? u32[addr >>> 2] : mem.r32(addr));
        else if (f7B) { if (addr < msz) u8[addr] = r[rd] & 0xFF; }
        else if (u32 && (addr & 3) === 0 && addr + 3 < msz) u32[addr >>> 2] = r[rd]; else mem.w32(addr, r[rd]);
      } else {
        var f8HS = (insn >>> 10) & 3;
        if (f8HS === 0) mem.w16(addr, r[rd]);
        else if (f8HS === 1) r[rd] = mem.r8s(addr) >>> 0;
        else if (f8HS === 2) r[rd] = (u16 && (addr & 1) === 0 && addr + 1 < msz) ? u16[addr >>> 1] : mem.r16(addr);
        else r[rd] = mem.r16s(addr) >>> 0;
      }
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 >= 12 && top5 <= 15) {
      var f9B = (insn >>> 12) & 1, f9L = (insn >>> 11) & 1;
      imm = (insn >>> 6) & 0x1F; addr = (r[(insn >>> 3) & 7] + (f9B ? imm : (imm << 2))) >>> 0; rd = insn & 7;
      if (f9L) r[rd] = f9B ? (addr < msz ? u8[addr] : 0) : ((u32 && (addr & 3) === 0 && addr + 3 < msz) ? u32[addr >>> 2] : mem.r32(addr));
      else if (f9B) { if (addr < msz) u8[addr] = r[rd] & 0xFF; }
      else if (u32 && (addr & 3) === 0 && addr + 3 < msz) u32[addr >>> 2] = r[rd]; else mem.w32(addr, r[rd]);
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 16 || top5 === 17) {
      addr = (r[(insn >>> 3) & 7] + (((insn >>> 6) & 0x1F) << 1)) >>> 0; rd = insn & 7;
      if ((insn >>> 11) & 1) r[rd] = (u16 && (addr & 1) === 0 && addr + 1 < msz) ? u16[addr >>> 1] : mem.r16(addr);
      else mem.w16(addr, r[rd]);
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 18 || top5 === 19) {
      addr = (r[13] + ((insn & 0xFF) << 2)) >>> 0; rd = (insn >>> 8) & 7;
      if ((insn >>> 11) & 1) r[rd] = (u32 && (addr & 3) === 0 && addr + 3 < msz) ? u32[addr >>> 2] : mem.r32(addr);
      else if (u32 && (addr & 3) === 0 && addr + 3 < msz) u32[addr >>> 2] = r[rd]; else mem.w32(addr, r[rd]);
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 20 || top5 === 21) {
      imm = (insn & 0xFF) << 2;
      r[(insn >>> 8) & 7] = ((insn >>> 11) & 1) ? ((r[13] + imm) >>> 0) : ((((pc + 4) & ~3) + imm) >>> 0);
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 22 || top5 === 23) {
      if (((insn >>> 8) & 0xF) === 0) {
        imm = (insn & 0x7F) << 2;
        r[13] = ((insn >>> 7) & 1) ? ((r[13] - imm) >>> 0) : ((r[13] + imm) >>> 0);
        r[15] = (pc + 2) >>> 0; return;
      }
      if ((insn & 0x0600) === 0x0400) {
        var f14L = (insn >>> 11) & 1, f14R = (insn >>> 8) & 1; rlist = insn & 0xFF;
        var sp = r[13] >>> 0, wrotePC = false;
        if (!f14L) {
          if (f14R) { sp = (sp - 4) >>> 0; if (u32 && (sp & 3) === 0 && sp + 3 < msz) u32[sp >>> 2] = r[14]; else mem.w32(sp, r[14]); }
          for (i = 7; i >= 0; i--) if ((rlist >>> i) & 1) {
            sp = (sp - 4) >>> 0; if (u32 && (sp & 3) === 0 && sp + 3 < msz) u32[sp >>> 2] = r[i]; else mem.w32(sp, r[i]);
          }
        } else {
          for (i = 0; i < 8; i++) if ((rlist >>> i) & 1) {
            r[i] = (u32 && (sp & 3) === 0 && sp + 3 < msz) ? u32[sp >>> 2] : mem.r32(sp); sp = (sp + 4) >>> 0;
          }
          if (f14R) {
            val = (u32 && (sp & 3) === 0 && sp + 3 < msz) ? u32[sp >>> 2] : mem.r32(sp);
            sp = (sp + 4) >>> 0; this.writePC(val, true); wrotePC = true;
          }
        }
        r[13] = sp; if (!wrotePC) r[15] = (pc + 2) >>> 0; return;
      }
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 24 || top5 === 25) {
      var f15L = (insn >>> 11) & 1, f15Rb = (insn >>> 8) & 7; rlist = insn & 0xFF; addr = r[f15Rb] >>> 0;
      for (i = 0; i < 8; i++) if ((rlist >>> i) & 1) {
        if (f15L) r[i] = (u32 && (addr & 3) === 0 && addr + 3 < msz) ? u32[addr >>> 2] : mem.r32(addr);
        else if (u32 && (addr & 3) === 0 && addr + 3 < msz) u32[addr >>> 2] = r[i]; else mem.w32(addr, r[i]);
        addr = (addr + 4) >>> 0;
      }
      if (!(f15L && ((rlist >>> f15Rb) & 1))) r[f15Rb] = addr;
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 26 || top5 === 27) {
      cond = (insn >>> 8) & 0xF;
      if (cond !== 0xF && this.condPass(cond)) { r[15] = (pc + 4 + (((insn & 0xFF) << 24) >> 23)) >>> 0; return; }
      r[15] = (pc + 2) >>> 0; return;
    }
    if (top5 === 28) { r[15] = (pc + 4 + (((insn & 0x7FF) << 21) >> 20)) >>> 0; return; }
    if (top5 === 30) { r[14] = (pc + 4 + (((insn & 0x7FF) << 21) >> 9)) >>> 0; r[15] = (pc + 2) >>> 0; return; }
    if (top5 === 31 || top5 === 29) {
      var tgt = (r[14] + ((insn & 0x7FF) << 1)) >>> 0;
      r[14] = (pc + 2) | 1;
      if (top5 === 29) { this.flagT = 0; r[15] = (tgt & ~3) >>> 0; } else r[15] = (tgt & ~1) >>> 0;
      return;
    }
    r[15] = (pc + 2) >>> 0;
  };

  /* 5. Fast runCpu + CPU Cycle Profiler */
  ArmCpu.prototype.runCpu = function (entry, args, maxCycles) {
    args = args || [];
    maxCycles = maxCycles || 50000000;
    var r = this.r, mem = this.mem, u16 = mem.u16, u32 = mem.u32;
    var i;
    for (i = 0; i < args.length && i < 4; i++) r[i] = args[i] >>> 0;
    var extra = args.length > 4 ? (args.length - 4) : 0;
    for (i = args.length - 1; i >= 4; i--) {
      r[13] = (r[13] - 4) >>> 0;
      mem.w32(r[13], args[i] >>> 0);
    }
    r[14] = this.idleAddr >>> 0;
    this.writePC(entry >>> 0, true);

    this.runDepth = (this.runDepth || 0) + 1;
    var myDepth = this.runDepth;
    var startCycles = this.cycles;
    var stubStart = this.stubStart, stubEnd = this.stubEnd;
    var idlePC = this.idleAddr & ~1, stubHandler = this.stubHandler;

    while (this.runDepth >= myDepth && (this.cycles - startCycles) < maxCycles) {
      var pc = r[15] >>> 0;
      if (pc < 0x1000) {
        this.dumpState("CPU ERROR: Jump to low/NULL address");
        this.runDepth = myDepth - 1;
        break;
      }
      if (pc >= stubStart && pc < stubEnd) {
        if (pc === idlePC) { this.runDepth = myDepth - 1; break; }
        if (stubHandler) stubHandler(pc);
        this.writePC(r[14], true);
        continue;
      }
      if (this.flagT) {
        var insn = (u16 && (pc & 1) === 0) ? u16[pc >>> 1] : mem.r16(pc);
        if (insn === 0xE7FE) { this.dumpState("CPU halted on infinite B . loop"); this.runDepth = myDepth - 1; break; }
        this.cycles++;
        this.stepThumb(pc, insn);
      } else {
        var op = (u32 && (pc & 3) === 0) ? u32[pc >>> 2] : mem.r32(pc);
        if (op === 0xEAFFFFFE) { this.dumpState("CPU halted on infinite B . loop"); this.runDepth = myDepth - 1; break; }
        this.cycles++;
        this.stepArm(pc, op);
      }
    }

    if (this.runDepth >= myDepth) {
      this.runDepth = myDepth - 1;
      this.dumpState("WARN: Cycle limit (" + maxCycles + ") hit");
    }
    if (extra > 0) r[13] = (r[13] + extra * 4) >>> 0;
    return r[0] >>> 0;
  };

  /* 6. Fast Graphics (LUT + Painter's Flush + Zero-GC Blt) */
  var LUT_565_32 = (function () {
    var t = new Uint32Array(65536);
    for (var c = 0; c < 65536; c++) {
      var r = ((c >>> 11) & 31) << 3, g = ((c >>> 5) & 63) << 2, b = (c & 31) << 3;
      t[c] = isLE ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0 : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
    }
    return t;
  })();

  MreRuntime.prototype.updateCanvas = function () {
    var t0 = Date.now();
    if (!this.img32) this.img32 = new Uint32Array(this.imgData.data.buffer);
    var dst = this.img32, s = this.screen565, lut = LUT_565_32;
    for (var i = 0; i < s.length; i++) dst[i] = lut[s[i]];
    this.ctx.putImageData(this.imgData, 0, 0);
    this.screenChanged = false;

    this._profGfxMs = (this._profGfxMs || 0) + (Date.now() - t0);
    this._fpsFrames = (this._fpsFrames || 0) + 1;
    var now = Date.now();
    if (!this._fpsLastMeasure) {
      this._fpsLastMeasure = now;
      this._profLastCyc = this.cpu.cycles;
    }
    var dt = now - this._fpsLastMeasure;
    if (dt >= 500) {
      var actual = Math.round((this._fpsFrames * 1000) / dt);
      var cyc = this.cpu.cycles - (this._profLastCyc || 0);
      var cycStr = cyc >= 1000000 ? ((cyc / 1000000).toFixed(1) + "M") : (Math.round(cyc / 1000) + "K");
      var f = Math.max(1, this._fpsFrames);
      var cpuPerF = Math.round((this._profCpuMs || 0) / f);
      var gfxPerF = Math.round((this._profGfxMs || 0) / f);
      var imgPerF = Math.round((this._profImgMs || 0) / f);
      this._fpsFrames = 0;
      this._profCpuMs = 0;
      this._profGfxMs = 0;
      this._profImgMs = 0;
      this._fpsLastMeasure = now;
      this._profLastCyc = this.cpu.cycles;
      if (this.onFpsMeasure) {
        this.onFpsMeasure(actual, "cpu:" + cpuPerF + "ms(" + cycStr + ") gfx:" + gfxPerF + "ms img:" + imgPerF + "ms");
      }
    }
  };

  MreRuntime.prototype._flushLayer = function (handlesPtr, count) {
    if (!this.app || !handlesPtr) return -1;
    var t0 = Date.now();
    var layers = this.app.layers, u16 = this.mem.u16, u8 = this.mem.u8, s565 = this.screen565;
    var W = MRE_CONST.SCREEN_WIDTH, H = MRE_CONST.SCREEN_HEIGHT;
    var ids = [];
    for (var i = 0; i < count; i++) {
      var h = this.mem.r32s(handlesPtr + i * 4);
      if (h < 0 || h >= layers.length) return -1;
      ids.push(h);
    }
    for (var lid = 0; lid < count; lid++) {
      var L = layers[ids[lid]];
      var x0 = L.x < 0 ? 0 : L.x, y0 = L.y < 0 ? 0 : L.y;
      var x1 = L.x + L.w > W ? W : (L.x + L.w), y1 = L.y + L.h > H ? H : (L.y + L.h);
      if (x0 >= x1 || y0 >= y1) continue;
      var rowW = x1 - x0, tc = L.transColor;
      if (tc === -1 && u16 && (L.buf & 1) === 0) {
        var b16 = L.buf >>> 1;
        if (lid === 0 && x0 === 0 && y0 === 0 && rowW === W && y1 === H && L.w === W) {
          s565.set(u16.subarray(b16, b16 + W * H));
        } else {
          for (var sy = y0; sy < y1; sy++) {
            var sp = b16 + (sy - L.y) * L.w + (x0 - L.x);
            s565.set(u16.subarray(sp, sp + rowW), sy * W + x0);
          }
        }
      } else {
        var tc16 = tc & 0xFFFF;
        for (var sy2 = y0; sy2 < y1; sy2++) {
          var srcP = L.buf + ((sy2 - L.y) * L.w + (x0 - L.x)) * 2;
          var dstI = sy2 * W + x0;
          for (var rx = 0; rx < rowW; rx++, srcP += 2, dstI++) {
            var c = u8[srcP] | (u8[srcP + 1] << 8);
            if (tc === -1 || c !== tc16) s565[dstI] = c;
          }
        }
      }
    }
    this._profGfxMs = (this._profGfxMs || 0) + (Date.now() - t0);
    this.screenChanged = true;
    this.updateCanvas();
    return 0;
  };

  var prevLoadImgProf = MreRuntime.prototype._loadImage;
  MreRuntime.prototype._loadImage = function (imgAddr, imgLen, cf, resizeW, resizeH) {
    var t0 = Date.now();
    var res = prevLoadImgProf.call(this, imgAddr, imgLen, cf, resizeW, resizeH);
    this._profImgMs = (this._profImgMs || 0) + (Date.now() - t0);
    return res;
  };

  var prevBltGC = MreRuntime.prototype._blt;
  MreRuntime.prototype._blt = function (dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha) {
    var t0 = Date.now();
    var csD = this._findCanvasSig(dstBuf), csS = this._findCanvasSig(srcBuf);
    if (!csD || !csS) return;
    var dstFmt = this.mem.r8(csD + 11), srcFmt = this.mem.r8(csS + 11);
    if (dstFmt === 0 && (srcFmt === 0 || srcFmt === 2 || srcFmt === 3)) {
      var fpD = csD + 12, fpS = this._getFramePtr(csS, frameIdx);
      if (!fpS) return;
      var dw = this.mem.r16(fpD + 5), dh = this.mem.r16(fpD + 7), pD = fpD + 20;
      var sf = this.mem.r8(fpS), sl = this.mem.r16(fpS + 1), st = this.mem.r16(fpS + 3);
      var sw = this.mem.r16(fpS + 5), sh = this.mem.r16(fpS + 7), stc = sf ? this.mem.r16(fpS + 12) : -1, pS = fpS + 20;
      var xo = xd - xs + sl, yo = yd - ys + st;
      var b = this._clipBox(xd, yd, xd + width, yd + height, dw, dh);
      if (b[0] < xo) b[0] = xo; if (b[1] < yo) b[1] = yo;
      if (b[2] > xo + sw) b[2] = xo + sw; if (b[3] > yo + sh) b[3] = yo + sh;
      var wPx = b[2] - b[0], hPx = b[3] - b[1];
      if (wPx <= 0 || hPx <= 0) return;
      if (useAlpha && alpha === 0) return;

      var u8 = this.mem.u8, sy, sx;
      if (srcFmt === 0 && (!useAlpha || alpha === 255)) {
        var sStride = sw * 2, dStride = dw * 2;
        var sRow = pS + ((b[1] - yo) * sw + (b[0] - xo)) * 2;
        var dRow = pD + (b[1] * dw + b[0]) * 2;
        if (!sf) {
          var rowBytes = wPx * 2;
          for (var ry = 0; ry < hPx; ry++) { u8.set(u8.subarray(sRow, sRow + rowBytes), dRow); sRow += sStride; dRow += dStride; }
        } else {
          for (var ry2 = 0; ry2 < hPx; ry2++) {
            var sp0 = sRow, dp0 = dRow;
            for (sx = 0; sx < wPx; sx++, sp0 += 2, dp0 += 2) {
              var sc0 = u8[sp0] | (u8[sp0 + 1] << 8);
              if (sc0 !== stc) { u8[dp0] = sc0 & 0xFF; u8[dp0 + 1] = sc0 >>> 8; }
            }
            sRow += sStride; dRow += dStride;
          }
        }
      } else if (srcFmt === 0) {
        var inv = 255 - alpha;
        for (sy = b[1]; sy < b[3]; sy++) {
          var sp = pS + ((sy - yo) * sw + (b[0] - xo)) * 2, dp = pD + (sy * dw + b[0]) * 2;
          for (sx = 0; sx < wPx; sx++, sp += 2, dp += 2) {
            var sc = u8[sp] | (u8[sp + 1] << 8);
            if (sf && sc === stc) continue;
            var dc = u8[dp] | (u8[dp + 1] << 8);
            var nc = ((((sc >>> 11) & 31) * alpha + ((dc >>> 11) & 31) * inv) / 255 | 0) << 11 |
                     ((((sc >>> 5) & 63) * alpha + ((dc >>> 5) & 63) * inv) / 255 | 0) << 5 |
                     (((sc & 31) * alpha + (dc & 31) * inv) / 255 | 0);
            u8[dp] = nc & 0xFF; u8[dp + 1] = nc >>> 8;
          }
        }
      } else {
        var isPargb = (srcFmt === 3);
        for (sy = b[1]; sy < b[3]; sy++) {
          var sp4 = pS + ((sy - yo) * sw + (b[0] - xo)) * 4, dp2 = pD + (sy * dw + b[0]) * 2;
          for (sx = 0; sx < wPx; sx++, sp4 += 4, dp2 += 2) {
            var sa = u8[sp4 + 3];
            if (sa === 0) continue;
            var sr = u8[sp4], sg = u8[sp4 + 1], sb = u8[sp4 + 2];
            if (useAlpha) {
              sa = (sa * alpha / 255) | 0; if (sa === 0) continue;
              if (isPargb) { sr = (sr * alpha / 255) | 0; sg = (sg * alpha / 255) | 0; sb = (sb * alpha / 255) | 0; }
            }
            var outC;
            if (sa === 255 && !isPargb) outC = ((sr >> 3) << 11) | ((sg >> 2) << 5) | (sb >> 3);
            else {
              var dc2 = u8[dp2] | (u8[dp2 + 1] << 8);
              var dr = ((dc2 >>> 11) & 31) << 3, dg = ((dc2 >>> 5) & 63) << 2, db = (dc2 & 31) << 3, inv2 = 255 - sa;
              var fr = (isPargb ? sr : ((sr * sa / 255) | 0)) + ((dr * inv2 / 255) | 0); if (fr > 255) fr = 255;
              var fg = (isPargb ? sg : ((sg * sa / 255) | 0)) + ((dg * inv2 / 255) | 0); if (fg > 255) fg = 255;
              var fb = (isPargb ? sb : ((sb * sa / 255) | 0)) + ((db * inv2 / 255) | 0); if (fb > 255) fb = 255;
              outC = ((fr >> 3) << 11) | ((fg >> 2) << 5) | (fb >> 3);
            }
            u8[dp2] = outC & 0xFF; u8[dp2 + 1] = outC >>> 8;
          }
        }
      }
      this._profGfxMs = (this._profGfxMs || 0) + (Date.now() - t0);
      return;
    }
    prevBltGC.call(this, dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha);
    this._profGfxMs = (this._profGfxMs || 0) + (Date.now() - t0);
  };

  /* 7. Per-App FPS Controller + Tick Timing */
  var FPS_STORAGE_PREFIX = "mremu_es5_fps_";

  MreRuntime.prototype._createTimer = function (ms, cb, gui) {
    if (!this.app || !cb) return -1;
    var id = this.app.nextTimerId++;
    var effMs = (this.targetFps > 0 && this.fpsMode === "force" && ms <= 250) ? Math.max(1, Math.round(1000 / this.targetFps)) : ms;
    this.app.timers[id] = { cb: cb, interval: effMs, origInterval: ms, last: Date.now(), gui: gui };
    return id;
  };

  MreRuntime.prototype.applyFpsToTimers = function () {
    if (!this.app) return;
    var force = (this.targetFps > 0 && this.fpsMode === "force");
    var forcedMs = force ? Math.max(1, Math.round(1000 / this.targetFps)) : 0;
    var timers = this.app.timers;
    for (var id in timers) {
      if (timers.hasOwnProperty(id)) {
        var t = timers[id];
        var orig = (t.origInterval !== undefined) ? t.origInterval : t.interval;
        t.origInterval = orig;
        t.interval = (force && orig <= 250) ? forcedMs : orig;
      }
    }
  };

  MreRuntime.prototype.setAppFps = function (fps, mode, skipSave) {
    fps = parseInt(fps, 10) || 0;
    if (fps < 0) fps = 0; if (fps > 120) fps = 120;
    this.targetFps = fps;
    this.fpsMode = (mode === "cap") ? "cap" : "force";
    this.applyFpsToTimers();
    if (!skipSave && this.currentAppKey) {
      try { global.localStorage.setItem(FPS_STORAGE_PREFIX + this.currentAppKey, JSON.stringify({ fps: this.targetFps, mode: this.fpsMode })); } catch (e) {}
    }
  };

  MreRuntime.prototype.loadAppFps = function (appKey) {
    var fps = 0, mode = "force";
    try {
      var raw = global.localStorage.getItem(FPS_STORAGE_PREFIX + appKey);
      if (raw) {
        var cfg = JSON.parse(raw);
        if (cfg && typeof cfg.fps === "number") fps = cfg.fps;
        if (cfg && (cfg.mode === "cap" || cfg.mode === "force")) mode = cfg.mode;
      }
    } catch (e) {}
    this.setAppFps(fps, mode, true);
    if (this.onFpsConfigLoaded) this.onFpsConfigLoaded(fps, mode);
  };

  var prevLaunchFps = MreRuntime.prototype.launch;
  MreRuntime.prototype.launch = function (fileBytes, filename) {
    if (this.app && this.app.globalAllocs) {
      for (var p in this.app.globalAllocs) {
        if (this.app.globalAllocs.hasOwnProperty(p)) this.mem.sharedFree(p >>> 0);
      }
    }
    this.currentAppKey = String(filename || "app").toLowerCase();
    this._fpsFrames = 0; this._profCpuMs = 0; this._profGfxMs = 0; this._profImgMs = 0;
    this._fpsLastMeasure = Date.now();
    prevLaunchFps.call(this, fileBytes, filename);
    if (this.app) this.app.globalAllocs = {};
    this.loadAppFps(this.currentAppKey);
  };

  MreRuntime.prototype.tick = function () {
    if (!this.app) return;
    var now = Date.now(), timers = this.app.timers;
    var tCpu0 = now;
    for (var id in timers) {
      if (timers.hasOwnProperty(id)) {
        var t = timers[id];
        if (now - t.last >= t.interval) {
          t.last += t.interval;
          if (now - t.last >= t.interval) t.last = now;
          this.cpu.pushCpu();
          this.cpu.runCpu(t.cb, [parseInt(id, 10)]);
          this.cpu.popCpu();
        }
      }
    }
    this._profCpuMs = (this._profCpuMs || 0) + (Date.now() - tCpu0);
    if (this.app.closing) {
      this.runSysEvent(MRE_CONST.VM_MSG_QUIT, 0);
      if (this.app.globalAllocs) {
        for (var p in this.app.globalAllocs) {
          if (this.app.globalAllocs.hasOwnProperty(p)) this.mem.sharedFree(p >>> 0);
        }
      }
      this.mem.sharedFree(this.app.memLocation);
      this.app = null;
      this.log("App exited.");
    }
    if (this.screenChanged) this.updateCanvas();
  };

  var prevBuildPerf = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    prevBuildPerf.call(this);
    var self = this, cpu = this.cpu;
    cpu.stubHandler = function (pc) {
      var idx = (pc - self.stubBase) >> 1;
      var name = self.symNames[idx];
      if (name && self.api[name]) {
        var ret = self.api[name]();
        if (ret !== undefined) cpu.r[0] = ret >>> 0;
      }
    };
  };
})(window);