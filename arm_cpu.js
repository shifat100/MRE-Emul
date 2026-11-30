/* Pure ES5 ARMv5TE + Thumb CPU Interpreter (replaces Unicorn Engine) */
function ArmCpu(mem) {
  this.mem = mem;
  this.r = new Uint32Array(16);
  this.flagN = 0;
  this.flagZ = 0;
  this.flagC = 0;
  this.flagV = 0;
  this.flagT = 0;

  this.idleAddr = 0;
  this.stubStart = 0;
  this.stubEnd = 0;
  this.stubHandler = null;
  this.stackStack = [];
  this.halted = false;
  this.cycles = 0;
}

ArmCpu.prototype.init = function (stackSize) {
  stackSize = stackSize || (128 * 1024);
  var stackBase = this.mem.sharedMalloc(stackSize, false, 8);
  this.r[13] = (stackBase + stackSize) >>> 0;
};

ArmCpu.prototype.getCPSR = function () {
  return (
    ((this.flagN & 1) << 31) |
    ((this.flagZ & 1) << 30) |
    ((this.flagC & 1) << 29) |
    ((this.flagV & 1) << 28) |
    ((this.flagT & 1) << 5) |
    0x10
  ) >>> 0;
};

ArmCpu.prototype.setCPSR = function (v) {
  this.flagN = (v >>> 31) & 1;
  this.flagZ = (v >>> 30) & 1;
  this.flagC = (v >>> 29) & 1;
  this.flagV = (v >>> 28) & 1;
  this.flagT = (v >>> 5) & 1;
};

ArmCpu.prototype.pushCpu = function () {
  var copy = new Uint32Array(16);
  copy.set(this.r);
  this.stackStack.push({
    r: copy,
    cpsr: this.getCPSR()
  });
};

ArmCpu.prototype.popCpu = function () {
  if (this.stackStack.length > 0) {
    var st = this.stackStack.pop();
    this.r.set(st.r);
    this.setCPSR(st.cpsr);
  }
};

/* ES5 32-bit signed/unsigned multiply without Math.imul */
function imul32(a, b) {
  var ah = (a >>> 16) & 0xFFFF, al = a & 0xFFFF;
  var bh = (b >>> 16) & 0xFFFF, bl = b & 0xFFFF;
  return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0)) | 0;
}

