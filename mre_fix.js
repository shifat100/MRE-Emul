/* Pure ES5 Bugfixes, Missing MRE Symbols, Fixed Key Scanner & Diagnostics */
(function (global) {

  /* Fix MRE negative keycodes automatically */
  MRE_CONST.VM_KEY_UP = -1;
  MRE_CONST.VM_KEY_DOWN = -2;
  MRE_CONST.VM_KEY_LEFT = -3;
  MRE_CONST.VM_KEY_RIGHT = -4;
  MRE_CONST.VM_KEY_LEFT_SOFTKEY = -6;
  MRE_CONST.VM_KEY_RIGHT_SOFTKEY = -7;
  MRE_CONST.VM_KEY_OK = -5;
  MRE_CONST.VM_KEY_CLEAR = -8;
  MRE_CONST.VM_KEY_BACK = -9;
  
  /* 1. Fix MemoryManager.malloc signed underflow & protected region check */
  MemoryManager.prototype.malloc = function (size, allowProtected, align) {
    size = size >>> 0;
    align = align || 8;
    if (!size) return 0;
    var prot = allowProtected ? 0 : this.protectedSize;
    if (size > this.freeMemorySize) return 0;

    var newAdr = (this.startAdr + prot) >>> 0;
    for (var i = 0; i < this.regions.length; i++) {
      if (newAdr % align !== 0) {
        newAdr = (Math.floor(newAdr / align) + 1) * align;
      }
      if (newAdr + size <= this.regions[i].adr) {
        this.regions.splice(i, 0, { adr: newAdr >>> 0, size: size });
        this.freeMemorySize -= size;
        return newAdr >>> 0;
      }
      var regEnd = (this.regions[i].adr + this.regions[i].size) >>> 0;
      if (regEnd > newAdr) newAdr = regEnd;
    }

    if (newAdr % align !== 0) {
      newAdr = (Math.floor(newAdr / align) + 1) * align;
    }
    if (newAdr + size <= this.startAdr + this.memSize) {
      this.regions.push({ adr: newAdr >>> 0, size: size });
      this.freeMemorySize -= size;
      return newAdr >>> 0;
    }
    return 0;
  };

  /* 2. Add ARMv5TE LDRD / STRD instructions */
  var prevStepArm = ArmCpu.prototype.stepArm;
  ArmCpu.prototype.stepArm = function (pc) {
    var op = this.mem.r32(pc);
    var cond = (op >>> 28) & 0xF;
    if (cond !== 0xF && this.condPass(cond)) {
      if (((op >>> 25) & 7) === 0 && ((op >>> 20) & 1) === 0 && (op & 0xD0) === 0xD0) {
        var P = (op >>> 24) & 1, U = (op >>> 23) & 1, I = (op >>> 22) & 1, W = (op >>> 21) & 1;
        var rn = (op >>> 16) & 0xF, rd = (op >>> 12) & 0xF;
        var isStrd = ((op >>> 5) & 1) === 1;
        var off = I ? (((op >>> 4) & 0xF0) | (op & 0xF)) : (this.r[op & 0xF] >>> 0);
        var base = (rn === 15) ? ((pc + 8) >>> 0) : (this.r[rn] >>> 0);
        var wb = U ? (base + off) : (base - off);
        var addr = (P ? wb : base) >>> 0;
        if (isStrd) {
          this.mem.w32(addr, this.r[rd]);
          this.mem.w32((addr + 4) >>> 0, this.r[(rd + 1) & 0xF]);
        } else {
          this.r[rd] = this.mem.r32(addr);
          this.r[(rd + 1) & 0xF] = this.mem.r32((addr + 4) >>> 0);
        }
        if ((!P || W) && rn !== 15 && (isStrd || (rd !== rn && ((rd + 1) & 0xF) !== rn))) {
          this.r[rn] = wb >>> 0;
        }
        this.r[15] = (pc + 4) >>> 0;
        return;
      }
    }
    prevStepArm.call(this, pc);
  };

  /* 3. Diagnostic dump helper */
  ArmCpu.prototype.dumpState = function (reason) {
    var pc = this.r[15] >>> 0;
    var op = this.flagT ? this.mem.r16(pc) : this.mem.r32(pc);
    var nearby = [];
    var step = this.flagT ? 2 : 4;
    for (var o = -4; o <= 3; o++) {
      var a = (pc + o * step) >>> 0;
      var v = this.flagT ? this.mem.r16(a) : this.mem.r32(a);
      nearby.push((o === 0 ? "*" : "") + "0x" + v.toString(16));
    }
    var lines = [
      reason + " | PC=0x" + pc.toString(16) + " (" + (this.flagT ? "Thumb" : "ARM") + " op=0x" + op.toString(16) + ")",
      "Code: " + nearby.join(" "),
      "R0=0x" + (this.r[0] >>> 0).toString(16) + " R1=0x" + (this.r[1] >>> 0).toString(16) +
        " R2=0x" + (this.r[2] >>> 0).toString(16) + " R3=0x" + (this.r[3] >>> 0).toString(16) +
        " R4=0x" + (this.r[4] >>> 0).toString(16) + " R5=0x" + (this.r[5] >>> 0).toString(16),
      "SP=0x" + (this.r[13] >>> 0).toString(16) + " LR=0x" + (this.r[14] >>> 0).toString(16) +
        " CPSR=0x" + (this.getCPSR() >>> 0).toString(16)
    ];
    if (this.apiTrace && this.apiTrace.length > 0) {
      var calls = [];
      for (var i = 0; i < this.apiTrace.length; i++) {
        var t = this.apiTrace[i];
        calls.push(t[0] + "(0x" + t[1].toString(16) + ",0x" + t[2].toString(16) + ")->" + t[3]);
      }
      lines.push("Last APIs: " + calls.join(" | "));
    }
    if (this.onError) this.onError(lines.join("\n"));
  };

  /* 4. Fix nested runCpu + detect self-loop (B .) + 50M cycle limit */
  ArmCpu.prototype.runCpu = function (entry, args, maxCycles) {
    args = args || [];
    maxCycles = maxCycles || 50000000;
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

    this.runDepth = (this.runDepth || 0) + 1;
    var myDepth = this.runDepth;
    var startCycles = this.cycles;

    while (this.runDepth >= myDepth && (this.cycles - startCycles) < maxCycles) {
      var pc = this.r[15] >>> 0;
      if (pc < 0x1000) {
        this.dumpState("CPU ERROR: Jump to low/NULL address");
        this.runDepth = myDepth - 1;
        break;
      }
      if (pc >= this.stubStart && pc < this.stubEnd) {
        if (pc === (this.idleAddr & ~1)) {
          this.runDepth = myDepth - 1;
          break;
        }
        if (this.stubHandler) {
          this.stubHandler(pc);
        }
        this.writePC(this.r[14], true);
        continue;
      }
      if ((this.flagT && this.mem.r16(pc) === 0xE7FE) || (!this.flagT && this.mem.r32(pc) === 0xEAFFFFFE)) {
        this.dumpState("CPU halted on infinite B . loop");
        this.runDepth = myDepth - 1;
        break;
      }
      this.cycles++;
      if (this.flagT) this.stepThumb(pc);
      else this.stepArm(pc);
    }

    if (this.runDepth >= myDepth) {
      this.runDepth = myDepth - 1;
      this.dumpState("WARN: Cycle limit (" + maxCycles + ") hit");
    }
    if (extra > 0) this.r[13] = (this.r[13] + extra * 4) >>> 0;
    return this.r[0] >>> 0;
  };

  /* 5. Fix struct frame_prop C alignment */
  MreRuntime.prototype._getImgProp = function (hcanvas, frameIdx) {
    if (!hcanvas) return 0;
    var cs = this._findCanvasSig(hcanvas);
    if (!cs) return 0;
    var fp = this._getFramePtr(cs, frameIdx) || (cs + 12);
    var p = this.scratchFrameProp;
    this.mem.w8(p + 0, this.mem.r8(fp + 0));
    this.mem.w8(p + 1, 0);
    this.mem.w16(p + 2, this.mem.r16(fp + 1));
    this.mem.w16(p + 4, this.mem.r16(fp + 3));
    this.mem.w16(p + 6, this.mem.r16(fp + 5));
    this.mem.w16(p + 8, this.mem.r16(fp + 7));
    this.mem.w16(p + 10, this.mem.r16(fp + 9) * 10);
    this.mem.w8(p + 12, this.mem.r8(fp + 11));
    this.mem.w32(p + 16, this.mem.r32(fp + 12));
    this.mem.w32(p + 20, this.mem.r32(fp + 16));
    return p;
  };

  /* 6. Fixed KeyHandler Scanner (CMP + SUB + LDR pool + B/BL targets + raw dump) */
  MreRuntime.prototype.scanKeyHandlerConstants = function () {
    if (!this.app || !this.app.keyHandler) {
      this.log("No keyHandler registered by app.");
      return;
    }
    var mem = this.mem;
    var entry = this.app.keyHandler >>> 0;
    var isThumb = (entry & 1) === 1;
    var base = entry & ~1;
    var found = [];
    var seen = {};
    var visited = {};

    function addVal(v) {
      if (v >= -30 && v <= 127 && !seen[v]) {
        seen[v] = true;
        found.push(v);
      }
    }

    function scanArmFunc(fnAddr, depth) {
      if (visited[fnAddr] || depth > 3) return;
      visited[fnAddr] = true;
      for (var off = 0; off < 2048; off += 4) {
        var pc = (fnAddr + off) >>> 0;
        var op = mem.r32(pc);
        if (op === 0) break;
        var opc = op & 0x0FF00000;
        if (opc === 0x03500000 || opc === 0x03700000 || opc === 0x02400000 || opc === 0x02500000 || opc === 0x02800000 || opc === 0x02900000) {
          var rot = ((op >>> 8) & 0xF) * 2;
          var imm = op & 0xFF;
          var val = rot ? (((imm >>> rot) | (imm << (32 - rot))) >>> 0) : imm;
          if (opc === 0x03700000 || opc === 0x02800000 || opc === 0x02900000) val = (-(val | 0));
          addVal(val | 0);
        }
        if ((op & 0x0F7F0000) === 0x051F0000) {
          var u = (op >>> 23) & 1;
          var lOff = op & 0xFFF;
          var pv = mem.r32s((pc + 8 + (u ? lOff : -lOff)) >>> 0);
          addVal(pv);
        }
        if (((op >>> 25) & 7) === 5) {
          var boff = (op << 8) >> 6;
          var tgt = (pc + 8 + boff) >>> 0;
          if (tgt >= 0x10000 && tgt < mem.size) scanArmFunc(tgt, depth + 1);
        }
      }
    }

    if (isThumb) {
      for (var off = 0; off < 1024; off += 2) {
        var insn = mem.r16(base + off);
        if (((insn >>> 11) & 0x1F) === 5 || ((insn >>> 11) & 0x1F) === 7) addVal(insn & 0xFF);
      }
    } else {
      scanArmFunc(base, 0);
    }

    this.log("KeyHandler @0x" + entry.toString(16) + " key-range constants: " + found.join(", "));
  };

  /* 7. Missing symbols + CPU diagnostics */
  var prevBuild = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    var self = this;
    this.cpu.onError = function (msg) { self.log(msg); };
    this.cpu.apiTrace = [];
    prevBuild.call(this);

    var mem = this.mem, cpu = this.cpu;
    function arg(i) { return i < 4 ? (cpu.r[i] >>> 0) : mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0); }
    function args(i) { return arg(i) | 0; }

    this.api.vm_get_removable_driver = this.api.vm_get_removeable_driver;
    this.api.vm_reg_keypad_callback = this.api.vm_reg_keyboard_callback;
    this.api.vm_graphic_get_img_buffer = function () {
      var c = arg(0), fidx = arg(1) & 0xFF;
      if (!c) return 0;
      var cs = self._findCanvasSig(c);
      if (!cs) return 0;
      var fp = self._getFramePtr(cs, fidx);
      return fp ? ((fp + 20) >>> 0) : 0;
    };

    /* Audio symbols */
    this.api.vm_audio_play_bytes_no_block = this.api.vm_audio_play_bytes;
    this.api.vm_audio_stop_all = function () {
      self.api.vm_audio_stop();
      self._stopMidi();
      return 0;
    };
    this.api.vm_audio_play_beep = function () { return 0; };

    /* Storage & Multi-language symbols */
    this.api.vm_storage_open = function () {
      if (!self.app) return -1;
      var key = "e:\\__storage_" + (self.app.name || "app").toLowerCase() + ".bin";
      if (!self.vfs[key]) self.vfs[key] = new Uint8Array(0);
      var fd = self.app.nextFd++;
      self.app.files[fd] = { key: key, pos: 0 };
      return fd;
    };
    this.api.vm_storage_close = function () { self._fileClose(args(0)); return 0; };
    this.api.vm_storage_read = function () {
      var fd = args(0), buf = arg(1), off = arg(2), sz = arg(3), nreadPtr = arg(4);
      var f = self.app && self.app.files[fd];
      if (!f || !self.vfs[f.key]) return -1;
      var data = self.vfs[f.key];
      var avail = Math.max(0, Math.min(sz, data.length - off));
      if (avail > 0) mem.writeBytes(buf, data, off, avail);
      if (nreadPtr) mem.w32(nreadPtr, avail);
      return 0;
    };
    this.api.vm_storage_write = function () {
      var fd = args(0), buf = arg(1), off = arg(2), sz = arg(3), nwritePtr = arg(4);
      var f = self.app && self.app.files[fd];
      if (!f || !self.vfs[f.key]) return -1;
      var cur = self.vfs[f.key];
      var end = off + sz;
      if (end > cur.length) {
        var next = new Uint8Array(end);
        next.set(cur);
        self.vfs[f.key] = next;
        cur = next;
      }
      cur.set(mem.u8.subarray(buf, buf + sz), off);
      self._persistFile(f.key);
      if (nwritePtr) mem.w32(nwritePtr, sz);
      return 0;
    };
    this.api.vm_mul_lang_init = function () { return 0; };
    this.api.vm_mul_lang_deinit = function () { return 0; };
    this.api.vm_mul_lang_set_lang = function () { return 0; };
    this.api.vm_mul_lang_get_lang = function () { return 44; };
    this.api.vm_mul_lang_get_string = function () { return 0; };

    /*this.api.vm_sms_get_sc_address_syn = function () {
      var a0 = arg(0), a1 = arg(1);
  
      var buf = (a0 >= 0x10000) ? a0 : ((a1 >= 0x10000) ? a1 : 0);
      if (buf) mem.writeWStr(buf, "+8613800100500", 20);
      return 0;
    };*/
    
    this.api.vm_get_battery_level = function () { return 100; };
    this.api.vm_vibrator_once = function () {};
    this.api.vm_vibrator_on = function () {};
    this.api.vm_vibrator_off = function () {};
    
    this.symNames = [];
    for (var k in this.api) {
      if (this.api.hasOwnProperty(k)) this.symNames.push(k);
    }
    var stubSize = this.symNames.length * 2 + 2;
    this.stubBase = mem.sharedMalloc(stubSize, false, 4);
    for (var i = 0; i < this.symNames.length; i++) {
      mem.w8(this.stubBase + i * 2, 0x70);
      mem.w8(this.stubBase + i * 2 + 1, 0x47);
    }
    this.idleAddr = (this.stubBase + this.symNames.length * 2) | 1;
    mem.w8(this.stubBase + this.symNames.length * 2, 0xFE);
    mem.w8(this.stubBase + this.symNames.length * 2 + 1, 0xE7);
    cpu.idleAddr = this.idleAddr;
    cpu.stubStart = this.stubBase;
    cpu.stubEnd = this.stubBase + stubSize;

    cpu.stubHandler = function (pc) {
      var idx = (pc - self.stubBase) >> 1;
      var name = self.symNames[idx];
      if (name && self.api[name]) {
        var a0 = cpu.r[0] >>> 0, a1 = cpu.r[1] >>> 0;
        var ret = self.api[name]();
        if (ret !== undefined) cpu.r[0] = ret >>> 0;
        cpu.apiTrace.push([name, a0, a1, cpu.r[0] >>> 0]);
        if (cpu.apiTrace.length > 16) cpu.apiTrace.shift();
      }
    };
  };

  /* --- 8. Pure ES5 Baseline JPEG Decoder --- */
  var JPEG_ZIGZAG = [
     0,  1,  8, 16,  9,  2,  3, 10, 17, 24, 32, 25, 18, 11,  4,  5,
    12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13,  6,  7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
    58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63
  ];
  var JPEG_COS = (function () {
    var t = new Float64Array(64);
    for (var u = 0; u < 8; u++) {
      var cu = (u === 0) ? (1 / Math.SQRT2) : 1;
      for (var x = 0; x < 8; x++) {
        t[u * 8 + x] = cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * 0.5;
      }
    }
    return t;
  })();

  function decodeJpegEs5(b) {
    if (!b || b.length < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return null;
    var pos = 2, w = 0, h = 0, dri = 0;
    var qt = [{}, {}, {}, {}], dht = [{}, {}], comps = [], maxH = 1, maxV = 1;

    function idct8x8(block, out) {
      var tmp = new Float64Array(64);
      var y, x, u, v, s;
      for (v = 0; v < 8; v++) {
        var rOff = v * 8;
        for (x = 0; x < 8; x++) {
          s = 0;
          for (u = 0; u < 8; u++) {
            var val = block[rOff + u];
            if (val !== 0) s += val * JPEG_COS[u * 8 + x];
          }
          tmp[rOff + x] = s;
        }
      }
      for (y = 0; y < 8; y++) {
        for (x = 0; x < 8; x++) {
          s = 0;
          for (v = 0; v < 8; v++) s += tmp[v * 8 + x] * JPEG_COS[v * 8 + y];
          var px = Math.round(s + 128);
          out[y * 8 + x] = px < 0 ? 0 : (px > 255 ? 255 : px);
        }
      }
    }

    while (pos < b.length) {
      while (pos < b.length && b[pos] !== 0xFF) pos++;
      while (pos < b.length && b[pos] === 0xFF) pos++;
      if (pos >= b.length) break;
      var marker = b[pos++];
      if (marker === 0xD9) break;
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
      if (pos + 1 >= b.length) break;
      var segLen = (b[pos] << 8) | b[pos + 1];
      var segEnd = pos + segLen;
      pos += 2;

      if (marker === 0xDB) { /* DQT */
        while (pos < segEnd) {
          var qinfo = b[pos++], qprec = qinfo >> 4, qid = qinfo & 0xF;
          var qarr = new Int32Array(64);
          for (var qi = 0; qi < 64; qi++) {
            qarr[qi] = qprec ? ((b[pos++] << 8) | b[pos++]) : b[pos++];
          }
          qt[qid] = qarr;
        }
      } else if (marker === 0xC0 || marker === 0xC1) { /* SOF0 / SOF1 */
        pos++; /* precision */
        h = (b[pos] << 8) | b[pos + 1];
        w = (b[pos + 2] << 8) | b[pos + 3];
        var nf = b[pos + 4]; pos += 5;
        comps = []; maxH = 1; maxV = 1;
        for (var ci = 0; ci < nf; ci++) {
          var cid = b[pos++], sf = b[pos++], qtid = b[pos++];
          var ch = sf >> 4, cv = sf & 0xF;
          if (ch > maxH) maxH = ch;
          if (cv > maxV) maxV = cv;
          comps.push({ id: cid, h: ch, v: cv, qtId: qtid, dcId: 0, acId: 0, dcPred: 0 });
        }
      } else if (marker === 0xC2) {
        return null; /* Progressive JPEG not supported */
      } else if (marker === 0xC4) { /* DHT */
        while (pos < segEnd) {
          var hinfo = b[pos++], tc = hinfo >> 4, th = hinfo & 0xF;
          var counts = [];
          for (var li = 0; li < 16; li++) counts[li] = b[pos++];
          var table = {}, code = 0, maxBits = 0;
          for (var bl = 1; bl <= 16; bl++) {
            var cnt = counts[bl - 1];
            for (var k = 0; k < cnt; k++) {
              table[(bl << 16) | code] = b[pos++];
              code++;
              maxBits = bl;
            }
            code <<= 1;
          }
          dht[tc][th] = { table: table, maxBits: maxBits };
        }
      } else if (marker === 0xDD) { /* DRI */
        dri = (b[pos] << 8) | b[pos + 1];
      } else if (marker === 0xDA) { /* SOS */
        var ns = b[pos++];
        var scanComps = [];
        for (var si = 0; si < ns; si++) {
          var scId = b[pos++], tdta = b[pos++];
          for (var cIdx = 0; cIdx < comps.length; cIdx++) {
            if (comps[cIdx].id === scId) {
              comps[cIdx].dcId = tdta >> 4;
              comps[cIdx].acId = tdta & 0xF;
              scanComps.push(comps[cIdx]);
              break;
            }
          }
        }
        pos += 3;
        if (w <= 0 || h <= 0 || scanComps.length === 0) return null;

        var mcuW = maxH * 8, mcuH = maxV * 8;
        var mcusX = Math.ceil(w / mcuW), mcusY = Math.ceil(h / mcuH);
        var bufW = mcusX * mcuW, bufH = mcusY * mcuH;
        for (var c2 = 0; c2 < comps.length; c2++) {
          comps[c2].data = new Uint8Array(bufW * bufH);
        }

        var bitBuf = 0, bitCnt = 0;
        function nextJpegByte() {
          if (pos >= b.length) return 0;
          var v = b[pos++];
          if (v === 0xFF) {
            if (pos < b.length && b[pos] === 0x00) { pos++; return 0xFF; }
            pos--;
            return 0;
          }
          return v;
        }
        function getBits(n) {
          if (n === 0) return 0;
          while (bitCnt < n) {
            bitBuf = (bitBuf << 8) | nextJpegByte();
            bitCnt += 8;
          }
          bitCnt -= n;
          return (bitBuf >>> bitCnt) & ((1 << n) - 1);
        }
        function decodeHuff(ht) {
          var c = 0;
          for (var l = 1; l <= ht.maxBits; l++) {
            c = (c << 1) | getBits(1);
            var sym = ht.table[(l << 16) | c];
            if (sym !== undefined) return sym;
          }
          return 0;
        }
        function extendSign(val, n) {
          if (n === 0) return 0;
          return val < (1 << (n - 1)) ? (val - (1 << n) + 1) : val;
        }

        var dctBlock = new Int32Array(64), pixBlock = new Uint8Array(64);
        var mcuCount = 0;
        for (var my = 0; my < mcusY; my++) {
          for (var mx = 0; mx < mcusX; mx++) {
            if (dri > 0 && mcuCount > 0 && (mcuCount % dri) === 0) {
              bitBuf = 0; bitCnt = 0;
              for (var rc = 0; rc < scanComps.length; rc++) scanComps[rc].dcPred = 0;
              if (pos + 1 < b.length && b[pos] === 0xFF && b[pos + 1] >= 0xD0 && b[pos + 1] <= 0xD7) pos += 2;
            }
            for (var sci = 0; sci < scanComps.length; sci++) {
              var comp = scanComps[sci];
              var qtbl = qt[comp.qtId], dcHt = dht[0][comp.dcId], acHt = dht[1][comp.acId];
              if (!qtbl || !dcHt || !acHt) return null;
              var scaleX = maxH / comp.h, scaleY = maxV / comp.v;

              for (var cv2 = 0; cv2 < comp.v; cv2++) {
                for (var ch2 = 0; ch2 < comp.h; ch2++) {
                  for (var zi = 0; zi < 64; zi++) dctBlock[zi] = 0;
                  var dcLen = decodeHuff(dcHt);
                  comp.dcPred += extendSign(getBits(dcLen), dcLen);
                  dctBlock[0] = comp.dcPred * qtbl[0];

                  var idx = 1;
                  while (idx < 64) {
                    var rs = decodeHuff(acHt);
                    if (rs === 0) break;
                    var run = rs >> 4, sz = rs & 0xF;
                    if (sz === 0) {
                      if (run === 15) { idx += 16; continue; }
                      break;
                    }
                    idx += run;
                    if (idx < 64) {
                      dctBlock[JPEG_ZIGZAG[idx]] = extendSign(getBits(sz), sz) * qtbl[idx];
                      idx++;
                    }
                  }
                  idct8x8(dctBlock, pixBlock);
                  var bx = mx * mcuW + ch2 * 8 * scaleX;
                  var by = my * mcuH + cv2 * 8 * scaleY;
                  for (var py = 0; py < 8; py++) {
                    for (var px = 0; px < 8; px++) {
                      var pv = pixBlock[py * 8 + px];
                      for (var sy = 0; sy < scaleY; sy++) {
                        for (var sx = 0; sx < scaleX; sx++) {
                          comp.data[(by + py * scaleY + sy) * bufW + (bx + px * scaleX + sx)] = pv;
                        }
                      }
                    }
                  }
                }
              }
            }
            mcuCount++;
          }
        }

        var rgba = new Uint8Array(w * h * 4);
        var cY = comps[0].data;
        var cCb = comps.length >= 3 ? comps[1].data : null;
        var cCr = comps.length >= 3 ? comps[2].data : null;
        for (var y = 0; y < h; y++) {
          for (var x = 0; x < w; x++) {
            var si2 = y * bufW + x, di2 = (y * w + x) * 4;
            var yv = cY[si2];
            if (!cCb) {
              rgba[di2] = yv; rgba[di2 + 1] = yv; rgba[di2 + 2] = yv; rgba[di2 + 3] = 255;
            } else {
              var cb = cCb[si2] - 128, cr = cCr[si2] - 128;
              var rr = Math.round(yv + 1.402 * cr);
              var gg = Math.round(yv - 0.344136 * cb - 0.714136 * cr);
              var bb = Math.round(yv + 1.772 * cb);
              rgba[di2] = rr < 0 ? 0 : (rr > 255 ? 255 : rr);
              rgba[di2 + 1] = gg < 0 ? 0 : (gg > 255 ? 255 : gg);
              rgba[di2 + 2] = bb < 0 ? 0 : (bb > 255 ? 255 : bb);
              rgba[di2 + 3] = 255;
            }
          }
        }
        return [{ w: w, h: h, x: 0, y: 0, delay: 0, hasTrans: false, trans565: 0, rgba: rgba }];
      }
      pos = segEnd;
    }
    return null;
  }

  /* Hook JPEG into _loadImage */
  var prevLoadImg = MreRuntime.prototype._loadImage;
  MreRuntime.prototype._loadImage = function (imgAddr, imgLen, cf, resizeW, resizeH) {
    cf = cf || 0;
    if (!this.app || !imgAddr || imgLen <= 0 || cf >= 4) return 0;
    var raw = this.mem.u8.subarray(imgAddr, imgAddr + imgLen);
    if (imgLen >= 4 && raw[0] === 0xFF && raw[1] === 0xD8) {
      var frames = decodeJpegEs5(raw);
      if (!frames || !frames.length) return 0;
      var f = frames[0];
      if (resizeW > 0 && resizeH > 0) {
        var out = new Uint8Array(resizeW * resizeH * 4);
        for (var ry = 0; ry < resizeH; ry++) {
          var sy = Math.floor(ry * f.h / resizeH);
          for (var rx = 0; rx < resizeW; rx++) {
            var sx = Math.floor(rx * f.w / resizeW);
            var si = (sy * f.w + sx) * 4, di = (ry * resizeW + rx) * 4;
            out[di] = f.rgba[si]; out[di + 1] = f.rgba[si + 1]; out[di + 2] = f.rgba[si + 2]; out[di + 3] = 255;
          }
        }
        f = { w: resizeW, h: resizeH, x: 0, y: 0, delay: 0, hasTrans: false, trans565: 0, rgba: out };
      }
      var bpp = cf === 0 ? 2 : (cf === 1 ? 3 : 4);
      var canvas = this.app.appMemory.malloc(32 + f.w * f.h * bpp, false, 4);
      if (!canvas) return 0;
      this.mem.writeCStr(canvas, "MTKCANVAS");
      this.mem.w8(canvas + 9, 1); this.mem.w8(canvas + 10, 0xFF); this.mem.w8(canvas + 11, cf);
      var fp = canvas + 12;
      this.mem.memset(fp, 0, 20);
      this.mem.w16(fp + 5, f.w); this.mem.w16(fp + 7, f.h);
      this.mem.w32(fp + 12, 0xFFFFFFFF); this.mem.w32(fp + 16, f.w * f.h * bpp);
      var pix = fp + 20;
      for (var p = 0; p < f.w * f.h; p++) {
        var r = f.rgba[p * 4], g = f.rgba[p * 4 + 1], bl = f.rgba[p * 4 + 2];
        if (cf === 0) this.mem.w16(pix + p * 2, ((r >> 3) << 11) | ((g >> 2) << 5) | (bl >> 3));
        else if (cf === 1) { this.mem.w8(pix + p * 3, r); this.mem.w8(pix + p * 3 + 1, g); this.mem.w8(pix + p * 3 + 2, bl); }
        else { this.mem.w8(pix + p * 4, r); this.mem.w8(pix + p * 4 + 1, g); this.mem.w8(pix + p * 4 + 2, bl); this.mem.w8(pix + p * 4 + 3, 255); }
      }
      return canvas;
    }
    return prevLoadImg.call(this, imgAddr, imgLen, cf, resizeW, resizeH);
  };

  /* --- 9. Fix _fileOpen bitflags & launch MIDI cleanup --- */
  MreRuntime.prototype._fileOpen = function (path, mode) {
    if (!this.app || !path) return -1;
    var k = this._normPath(path);
    var exists = !!this.vfs[k];
    var isCreateAlways = (mode & MRE_CONST.MODE_CREATE_ALWAYS_WRITE) !== 0;
    var isWriteOrAppend = (mode & (MRE_CONST.MODE_WRITE | MRE_CONST.MODE_APPEND)) !== 0;
    if (!isCreateAlways && !isWriteOrAppend && !exists) return -2;
    if (isCreateAlways || (!exists && isWriteOrAppend)) {
      this.vfs[k] = new Uint8Array(0);
    }
    var fd = this.app.nextFd++;
    this.app.files[fd] = { key: k, pos: (mode & MRE_CONST.MODE_APPEND) ? this.vfs[k].length : 0 };
    return fd;
  };

  var prevLaunch = MreRuntime.prototype.launch;
  MreRuntime.prototype.launch = function (fileBytes, filename) {
    if (this._stopMidi) this._stopMidi();
    prevLaunch.call(this, fileBytes, filename);
  };

  /* --- 10. All Missing MRE Symbols from Error Log --- */
  var prevBuild2 = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    prevBuild2.call(this);
    var self = this, mem = this.mem, cpu = this.cpu;
    function arg(i) { return i < 4 ? (cpu.r[i] >>> 0) : mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0); }
    function args(i) { return arg(i) | 0; }

    /* Fix vm_wstrcmp ordering & negative textout length & create_layer_cf */
    this.api.vm_wstrcmp = function () {
      var a = arg(0), b = arg(1); if (!a || !b) return -1;
      var i = 0;
      while (true) {
        var ca = mem.r16(a + i * 2), cb = mem.r16(b + i * 2);
        if (ca !== cb || ca === 0) return ca - cb;
        i++;
      }
    };
    this.api.vm_graphic_textout = function () {
      var len = args(4);
      var s = mem.readWStr(arg(3), len < 0 ? 4096 : len);
      self._textOut(arg(0), args(1), args(2), s, len < 0 ? s.length : len, arg(5) & 0xFFFF);
    };
    this.api.vm_graphic_textout_to_layer = function () {
      var h = args(0), len = args(4);
      if (!self.app || !self.app.layers[h]) return -1;
      var s = mem.readWStr(arg(3), len < 0 ? 4096 : len);
      self._textOut(self.app.layers[h].buf, args(1), args(2), s, len < 0 ? s.length : len, self.app.globalColor565);
      return 0;
    };
    this.api.vm_graphic_create_layer_cf = function () {
      return self._createLayerEx(args(1), args(2), args(3), args(4), args(5), args(6), arg(7));
    };

    /* Graphics missing APIs */
    function drawImageMem(h, x, y, data, size, frameIdx, rw, rh) {
      if (!self.app || !self.app.layers[h] || !data || size <= 0) return -1;
      var c = self._loadImage(data, size, 0, rw || 0, rh || 0);
      if (!c) return -1;
      var fp = self._getFramePtr(c, frameIdx || 0) || (c + 12);
      var w = mem.r16(fp + 5), h2 = mem.r16(fp + 7);
      self._blt(self.app.layers[h].buf, x, y, c, 0, 0, w, h2, frameIdx || 0, 255, false);
      self.app.appMemory.free(c);
      return 0;
    }
    this.api.vm_graphic_draw_image_from_memory = function () {
      return drawImageMem(args(0), args(1), args(2), arg(3), args(4), args(5), 0, 0);
    };
    this.api.vm_graphic_draw_resized_image_from_memory = function () {
      return drawImageMem(args(0), args(1), args(2), arg(3), args(4), 0, args(5), args(6));
    };
    this.api.vm_graphic_draw_gif_image_from_memory = function () {
      return drawImageMem(args(0), args(1), args(2), arg(3), args(4), args(5), 0, 0);
    };
    this.api.vm_graphic_draw_resized_gif_image_from_memory = function () {
      return drawImageMem(args(0), args(1), args(2), arg(3), args(4), 0, args(5), args(6));
    };
    this.api.vm_graphic_set_alpha_blending_layer = function () { return 0; };
    this.api.vm_graphic_set_layer_opacity = function () {
      var h = args(0);
      if (!self.app || !self.app.layers[h]) return -1;
      self.app.layers[h].opacity = args(1);
      return 0;
    };
    this.api.vm_graphic_layer_set_trans_color = function () {
      var h = args(0);
      if (!self.app || !self.app.layers[h]) return -1;
      self.app.layers[h].transColor = args(1);
      return 0;
    };
    this.api.vm_graphic_rotate_layer = function () {
      var h = args(0), deg = args(1);
      if (!self.app || !self.app.layers[h]) return -1;
      var L = self.app.layers[h], w = L.w, hh = L.h;
      var tmp = new Uint16Array(w * hh);
      var x, y;
      for (y = 0; y < hh; y++) for (x = 0; x < w; x++) tmp[y * w + x] = mem.r16(L.buf + (y * w + x) * 2);
      if (deg === 90 || deg === 1) {
        for (y = 0; y < hh; y++) for (x = 0; x < w; x++) mem.w16(L.buf + (x * hh + (hh - 1 - y)) * 2, tmp[y * w + x]);
        L.w = hh; L.h = w;
      } else if (deg === 180 || deg === 2) {
        for (y = 0; y < hh; y++) for (x = 0; x < w; x++) mem.w16(L.buf + ((hh - 1 - y) * w + (w - 1 - x)) * 2, tmp[y * w + x]);
      } else if (deg === 270 || deg === 3) {
        for (y = 0; y < hh; y++) for (x = 0; x < w; x++) mem.w16(L.buf + ((w - 1 - x) * hh + y) * 2, tmp[y * w + x]);
        L.w = hh; L.h = w;
      }
      var cs = self._findCanvasSig(L.buf);
      if (cs) { mem.w16(cs + 12 + 5, L.w); mem.w16(cs + 12 + 7, L.h); }
      return 0;
    };
    this.api.vm_graphic_polygon = function () {
      var h = args(0), ptsPtr = arg(1), n = args(2);
      if (!self.app || !self.app.layers[h] || n < 2) return;
      var buf = self.app.layers[h].buf, col = self.app.globalColor565;
      for (var i = 0; i < n; i++) {
        var j = (i + 1) % n;
        self._line(buf, mem.r32s(ptsPtr + i * 8), mem.r32s(ptsPtr + i * 8 + 4), mem.r32s(ptsPtr + j * 8), mem.r32s(ptsPtr + j * 8 + 4), col);
      }
    };

    /* Network / HTTP / Update / Shared Module Safe Stubs (prevents PC=0x0 jump!) */
    this.api.vm_get_apn_info = function () { return -1; };
    this.api.vm_get_default_apn_info = function () { return -1; };
    this.api.vm_get_encoded_dtacct_id = function () { return -1; };
    this.api.vm_asyn_http_req = function () { return -1; };
    this.api.vm_get_asyn_http_req_handle = function () { return -1; };
    this.api.vm_cancel_asyn_http_req = function () { return -1; };
    this.api.vm_update_check_version = function () { return -1; };
    this.api.vm_update_download = function () { return -1; };
    this.api.vm_update_update_file = function () { return -1; };
    this.api.vm_sm_load = function () { return -1; };
    this.api.vm_sm_loadw = function () { return -1; };
    this.api.vm_sm_unload = function () { return 0; };
    this.api.vm_sm_get_func_entry = function () { return 0; };
    this.api.vm_sm_reg_msg_proc = function () { return 0; };
    this.api.vm_sm_get_handle_by_package_name = function () { return -1; };
    this.api.vm_sm_set_sb_by_handle = function () { return 0; };
    this.api.vm_sm_set_sb_by_ptr = function () { return 0; };
    this.api.vm_sm_set_sb_for_invoker = function () { return 0; };
    this.api.vm_sm_reset_sb = function () { return 0; };
    this.api.vm_pmng_state = function () { return /* foreground state constant from vmpromng.h */; };
    /* Rebuild stub table with newly added symbols */
    this.symNames = [];
    for (var k in this.api) {
      if (this.api.hasOwnProperty(k)) this.symNames.push(k);
    }
    var stubSize = this.symNames.length * 2 + 2;
    this.stubBase = mem.sharedMalloc(stubSize, false, 4);
    for (var i = 0; i < this.symNames.length; i++) {
      mem.w8(this.stubBase + i * 2, 0x70);
      mem.w8(this.stubBase + i * 2 + 1, 0x47);
    }
    this.idleAddr = (this.stubBase + this.symNames.length * 2) | 1;
    mem.w8(this.stubBase + this.symNames.length * 2, 0xFE);
    mem.w8(this.stubBase + this.symNames.length * 2 + 1, 0xE7);
    cpu.idleAddr = this.idleAddr;
    cpu.stubStart = this.stubBase;
    cpu.stubEnd = this.stubBase + stubSize;
  };





  /* --- 11. Performance Optimization: Unified Flat stepArm (No triple-wrap / no closure) --- */
  function imul32Fast(a, b) {
    var ah = (a >>> 16) & 0xFFFF, al = a & 0xFFFF;
    var bh = (b >>> 16) & 0xFFFF, bl = b & 0xFFFF;
    return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0)) | 0;
  }

  ArmCpu.prototype.stepArm = function (pc) {
    var u8 = this.mem.u8;
    var op = (u8[pc] | (u8[pc + 1] << 8) | (u8[pc + 2] << 16) | (u8[pc + 3] << 24)) >>> 0;
    var cond = (op >>> 28) & 0xF;
    var r = this.r;

    if (cond === 0xF) {
      if (((op >>> 25) & 7) === 5) {
        var offB = ((op << 8) >> 6) + (((op >>> 24) & 1) << 1);
        r[14] = (pc + 4) >>> 0;
        this.flagT = 1;
        r[15] = ((pc + 8 + offB) & ~1) >>> 0;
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
        if (qb > 2147483647) qb = 2147483647;
        else if (qb < -2147483648) qb = -2147483648;
      }
      var qsum = (qOp === 0 || qOp === 2) ? (qa + qb) : (qa - qb);
      if (qsum > 2147483647) qsum = 2147483647;
      else if (qsum < -2147483648) qsum = -2147483648;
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
      if (sub === 0) {
        r[(op >>> 16) & 0xF] = (sx * sy + (r[(op >>> 12) & 0xF] | 0)) >>> 0;
        r[15] = (pc + 4) >>> 0;
        return;
      } else if (sub === 3) {
        r[(op >>> 16) & 0xF] = (sx * sy) >>> 0;
        r[15] = (pc + 4) >>> 0;
        return;
      }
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
      var cRm = op & 0xF;
      var vClz = ((cRm === 15) ? ((pc + 8) >>> 0) : r[cRm]) >>> 0;
      var cnt = 0;
      if (vClz === 0) cnt = 32;
      else {
        while ((vClz & 0x80000000) === 0) { vClz = (vClz << 1) >>> 0; cnt++; }
      }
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

    /* SWI */
    if (((op >>> 24) & 0xF) === 0xF) {
      r[15] = (pc + 4) >>> 0;
      return;
    }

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
            var loaded = this.mem.r32(cur);
            if (i === 15) { this.writePC(loaded, true); wrotePC = true; }
            else r[i] = loaded;
          } else {
            this.mem.w32(cur, (i === 15) ? ((pc + 12) >>> 0) : r[i]);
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
      if ((op >>> 20) & 1) this.setNZ(r[rdM]);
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
      var swpOld = swpB ? this.mem.r8(swpAdr) : this.mem.r32(swpAdr);
      if (swpB) this.mem.w8(swpAdr, r[op & 0xF]);
      else this.mem.w32(swpAdr, r[op & 0xF]);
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
      if (isStrd) {
        this.mem.w32(dAddr, r[dRd]);
        this.mem.w32((dAddr + 4) >>> 0, r[(dRd + 1) & 0xF]);
      } else {
        r[dRd] = this.mem.r32(dAddr);
        r[(dRd + 1) & 0xF] = this.mem.r32((dAddr + 4) >>> 0);
      }
      if ((!dP || dW) && dRn !== 15 && (isStrd || (dRd !== dRn && ((dRd + 1) & 0xF) !== dRn))) r[dRn] = dWb >>> 0;
      r[15] = (pc + 4) >>> 0;
      return;
    }

    /* Halfword / Signed Byte Transfer */
    if (bits27_25 === 0 && (op & 0x90) === 0x90 && (op & 0x60) !== 0) {
      var hP = (op >>> 24) & 1, hU = (op >>> 23) & 1, hI = (op >>> 22) & 1, hW = (op >>> 21) & 1, hL = (op >>> 20) & 1;
      var hRn = (op >>> 16) & 0xF, hRd = (op >>> 12) & 0xF, hSH = (op >>> 5) & 3;
      var hRm = op & 0xF;
      var hOff = hI ? (((op >>> 4) & 0xF0) | hRm) : (hRm === 15 ? ((pc + 8) >>> 0) : r[hRm]);
      var hBase = (hRn === 15) ? ((pc + 8) >>> 0) : r[hRn];
      var hWb = hU ? (hBase + hOff) : (hBase - hOff);
      var hAddr = (hP ? hWb : hBase) >>> 0;
      var hWrotePC = false;
      if (hL) {
        var hVal = (hSH === 1) ? this.mem.r16(hAddr) : (hSH === 2 ? (this.mem.r8s(hAddr) >>> 0) : (this.mem.r16s(hAddr) >>> 0));
        if (hRd === 15) { this.writePC(hVal, true); hWrotePC = true; }
        else r[hRd] = hVal;
      } else if (hSH === 1) {
        this.mem.w16(hAddr, (hRd === 15) ? ((pc + 8) >>> 0) : r[hRd]);
      }
      if ((!hP || hW) && hRn !== 15 && !(hL && hRd === hRn)) r[hRn] = hWb >>> 0;
      if (!hWrotePC) r[15] = (pc + 4) >>> 0;
      return;
    }

    /* MRS / MSR */
    if ((op & 0x0FBF0FFF) === 0x010F0000) { r[(op >>> 12) & 0xF] = this.getCPSR(); r[15] = (pc + 4) >>> 0; return; }
    if ((op & 0x0DB0F000) === 0x0120F000) {
      var msrVal = 0;
      if (op & 0x02000000) {
        var mrot = ((op >>> 8) & 0xF) * 2, mimm = op & 0xFF;
        msrVal = ((mimm >>> mrot) | (mimm << (32 - mrot))) >>> 0;
      } else {
        var mRm = op & 0xF;
        msrVal = (mRm === 15) ? ((pc + 8) >>> 0) : r[mRm];
      }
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
        var sr = this.shiftVal(rmVal, stype, amt, isRegSh === 1);
        op2 = sr[0]; shiftCarry = sr[1];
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
      if (dpS && !arith) { this.setNZ(res); this.flagC = shiftCarry; }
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
        var lVal = lB ? this.mem.r8(lAddr) : this.mem.r32(lAddr);
        if (lRd === 15) { this.writePC(lVal, true); lWrotePC = true; }
        else r[lRd] = lVal;
      } else {
        var sVal = (lRd === 15) ? ((pc + 12) >>> 0) : r[lRd];
        if (lB) this.mem.w8(lAddr, sVal);
        else this.mem.w32(lAddr, sVal);
      }
      if ((!lP || lW) && lRn !== 15 && !(lL && lRd === lRn)) r[lRn] = lWb >>> 0;
      if (!lWrotePC) r[15] = (pc + 4) >>> 0;
      return;
    }

    r[15] = (pc + 4) >>> 0;
  };

  /* --- 12. Fast Graphics (LUT + Direct u8 Row Loops for Blt, FillRect, FlushLayer) --- */
  var LUT_565_32 = (function () {
    var t = new Uint32Array(65536);
    var test = new ArrayBuffer(4);
    new Uint32Array(test)[0] = 0x01020304;
    var isLE = (new Uint8Array(test)[0] === 4);
    for (var c = 0; c < 65536; c++) {
      var r = ((c >>> 11) & 31) << 3;
      var g = ((c >>> 5) & 63) << 2;
      var b = (c & 31) << 3;
      t[c] = isLE ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0 : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
    }
    return t;
  })();

  MreRuntime.prototype.updateCanvas = function () {
    if (!this.img32) this.img32 = new Uint32Array(this.imgData.data.buffer);
    var dst = this.img32, s = this.screen565, lut = LUT_565_32;
    for (var i = 0; i < s.length; i++) dst[i] = lut[s[i]];
    this.ctx.putImageData(this.imgData, 0, 0);
    this.screenChanged = false;
  };

  MreRuntime.prototype._flushLayer = function (handlesPtr, count) {
    if (!this.app || !handlesPtr) return -1;
    var layers = this.app.layers, u8 = this.mem.u8, s565 = this.screen565;
    var ids = [];
    for (var i = 0; i < count; i++) {
      var h = this.mem.r32s(handlesPtr + i * 4);
      if (h < 0 || h >= layers.length) return -1;
      ids.push(h);
    }
    var W = MRE_CONST.SCREEN_WIDTH, H = MRE_CONST.SCREEN_HEIGHT;
    if (count === 1) {
      var L0 = layers[ids[0]];
      if (L0.x === 0 && L0.y === 0 && L0.w === W && L0.h === H && L0.transColor === -1) {
        var p = L0.buf, total = W * H;
        for (var k = 0; k < total; k++, p += 2) s565[k] = u8[p] | (u8[p + 1] << 8);
        this.screenChanged = true;
        this.updateCanvas();
        return 0;
      }
    }
    for (var sy = 0; sy < H; sy++) {
      var rowOff = sy * W;
      for (var sx = 0; sx < W; sx++) {
        for (var lid = count - 1; lid >= 0; lid--) {
          var L = layers[ids[lid]];
          var lx = sx - L.x, ly = sy - L.y;
          if (lx < 0 || lx >= L.w || ly < 0 || ly >= L.h) continue;
          var ptr = L.buf + (ly * L.w + lx) * 2;
          var col = u8[ptr] | (u8[ptr + 1] << 8);
          if (col === L.transColor) continue;
          s565[rowOff + sx] = col;
          break;
        }
      }
    }
    this.screenChanged = true;
    this.updateCanvas();
    return 0;
  };

  MreRuntime.prototype._fillRect = function (buf, x, y, width, height, lc, bc) {
    var cs = this._findCanvasSig(buf); if (!cs) return;
    var fp = cs + 12, w = this.mem.r16(fp + 5), h = this.mem.r16(fp + 7), pix = fp + 20;
    var b = this._clipBox(x, y, x + width, y + height, w, h);
    var u8 = this.mem.u8, x0 = b[0], y0 = b[1], x1 = b[2], y1 = b[3];
    if (x0 >= x1 || y0 >= y1) return;
    var bcL = bc & 0xFF, bcH = (bc >>> 8) & 0xFF;
    var lcL = lc & 0xFF, lcH = (lc >>> 8) & 0xFF;
    var rxEnd = x + width - 1, byEnd = y + height - 1;
    for (var sy = y0; sy < y1; sy++) {
      var p = pix + (sy * w + x0) * 2;
      var isBorderY = (sy === y || sy === byEnd);
      for (var sx = x0; sx < x1; sx++, p += 2) {
        if (isBorderY || sx === x || sx === rxEnd) { u8[p] = lcL; u8[p + 1] = lcH; }
        else { u8[p] = bcL; u8[p + 1] = bcH; }
      }
    }
  };

  var prevBlt = MreRuntime.prototype._blt;
  MreRuntime.prototype._blt = function (dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha) {
    var csD = this._findCanvasSig(dstBuf), csS = this._findCanvasSig(srcBuf);
    if (!csD || !csS) return;
    if (this.mem.r8(csD + 11) === 0 && this.mem.r8(csS + 11) === 0 && !useAlpha) {
      var fpD0 = csD + 12, fpS0 = this._getFramePtr(csS, frameIdx);
      if (!fpS0) return;
      var dw0 = this.mem.r16(fpD0 + 5), dh0 = this.mem.r16(fpD0 + 7), pD0 = fpD0 + 20;
      var sf0 = this.mem.r8(fpS0), sl0 = this.mem.r16(fpS0 + 1), st0 = this.mem.r16(fpS0 + 3);
      var sw0 = this.mem.r16(fpS0 + 5), sh0 = this.mem.r16(fpS0 + 7), stc0 = sf0 ? this.mem.r16(fpS0 + 12) : -1, pS0 = fpS0 + 20;
      var xo0 = xd - xs + sl0, yo0 = yd - ys + st0;
      var b0 = this._clipBox(xd, yd, xd + width, yd + height, dw0, dh0);
      if (b0[0] < xo0) b0[0] = xo0; if (b0[1] < yo0) b0[1] = yo0;
      if (b0[2] > xo0 + sw0) b0[2] = xo0 + sw0; if (b0[3] > yo0 + sh0) b0[3] = yo0 + sh0;
      var wPx = b0[2] - b0[0], hPx = b0[3] - b0[1];
      if (wPx <= 0 || hPx <= 0) return;
      var u8 = this.mem.u8, sStride = sw0 * 2, dStride = dw0 * 2;
      var sRow = pS0 + ((b0[1] - yo0) * sw0 + (b0[0] - xo0)) * 2;
      var dRow = pD0 + (b0[1] * dw0 + b0[0]) * 2;
      if (!sf0) {
        var rowBytes = wPx * 2;
        for (var ry = 0; ry < hPx; ry++) {
          u8.set(u8.subarray(sRow, sRow + rowBytes), dRow);
          sRow += sStride; dRow += dStride;
        }
      } else {
        for (var ry2 = 0; ry2 < hPx; ry2++) {
          var sp = sRow, dp = dRow;
          for (var rx = 0; rx < wPx; rx++, sp += 2, dp += 2) {
            var sc0 = u8[sp] | (u8[sp + 1] << 8);
            if (sc0 !== stc0) { u8[dp] = sc0 & 0xFF; u8[dp + 1] = sc0 >>> 8; }
          }
          sRow += sStride; dRow += dStride;
        }
      }
      return;
    }
    prevBlt.call(this, dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha);
  };

  /* --- 13. Opera Mini vm_global_* Memory Pool + APN Stub --- */
  var prevLaunchGlobal = MreRuntime.prototype.launch;
  MreRuntime.prototype.launch = function (fileBytes, filename) {
    if (this.app && this.app.globalAllocs) {
      for (var p in this.app.globalAllocs) {
        if (this.app.globalAllocs.hasOwnProperty(p)) this.mem.sharedFree(p >>> 0);
      }
    }
    prevLaunchGlobal.call(this, fileBytes, filename);
    if (this.app) this.app.globalAllocs = {};
  };

  var prevBuild3 = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    prevBuild3.call(this);
    var self = this, mem = this.mem, cpu = this.cpu;
    function arg(i) { return i < 4 ? (cpu.r[i] >>> 0) : mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0); }

    this.api.vm_get_apn_info = function () { return -1; };
    this.api.vm_global_get_max_alloc_size = function () {
      var free = mem.sharedMgr.freeMemorySize - mem.sharedMgr.protectedSize;
      if (free < 0) free = 0;
      return Math.min(8 * 1024 * 1024, free) >>> 0;
    };
    this.api.vm_global_malloc = function () {
      var p = mem.sharedMalloc(arg(0), false, 8);
      if (p && self.app && self.app.globalAllocs) self.app.globalAllocs[p] = true;
      return p;
    };
    this.api.vm_global_calloc = function () {
      var sz = arg(0);
      var p = mem.sharedMalloc(sz, false, 8);
      if (p) {
        mem.memset(p, 0, sz);
        if (self.app && self.app.globalAllocs) self.app.globalAllocs[p] = true;
      }
      return p;
    };
    this.api.vm_global_realloc = function () {
      var oldP = arg(0), sz = arg(1);
      var newP = mem.sharedMgr.realloc(oldP, sz, mem);
      if (self.app && self.app.globalAllocs) {
        if (oldP) delete self.app.globalAllocs[oldP];
        if (newP) self.app.globalAllocs[newP] = true;
      }
      return newP;
    };
    this.api.vm_global_free = function () {
      var p = arg(0);
      if (p) {
        mem.sharedFree(p);
        if (self.app && self.app.globalAllocs) delete self.app.globalAllocs[p];
      }
    };

    /* Rebuild stub table */
    this.symNames = [];
    for (var k in this.api) {
      if (this.api.hasOwnProperty(k)) this.symNames.push(k);
    }
    var stubSize = this.symNames.length * 2 + 2;
    this.stubBase = mem.sharedMalloc(stubSize, false, 4);
    for (var i = 0; i < this.symNames.length; i++) {
      mem.w8(this.stubBase + i * 2, 0x70);
      mem.w8(this.stubBase + i * 2 + 1, 0x47);
    }
    this.idleAddr = (this.stubBase + this.symNames.length * 2) | 1;
    mem.w8(this.stubBase + this.symNames.length * 2, 0xFE);
    mem.w8(this.stubBase + this.symNames.length * 2 + 1, 0xE7);
    cpu.idleAddr = this.idleAddr;
    cpu.stubStart = this.stubBase;
    cpu.stubEnd = this.stubBase + stubSize;
  };
})(window);