function mul64u(a, b) {
  a = a >>> 0;
  b = b >>> 0;
  var a0 = a & 0xFFFF, a1 = a >>> 16;
  var b0 = b & 0xFFFF, b1 = b >>> 16;
  var p00 = a0 * b0;
  var p01 = a0 * b1;
  var p10 = a1 * b0;
  var p11 = a1 * b1;
  var mid = (p00 >>> 16) + (p01 & 0xFFFF) + (p10 & 0xFFFF);
  var lo = ((p00 & 0xFFFF) | ((mid & 0xFFFF) << 16)) >>> 0;
  var hi = (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
  return [lo, hi];
}

function mul64s(a, b) {
  var neg = ((a < 0) !== (b < 0));
  var ua = a < 0 ? ((-a) >>> 0) : (a >>> 0);
  var ub = b < 0 ? ((-b) >>> 0) : (b >>> 0);
  var res = mul64u(ua, ub);
  if (neg && (res[0] !== 0 || res[1] !== 0)) {
    res[0] = ((~res[0]) + 1) >>> 0;
    res[1] = ((~res[1]) + (res[0] === 0 ? 1 : 0)) >>> 0;
  }
  return res;
}

function add64(lo1, hi1, lo2, hi2) {
  var s0 = (lo1 >>> 0) + (lo2 >>> 0);
  var carry = s0 >= 0x100000000 ? 1 : 0;
  var s1 = ((hi1 >>> 0) + (hi2 >>> 0) + carry) >>> 0;
  return [s0 >>> 0, s1];
}

ArmCpu.prototype.condPass = function (cond) {
  switch (cond) {
    case 0:  return this.flagZ === 1;
    case 1:  return this.flagZ === 0;
    case 2:  return this.flagC === 1;
    case 3:  return this.flagC === 0;
    case 4:  return this.flagN === 1;
    case 5:  return this.flagN === 0;
    case 6:  return this.flagV === 1;
    case 7:  return this.flagV === 0;
    case 8:  return this.flagC === 1 && this.flagZ === 0;
    case 9:  return this.flagC === 0 || this.flagZ === 1;
    case 10: return this.flagN === this.flagV;
    case 11: return this.flagN !== this.flagV;
    case 12: return this.flagZ === 0 && (this.flagN === this.flagV);
    case 13: return this.flagZ === 1 || (this.flagN !== this.flagV);
    case 14: return true;
    default: return false;
  }
};

ArmCpu.prototype.setNZ = function (val) {
  val = val >>> 0;
  this.flagN = (val >>> 31) & 1;
  this.flagZ = (val === 0) ? 1 : 0;
  return val;
};

ArmCpu.prototype.add32 = function (a, b, setFlags) {
  var ua = a >>> 0, ub = b >>> 0;
  var sum = ua + ub;
  var res = sum >>> 0;
  if (setFlags) {
    this.flagN = (res >>> 31) & 1;
    this.flagZ = (res === 0) ? 1 : 0;
    this.flagC = sum >= 0x100000000 ? 1 : 0;
    this.flagV = ((~(ua ^ ub) & (ua ^ res)) >>> 31) & 1;
  }
  return res;
};

ArmCpu.prototype.adc32 = function (a, b, c, setFlags) {
  var ua = a >>> 0, ub = b >>> 0;
  var sum = ua + ub + (c & 1);
  var res = sum >>> 0;
  if (setFlags) {
    this.flagN = (res >>> 31) & 1;
    this.flagZ = (res === 0) ? 1 : 0;
    this.flagC = sum >= 0x100000000 ? 1 : 0;
    this.flagV = ((~(ua ^ ub) & (ua ^ res)) >>> 31) & 1;
  }
  return res;
};

ArmCpu.prototype.sub32 = function (a, b, setFlags) {
  var ua = a >>> 0, ub = b >>> 0;
  var res = (ua - ub) >>> 0;
  if (setFlags) {
    this.flagN = (res >>> 31) & 1;
    this.flagZ = (res === 0) ? 1 : 0;
    this.flagC = ua >= ub ? 1 : 0;
    this.flagV = (((ua ^ ub) & (ua ^ res)) >>> 31) & 1;
  }
  return res;
};

ArmCpu.prototype.sbc32 = function (a, b, c, setFlags) {
  var ua = a >>> 0, ub = b >>> 0, invC = c ? 0 : 1;
  var diff = ua - ub - invC;
  var res = diff >>> 0;
  if (setFlags) {
    this.flagN = (res >>> 31) & 1;
    this.flagZ = (res === 0) ? 1 : 0;
    this.flagC = diff >= 0 ? 1 : 0;
    this.flagV = (((ua ^ ub) & (ua ^ res)) >>> 31) & 1;
  }
  return res;
};

ArmCpu.prototype.shiftVal = function (val, type, amount, isRegShift) {
  val = val >>> 0;
  var carry = this.flagC;
  if (amount === 0) {
    if (isRegShift) return [val, carry];
    if (type === 0) return [val, carry]; /* LSL #0 */
    if (type === 1) return [0, (val >>> 31) & 1]; /* LSR #32 */
    if (type === 2) {
      var s = (val >>> 31) & 1;
      return [s ? 0xFFFFFFFF : 0, s]; /* ASR #32 */
    }
    /* RRX #1 */
    return [((carry << 31) | (val >>> 1)) >>> 0, val & 1];
  }
  switch (type) {
    case 0: /* LSL */
      if (amount < 32) return [(val << amount) >>> 0, (val >>> (32 - amount)) & 1];
      if (amount === 32) return [0, val & 1];
      return [0, 0];
    case 1: /* LSR */
      if (amount < 32) return [val >>> amount, (val >>> (amount - 1)) & 1];
      if (amount === 32) return [0, (val >>> 31) & 1];
      return [0, 0];
    case 2: /* ASR */
      if (amount < 32) return [((val | 0) >> amount) >>> 0, ((val | 0) >> (amount - 1)) & 1];
      var sign = (val >>> 31) & 1;
      return [sign ? 0xFFFFFFFF : 0, sign];
    case 3: /* ROR */
      amount = amount & 31;
      if (amount === 0) return [val, (val >>> 31) & 1];
      var ror = ((val >>> amount) | (val << (32 - amount))) >>> 0;
      return [ror, (ror >>> 31) & 1];
  }
  return [val, carry];
};

ArmCpu.prototype.writePC = function (val, allowThumb) {
  val = val >>> 0;
  if (allowThumb) {
    this.flagT = val & 1;
    this.r[15] = (this.flagT ? (val & ~1) : (val & ~3)) >>> 0;
  } else {
    this.r[15] = (this.flagT ? (val & ~1) : (val & ~3)) >>> 0;
  }
};

ArmCpu.prototype.step = function () {
  var pc = this.r[15] >>> 0;
  if (pc >= this.stubStart && pc < this.stubEnd) {
    if (pc === (this.idleAddr & ~1)) {
      this.halted = true;
      return;
    }
    if (this.stubHandler) {
      this.stubHandler(pc);
    }
    this.writePC(this.r[14], true);
    return;
  }

  this.cycles++;
  if (this.flagT) {
    this.stepThumb(pc);
  } else {
    this.stepArm(pc);
  }
};

ArmCpu.prototype.stepArm = function (pc) {
  var op = this.mem.r32(pc);
  var cond = (op >>> 28) & 0xF;

  if (cond === 0xF) {
    /* ARMv5 BLX imm */
    if (((op >>> 25) & 7) === 5) {
      var off = ((op << 8) >> 6) + (((op >>> 24) & 1) << 1);
      this.r[14] = (pc + 4) >>> 0;
      this.flagT = 1;
      this.r[15] = ((pc + 8 + off) & ~1) >>> 0;
      return;
    }
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  if (!this.condPass(cond)) {
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  var self = this;
  function readReg(reg) {
    return reg === 15 ? ((pc + 8) >>> 0) : self.r[reg];
  }

  /* BX / BLX Rm */
  if ((op & 0x0FFFFFD0) === 0x012FFF10) {
    var rm = op & 0xF;
    var target = readReg(rm);
    if ((op & 0x20) !== 0) {
      this.r[14] = (pc + 4) >>> 0;
    }
    this.writePC(target, true);
    return;
  }

  /* CLZ */
  if ((op & 0x0FFF0FF0) === 0x016F0F10) {
    var rdClz = (op >>> 12) & 0xF;
    var rmClz = op & 0xF;
    var vClz = readReg(rmClz) >>> 0;
    var cnt = 0;
    if (vClz === 0) cnt = 32;
    else {
      while ((vClz & 0x80000000) === 0) {
        vClz = (vClz << 1) >>> 0;
        cnt++;
      }
    }
    this.r[rdClz] = cnt;
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  var bits27_25 = (op >>> 25) & 7;

  /* Branch / Branch & Link */
  if (bits27_25 === 5) {
    var link = (op >>> 24) & 1;
    var boff = (op << 8) >> 6;
    if (link) this.r[14] = (pc + 4) >>> 0;
    this.r[15] = (pc + 8 + boff) >>> 0;
    return;
  }

  /* SWI */
  if (((op >>> 24) & 0xF) === 0xF) {
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  /* LDM / STM */
  if (bits27_25 === 4) {
    var P = (op >>> 24) & 1;
    var U = (op >>> 23) & 1;
    var W = (op >>> 21) & 1;
    var L = (op >>> 20) & 1;
    var rn = (op >>> 16) & 0xF;
    var rlist = op & 0xFFFF;
    var base = this.r[rn] >>> 0;
    var count = 0;
    var i;
    for (i = 0; i < 16; i++) if ((rlist >>> i) & 1) count++;

    var startAddr = U ? (P ? base + 4 : base) : (P ? base - count * 4 : base - count * 4 + 4);
    startAddr = startAddr >>> 0;
    var newBase = U ? (base + count * 4) : (base - count * 4);
    newBase = newBase >>> 0;

    var cur = startAddr;
    var wrotePC = false;
    for (i = 0; i < 16; i++) {
      if ((rlist >>> i) & 1) {
        if (L) {
          var loaded = this.mem.r32(cur);
          if (i === 15) {
            this.writePC(loaded, true);
            wrotePC = true;
          } else {
            this.r[i] = loaded;
          }
        } else {
          var sv = (i === 15) ? ((pc + 12) >>> 0) : this.r[i];
          this.mem.w32(cur, sv);
        }
        cur = (cur + 4) >>> 0;
      }
    }
    if (W && !(L && ((rlist >>> rn) & 1))) {
      this.r[rn] = newBase;
    }
    if (!wrotePC) this.r[15] = (pc + 4) >>> 0;
    return;
  }

  /* Multiply & Multiply Long */
  if ((op & 0x0FC000F0) === 0x00000090) {
    /* MUL / MLA */
    var acc = (op >>> 21) & 1;
    var sM = (op >>> 20) & 1;
    var rdM = (op >>> 16) & 0xF;
    var rnM = (op >>> 12) & 0xF;
    var rsM = (op >>> 8) & 0xF;
    var rmM = op & 0xF;
    var mres = imul32(this.r[rmM] | 0, this.r[rsM] | 0);
    if (acc) mres = (mres + (this.r[rnM] | 0)) | 0;
    this.r[rdM] = mres >>> 0;
    if (sM) this.setNZ(this.r[rdM]);
    this.r[15] = (pc + 4) >>> 0;
    return;
  }
  if ((op & 0x0F8000F0) === 0x00800090) {
    /* UMULL / UMLAL / SMULL / SMLAL */
    var signedL = (op >>> 22) & 1;
    var accL = (op >>> 21) & 1;
    var sL = (op >>> 20) & 1;
    var rdHi = (op >>> 16) & 0xF;
    var rdLo = (op >>> 12) & 0xF;
    var rsL = (op >>> 8) & 0xF;
    var rmL = op & 0xF;
    var p64 = signedL ? mul64s(this.r[rmL] | 0, this.r[rsL] | 0) : mul64u(this.r[rmL], this.r[rsL]);
    if (accL) p64 = add64(p64[0], p64[1], this.r[rdLo], this.r[rdHi]);
    this.r[rdLo] = p64[0];
    this.r[rdHi] = p64[1];
    if (sL) {
      this.flagN = (p64[1] >>> 31) & 1;
      this.flagZ = (p64[0] === 0 && p64[1] === 0) ? 1 : 0;
    }
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  /* SWP / SWPB */
  if ((op & 0x0FB00FF0) === 0x01000090) {
    var swpB = (op >>> 22) & 1;
    var swpRn = (op >>> 16) & 0xF;
    var swpRd = (op >>> 12) & 0xF;
    var swpRm = op & 0xF;
    var swpAdr = this.r[swpRn];
    var swpOld = swpB ? this.mem.r8(swpAdr) : this.mem.r32(swpAdr);
    if (swpB) this.mem.w8(swpAdr, this.r[swpRm]);
    else this.mem.w32(swpAdr, this.r[swpRm]);
    this.r[swpRd] = swpOld;
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  /* Halfword / Signed Byte / Halfword Data Transfer */
  if (bits27_25 === 0 && (op & 0x90) === 0x90 && (op & 0x60) !== 0) {
    var hP = (op >>> 24) & 1;
    var hU = (op >>> 23) & 1;
    var hI = (op >>> 22) & 1;
    var hW = (op >>> 21) & 1;
    var hL = (op >>> 20) & 1;
    var hRn = (op >>> 16) & 0xF;
    var hRd = (op >>> 12) & 0xF;
    var hSH = (op >>> 5) & 3;
    var hOff = hI ? (((op >>> 4) & 0xF0) | (op & 0xF)) : readReg(op & 0xF);
    var hBase = readReg(hRn);
    var hAddr = hP ? (hU ? (hBase + hOff) : (hBase - hOff)) : hBase;
    hAddr = hAddr >>> 0;
    var hWb = hU ? (hBase + hOff) : (hBase - hOff);

    var hWrotePC = false;
    if (hL) {
      var hVal = 0;
      if (hSH === 1) hVal = this.mem.r16(hAddr);
      else if (hSH === 2) hVal = this.mem.r8s(hAddr) >>> 0;
      else if (hSH === 3) hVal = this.mem.r16s(hAddr) >>> 0;
      if (hRd === 15) { this.writePC(hVal, true); hWrotePC = true; }
      else this.r[hRd] = hVal;
    } else {
      if (hSH === 1) this.mem.w16(hAddr, readReg(hRd));
    }
    if ((!hP || hW) && hRn !== 15 && !(hL && hRd === hRn)) {
      this.r[hRn] = hWb >>> 0;
    }
    if (!hWrotePC) this.r[15] = (pc + 4) >>> 0;
    return;
  }

  /* MRS / MSR */
  if ((op & 0x0FBF0FFF) === 0x010F0000) {
    var mrsRd = (op >>> 12) & 0xF;
    this.r[mrsRd] = this.getCPSR();
    this.r[15] = (pc + 4) >>> 0;
    return;
  }
  if ((op & 0x0DB0F000) === 0x0120F000) {
    var msrVal = 0;
    if (op & 0x02000000) {
      var mrot = ((op >>> 8) & 0xF) * 2;
      var mimm = op & 0xFF;
      msrVal = ((mimm >>> mrot) | (mimm << (32 - mrot))) >>> 0;
    } else {
      msrVal = readReg(op & 0xF);
    }
    if ((op >>> 19) & 1) {
      var curC = this.getCPSR() & 0x0FFFFFFF;
      this.setCPSR((curC | (msrVal & 0xF0000000)) >>> 0);
    }
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  /* Data Processing */
  if (bits27_25 === 0 || bits27_25 === 1) {
    var dpI = (op >>> 25) & 1;
    var opcode = (op >>> 21) & 0xF;
    var dpS = (op >>> 20) & 1;
    var dpRn = (op >>> 16) & 0xF;
    var dpRd = (op >>> 12) & 0xF;
    var op1 = readReg(dpRn);
    var op2 = 0, shiftCarry = this.flagC;

    if (dpI) {
      var rot = ((op >>> 8) & 0xF) * 2;
      var imm = op & 0xFF;
      if (rot === 0) {
        op2 = imm;
      } else {
        op2 = ((imm >>> rot) | (imm << (32 - rot))) >>> 0;
        shiftCarry = (op2 >>> 31) & 1;
      }
    } else {
      var dpRm = op & 0xF;
      var stype = (op >>> 5) & 3;
      var isRegSh = (op >>> 4) & 1;
      var rmVal = this.r[dpRm];
      if (dpRm === 15) rmVal = (pc + (isRegSh ? 12 : 8)) >>> 0;
      if (isRegSh && dpRn === 15) op1 = (pc + 12) >>> 0;
      var amt = isRegSh ? (this.r[(op >>> 8) & 0xF] & 0xFF) : ((op >>> 7) & 0x1F);
      var sr = this.shiftVal(rmVal, stype, amt, isRegSh === 1);
      op2 = sr[0];
      shiftCarry = sr[1];
    }

    var res = 0, writeRd = true, arith = false;
    switch (opcode) {
      case 0:  res = (op1 & op2) >>> 0; break; /* AND */
      case 1:  res = (op1 ^ op2) >>> 0; break; /* EOR */
      case 2:  res = this.sub32(op1, op2, dpS); arith = true; break; /* SUB */
      case 3:  res = this.sub32(op2, op1, dpS); arith = true; break; /* RSB */
      case 4:  res = this.add32(op1, op2, dpS); arith = true; break; /* ADD */
      case 5:  res = this.adc32(op1, op2, this.flagC, dpS); arith = true; break; /* ADC */
      case 6:  res = this.sbc32(op1, op2, this.flagC, dpS); arith = true; break; /* SBC */
      case 7:  res = this.sbc32(op2, op1, this.flagC, dpS); arith = true; break; /* RSC */
      case 8:  res = (op1 & op2) >>> 0; writeRd = false; break; /* TST */
      case 9:  res = (op1 ^ op2) >>> 0; writeRd = false; break; /* TEQ */
      case 10: res = this.sub32(op1, op2, true); writeRd = false; arith = true; break; /* CMP */
      case 11: res = this.add32(op1, op2, true); writeRd = false; arith = true; break; /* CMN */
      case 12: res = (op1 | op2) >>> 0; break; /* ORR */
      case 13: res = op2 >>> 0; break; /* MOV */
      case 14: res = (op1 & (~op2)) >>> 0; break; /* BIC */
      case 15: res = (~op2) >>> 0; break; /* MVN */
    }
    if (dpS && !arith) {
      this.setNZ(res);
      this.flagC = shiftCarry;
    }
    if (writeRd) {
      if (dpRd === 15) {
        this.writePC(res, false);
        return;
      }
      this.r[dpRd] = res;
    }
    this.r[15] = (pc + 4) >>> 0;
    return;
  }

  /* Single Data Transfer (LDR/STR/LDRB/STRB) */
  if (bits27_25 === 2 || bits27_25 === 3) {
    var lP = (op >>> 24) & 1;
    var lU = (op >>> 23) & 1;
    var lB = (op >>> 22) & 1;
    var lW = (op >>> 21) & 1;
    var lL = (op >>> 20) & 1;
    var lRn = (op >>> 16) & 0xF;
    var lRd = (op >>> 12) & 0xF;
    var lOff = 0;

    if (bits27_25 === 2) {
      lOff = op & 0xFFF;
    } else {
      var lRm = op & 0xF;
      var lStype = (op >>> 5) & 3;
      var lAmt = (op >>> 7) & 0x1F;
      lOff = this.shiftVal(this.r[lRm], lStype, lAmt, false)[0];
    }

    var lBase = readReg(lRn);
    var lWb = lU ? (lBase + lOff) : (lBase - lOff);
    var lAddr = (lP ? lWb : lBase) >>> 0;
    var lWrotePC = false;

    if (lL) {
      var lVal = lB ? this.mem.r8(lAddr) : this.mem.r32(lAddr);
      if (lRd === 15) {
        this.writePC(lVal, true);
        lWrotePC = true;
      } else {
        this.r[lRd] = lVal;
      }
    } else {
      var sVal = (lRd === 15) ? ((pc + 12) >>> 0) : this.r[lRd];
      if (lB) this.mem.w8(lAddr, sVal);
      else this.mem.w32(lAddr, sVal);
    }

    if ((!lP || lW) && lRn !== 15 && !(lL && lRd === lRn)) {
      this.r[lRn] = lWb >>> 0;
    }
    if (!lWrotePC) this.r[15] = (pc + 4) >>> 0;
    return;
  }

  this.r[15] = (pc + 4) >>> 0;
};

ArmCpu.prototype.stepThumb = function (pc) {
  var insn = this.mem.r16(pc);
  var top5 = (insn >>> 11) & 0x1F;
  var top6 = (insn >>> 10) & 0x3F;
  var rd, rn, rm, rs, imm, addr, res, val, cond, off, rlist, i, sr;

  /* Format 1: Move shifted register */
  if (top5 <= 2) {
    imm = (insn >>> 6) & 0x1F;
    rs = (insn >>> 3) & 7;
    rd = insn & 7;
    sr = this.shiftVal(this.r[rs], top5, imm, false);
    this.r[rd] = this.setNZ(sr[0]);
    this.flagC = sr[1];
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 2: Add/subtract */
  if (top5 === 3) {
    var f2Op = (insn >>> 9) & 1;
    var f2I = (insn >>> 10) & 1;
    rn = (insn >>> 6) & 7;
    rs = (insn >>> 3) & 7;
    rd = insn & 7;
    var rhs = f2I ? rn : this.r[rn];
    this.r[rd] = f2Op ? this.sub32(this.r[rs], rhs, true) : this.add32(this.r[rs], rhs, true);
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 3: Move/compare/add/subtract immediate */
  if (top5 >= 4 && top5 <= 7) {
    var f3Op = (insn >>> 11) & 3;
    rd = (insn >>> 8) & 7;
    imm = insn & 0xFF;
    switch (f3Op) {
      case 0: this.r[rd] = this.setNZ(imm); break;
      case 1: this.sub32(this.r[rd], imm, true); break;
      case 2: this.r[rd] = this.add32(this.r[rd], imm, true); break;
      case 3: this.r[rd] = this.sub32(this.r[rd], imm, true); break;
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 4: ALU operations */
  if (top6 === 16) {
    var aluOp = (insn >>> 6) & 0xF;
    rs = (insn >>> 3) & 7;
    rd = insn & 7;
    var a = this.r[rd], b = this.r[rs];
    switch (aluOp) {
      case 0:  this.r[rd] = this.setNZ(a & b); break;
      case 1:  this.r[rd] = this.setNZ(a ^ b); break;
      case 2:  sr = this.shiftVal(a, 0, b & 0xFF, true); this.r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
      case 3:  sr = this.shiftVal(a, 1, b & 0xFF, true); this.r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
      case 4:  sr = this.shiftVal(a, 2, b & 0xFF, true); this.r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
      case 5:  this.r[rd] = this.adc32(a, b, this.flagC, true); break;
      case 6:  this.r[rd] = this.sbc32(a, b, this.flagC, true); break;
      case 7:  sr = this.shiftVal(a, 3, b & 0xFF, true); this.r[rd] = this.setNZ(sr[0]); this.flagC = sr[1]; break;
      case 8:  this.setNZ(a & b); break;
      case 9:  this.r[rd] = this.sub32(0, b, true); break;
      case 10: this.sub32(a, b, true); break;
      case 11: this.add32(a, b, true); break;
      case 12: this.r[rd] = this.setNZ(a | b); break;
      case 13: this.r[rd] = this.setNZ(imul32(a | 0, b | 0) >>> 0); break;
      case 14: this.r[rd] = this.setNZ(a & (~b)); break;
      case 15: this.r[rd] = this.setNZ(~b); break;
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 5: Hi register operations / BX / BLX */
  if (top6 === 17) {
    var f5Op = (insn >>> 8) & 3;
    var h1 = (insn >>> 7) & 1;
    var h2 = (insn >>> 6) & 1;
    rs = ((insn >>> 3) & 7) | (h2 << 3);
    rd = (insn & 7) | (h1 << 3);
    var srcVal = (rs === 15) ? ((pc + 4) >>> 0) : this.r[rs];

    if (f5Op === 3) {
      /* BX / BLX Rm */
      if (h1) this.r[14] = (pc + 2) | 1;
      this.writePC(srcVal, true);
      return;
    }
    if (f5Op === 0) {
      var dstVal = (rd === 15) ? ((pc + 4) >>> 0) : this.r[rd];
      res = (dstVal + srcVal) >>> 0;
      if (rd === 15) { this.writePC(res, false); return; }
      this.r[rd] = res;
    } else if (f5Op === 1) {
      var cmpA = (rd === 15) ? ((pc + 4) >>> 0) : this.r[rd];
      this.sub32(cmpA, srcVal, true);
    } else if (f5Op === 2) {
      if (rd === 15) { this.writePC(srcVal, false); return; }
      this.r[rd] = srcVal;
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 6: PC-relative load */
  if (top5 === 9) {
    rd = (insn >>> 8) & 7;
    imm = (insn & 0xFF) << 2;
    addr = (((pc + 4) & ~3) + imm) >>> 0;
    this.r[rd] = this.mem.r32(addr);
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 7 & 8: Load/store with register offset */
  if (top5 === 10 || top5 === 11) {
    var ro = (insn >>> 6) & 7;
    var rb = (insn >>> 3) & 7;
    rd = insn & 7;
    addr = (this.r[rb] + this.r[ro]) >>> 0;
    if (((insn >>> 9) & 1) === 0) {
      /* Format 7 */
      var f7L = (insn >>> 11) & 1;
      var f7B = (insn >>> 10) & 1;
      if (f7L) this.r[rd] = f7B ? this.mem.r8(addr) : this.mem.r32(addr);
      else {
        if (f7B) this.mem.w8(addr, this.r[rd]);
        else this.mem.w32(addr, this.r[rd]);
      }
    } else {
      /* Format 8 */
      var f8HS = (insn >>> 10) & 3;
      if (f8HS === 0) this.mem.w16(addr, this.r[rd]);
      else if (f8HS === 1) this.r[rd] = this.mem.r8s(addr) >>> 0;
      else if (f8HS === 2) this.r[rd] = this.mem.r16(addr);
      else this.r[rd] = this.mem.r16s(addr) >>> 0;
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 9: Load/store with immediate offset */
  if (top5 >= 12 && top5 <= 15) {
    var f9B = (insn >>> 12) & 1;
    var f9L = (insn >>> 11) & 1;
    imm = (insn >>> 6) & 0x1F;
    var f9Rb = (insn >>> 3) & 7;
    rd = insn & 7;
    addr = (this.r[f9Rb] + (f9B ? imm : (imm << 2))) >>> 0;
    if (f9L) this.r[rd] = f9B ? this.mem.r8(addr) : this.mem.r32(addr);
    else {
      if (f9B) this.mem.w8(addr, this.r[rd]);
      else this.mem.w32(addr, this.r[rd]);
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 10: Load/store halfword */
  if (top5 === 16 || top5 === 17) {
    var f10L = (insn >>> 11) & 1;
    imm = ((insn >>> 6) & 0x1F) << 1;
    var f10Rb = (insn >>> 3) & 7;
    rd = insn & 7;
    addr = (this.r[f10Rb] + imm) >>> 0;
    if (f10L) this.r[rd] = this.mem.r16(addr);
    else this.mem.w16(addr, this.r[rd]);
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 11: SP-relative load/store */
  if (top5 === 18 || top5 === 19) {
    var f11L = (insn >>> 11) & 1;
    rd = (insn >>> 8) & 7;
    imm = (insn & 0xFF) << 2;
    addr = (this.r[13] + imm) >>> 0;
    if (f11L) this.r[rd] = this.mem.r32(addr);
    else this.mem.w32(addr, this.r[rd]);
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 12: Load address */
  if (top5 === 20 || top5 === 21) {
    var f12SP = (insn >>> 11) & 1;
    rd = (insn >>> 8) & 7;
    imm = (insn & 0xFF) << 2;
    this.r[rd] = f12SP ? ((this.r[13] + imm) >>> 0) : ((((pc + 4) & ~3) + imm) >>> 0);
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 13 & 14: SP offset & PUSH/POP */
  if (top5 === 22 || top5 === 23) {
    if (((insn >>> 8) & 0xF) === 0) {
      imm = (insn & 0x7F) << 2;
      if ((insn >>> 7) & 1) this.r[13] = (this.r[13] - imm) >>> 0;
      else this.r[13] = (this.r[13] + imm) >>> 0;
      this.r[15] = (pc + 2) >>> 0;
      return;
    }
    /* PUSH / POP */
    if ((insn & 0x0600) === 0x0400) {
      var f14L = (insn >>> 11) & 1;
      var f14R = (insn >>> 8) & 1;
      rlist = insn & 0xFF;
      var sp = this.r[13] >>> 0;
      var wrotePC = false;
      if (!f14L) {
        if (f14R) { sp = (sp - 4) >>> 0; this.mem.w32(sp, this.r[14]); }
        for (i = 7; i >= 0; i--) {
          if ((rlist >>> i) & 1) { sp = (sp - 4) >>> 0; this.mem.w32(sp, this.r[i]); }
        }
      } else {
        for (i = 0; i < 8; i++) {
          if ((rlist >>> i) & 1) { this.r[i] = this.mem.r32(sp); sp = (sp + 4) >>> 0; }
        }
        if (f14R) {
          val = this.mem.r32(sp);
          sp = (sp + 4) >>> 0;
          this.writePC(val, true);
          wrotePC = true;
        }
      }
      this.r[13] = sp;
      if (!wrotePC) this.r[15] = (pc + 2) >>> 0;
      return;
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 15: Multiple load/store (STMIA / LDMIA) */
  if (top5 === 24 || top5 === 25) {
    var f15L = (insn >>> 11) & 1;
    var f15Rb = (insn >>> 8) & 7;
    rlist = insn & 0xFF;
    addr = this.r[f15Rb] >>> 0;
    for (i = 0; i < 8; i++) {
      if ((rlist >>> i) & 1) {
        if (f15L) this.r[i] = this.mem.r32(addr);
        else this.mem.w32(addr, this.r[i]);
        addr = (addr + 4) >>> 0;
      }
    }
    if (!(f15L && ((rlist >>> f15Rb) & 1))) {
      this.r[f15Rb] = addr;
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 16 & 17: Conditional branch & SWI */
  if (top5 === 26 || top5 === 27) {
    cond = (insn >>> 8) & 0xF;
    if (cond === 0xF) {
      /* SWI */
      this.r[15] = (pc + 2) >>> 0;
      return;
    }
    if (this.condPass(cond)) {
      off = ((insn & 0xFF) << 24) >> 23;
      this.r[15] = (pc + 4 + off) >>> 0;
      return;
    }
    this.r[15] = (pc + 2) >>> 0;
    return;
  }

  /* Format 18: Unconditional branch */
  if (top5 === 28) {
    off = ((insn & 0x7FF) << 21) >> 20;
    this.r[15] = (pc + 4 + off) >>> 0;
    return;
  }

  /* Format 19: BL / BLX suffix/prefix */
  if (top5 === 30) {
    off = ((insn & 0x7FF) << 21) >> 9;
    this.r[14] = (pc + 4 + off) >>> 0;
    this.r[15] = (pc + 2) >>> 0;
    return;
  }
  if (top5 === 31 || top5 === 29) {
    var tgt = (this.r[14] + ((insn & 0x7FF) << 1)) >>> 0;
    this.r[14] = (pc + 2) | 1;
    if (top5 === 29) {
      /* BLX to ARM */
      this.flagT = 0;
      this.r[15] = (tgt & ~3) >>> 0;
    } else {
      this.r[15] = (tgt & ~1) >>> 0;
    }
    return;
  }

  this.r[15] = (pc + 2) >>> 0;
};

ArmCpu.prototype.runCpu = function (entry, args, maxCycles) {
  args = args || [];
  maxCycles = maxCycles || 2000000;
  var i;
  for (i = 0; i < args.length && i < 4; i++) {
    this.r[i] = args[i] >>> 0;
  }
  var extra = args.length > 4 ? (args.length - 4) : 0;
  for (i = args.length - 1; i >= 4; i--) {
    this.r[13] = (this.r[13] - 4) >>> 0;
    this.mem.w32(this.r[13], args[i] >>> 0);
  }

  this.r[14] = this.idleAddr >>> 0;
  this.writePC(entry >>> 0, true);
  this.halted = false;

  var startCycles = this.cycles;
  while (!this.halted && (this.cycles - startCycles) < maxCycles) {
    this.step();
  }
  if (!this.halted && extra > 0) {
    this.r[13] = (this.r[13] + extra * 4) >>> 0;
  } else if (extra > 0) {
    this.r[13] = (this.r[13] + extra * 4) >>> 0;
  }
  return this.r[0] >>> 0;
};

ArmCpu.prototype.adsStart = function (entry, symFn, dataBase, heapBase, heapLimit, stackSize) {
  this.r[9] = dataBase >>> 0;
  this.r[13] = (this.r[13] - 4) >>> 0;
  this.mem.w32(this.r[13], this.idleAddr >>> 0);
  this.r[13] = (this.r[13] - 4) >>> 0;
  this.mem.w32(this.r[13], 0);

  var baseIt = (dataBase - 0x80) >>> 0;
  var args = [this.r[13], symFn, heapBase, heapLimit, stackSize];
  for (var i = 0; i < 5; i++) {
    this.mem.w32((baseIt + i * 4) >>> 0, args[i] >>> 0);
  }
  return this.runCpu(entry, []);
};
