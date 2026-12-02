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

  /* --- 11. Fast TypedArray Memory (Speedup for Subway Surfer) --- */
  EmuMemory.prototype._ensureFastViews = function () {
    if (!this.u16) {
      this.u16 = new Uint16Array(this.buffer);
      this.u32 = new Uint32Array(this.buffer);
    }
  };
  EmuMemory.prototype.r16 = function (addr) {
    addr = addr >>> 0;
    if ((addr & 1) === 0 && addr + 1 < this.size) return this.u16[addr >>> 1];
    if (addr + 1 >= this.size) return 0;
    return this.u8[addr] | (this.u8[addr + 1] << 8);
  };
  EmuMemory.prototype.r32 = function (addr) {
    addr = addr >>> 0;
    if ((addr & 3) === 0 && addr + 3 < this.size) return this.u32[addr >>> 2];
    if (addr + 3 >= this.size) return 0;
    return (this.u8[addr] | (this.u8[addr + 1] << 8) | (this.u8[addr + 2] << 16) | (this.u8[addr + 3] << 24)) >>> 0;
  };
  EmuMemory.prototype.w16 = function (addr, val) {
    addr = addr >>> 0;
    if ((addr & 1) === 0 && addr + 1 < this.size) { this.u16[addr >>> 1] = val; return; }
    if (addr + 1 < this.size) { this.u8[addr] = val & 0xFF; this.u8[addr + 1] = (val >>> 8) & 0xFF; }
  };
  EmuMemory.prototype.w32 = function (addr, val) {
    addr = addr >>> 0;
    if ((addr & 3) === 0 && addr + 3 < this.size) { this.u32[addr >>> 2] = val; return; }
    if (addr + 3 < this.size) {
      this.u8[addr] = val & 0xFF; this.u8[addr + 1] = (val >>> 8) & 0xFF;
      this.u8[addr + 2] = (val >>> 16) & 0xFF; this.u8[addr + 3] = (val >>> 24) & 0xFF;
    }
  };

  /* --- 12. Fast RGB565 LUT & Fast Blt / Flush / FillRect --- */
  var RGB565_LUT = (function () {
    var lut = new Uint32Array(65536);
    for (var c = 0; c < 65536; c++) {
      var r5 = (c >>> 11) & 31, g6 = (c >>> 5) & 63, b5 = c & 31;
      var r = (r5 << 3) | (r5 >>> 2);
      var g = (g6 << 2) | (g6 >>> 4);
      var b = (b5 << 3) | (b5 >>> 2);
      lut[c] = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
    }
    return lut;
  })();

  MreRuntime.prototype.updateCanvas = function () {
    if (!this.imgData32) this.imgData32 = new Uint32Array(this.imgData.data.buffer);
    var dst = this.imgData32, s = this.screen565, lut = RGB565_LUT;
    for (var i = 0, n = s.length; i < n; i++) dst[i] = lut[s[i]];
    this.ctx.putImageData(this.imgData, 0, 0);
    this.screenChanged = false;
  };

  MreRuntime.prototype._flushLayer = function (handlesPtr, count) {
    if (!this.app || !handlesPtr) return -1;
    var layers = this.app.layers, u16 = this.mem.u16;
    var ids = [];
    for (var i = 0; i < count; i++) {
      var h = this.mem.r32s(handlesPtr + i * 4);
      if (h < 0 || h >= layers.length) return -1;
      ids.push(h);
    }
    var W = MRE_CONST.SCREEN_WIDTH, H = MRE_CONST.SCREEN_HEIGHT;
    if (count === 1) {
      var L0 = layers[ids[0]];
      if (L0.x === 0 && L0.y === 0 && L0.w === W && L0.h === H && L0.transColor === -1 && (L0.buf & 1) === 0) {
        var base = L0.buf >>> 1;
        this.screen565.set(u16.subarray(base, base + W * H));
        this.screenChanged = true;
        return 0;
      }
    }
    for (var sy = 0; sy < H; sy++) {
      var row = sy * W;
      for (var sx = 0; sx < W; sx++) {
        for (var lid = count - 1; lid >= 0; lid--) {
          var L = layers[ids[lid]];
          var lx = sx - L.x, ly = sy - L.y;
          if (lx < 0 || lx >= L.w || ly < 0 || ly >= L.h) continue;
          var col = u16[(L.buf >>> 1) + ly * L.w + lx];
          if (col === L.transColor) continue;
          this.screen565[row + sx] = col;
          break;
        }
      }
    }
    this.screenChanged = true;
    return 0;
  };

  MreRuntime.prototype._fillRect = function (buf, x, y, width, height, lc, bc) {
    var cs = this._findCanvasSig(buf); if (!cs) return;
    var fp = cs + 12, w = this.mem.r16(fp + 5), h = this.mem.r16(fp + 7), pix = fp + 20;
    var b = this._clipBox(x, y, x + width, y + height, w, h);
    if (b[0] >= b[2] || b[1] >= b[3] || (pix & 1) !== 0) return;
    var u16 = this.mem.u16, base = pix >>> 1;
    var xEnd = x + width - 1, yEnd = y + height - 1;
    for (var sy = b[1]; sy < b[3]; sy++) {
      var rIdx = base + sy * w;
      if (sy === y || sy === yEnd || lc === bc) {
        var fillCol = (sy === y || sy === yEnd) ? lc : bc;
        for (var sx = b[0]; sx < b[2]; sx++) u16[rIdx + sx] = fillCol;
      } else {
        for (var sx2 = b[0]; sx2 < b[2]; sx2++) {
          u16[rIdx + sx2] = (sx2 === x || sx2 === xEnd) ? lc : bc;
        }
      }
    }
  };

  var prevBlt = MreRuntime.prototype._blt;
  MreRuntime.prototype._blt = function (dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha) {
    var csD = this._findCanvasSig(dstBuf), csS = this._findCanvasSig(srcBuf);
    if (!csD || !csS) return;
    if (this.mem.r8(csD + 11) === 0 && this.mem.r8(csS + 11) === 0 && !useAlpha) {
      var fpD = csD + 12, fpS = this._getFramePtr(csS, frameIdx);
      if (!fpS) return;
      var dw = this.mem.r16(fpD + 5), dh = this.mem.r16(fpD + 7), pD = fpD + 20;
      var sf = this.mem.r8(fpS), sl = this.mem.r16(fpS + 1), st = this.mem.r16(fpS + 3);
      var sw = this.mem.r16(fpS + 5), sh = this.mem.r16(fpS + 7), stc = sf ? this.mem.r16(fpS + 12) : -1, pS = fpS + 20;
      var xo = xd - xs + sl, yo = yd - ys + st;
      var b = this._clipBox(xd, yd, xd + width, yd + height, dw, dh);
      if (b[0] < xo) b[0] = xo; if (b[1] < yo) b[1] = yo;
      if (b[2] > xo + sw) b[2] = xo + sw; if (b[3] > yo + sh) b[3] = yo + sh;
      var span = b[2] - b[0];
      if (span <= 0 || b[3] <= b[1]) return;
      if ((pD & 1) === 0 && (pS & 1) === 0) {
        var u16 = this.mem.u16, dBase = pD >>> 1, sBase = pS >>> 1;
        for (var sy = b[1]; sy < b[3]; sy++) {
          var dIdx = dBase + sy * dw + b[0];
          var sIdx = sBase + (sy - yo) * sw + (b[0] - xo);
          if (!sf) {
            u16.set(u16.subarray(sIdx, sIdx + span), dIdx);
          } else {
            for (var i = 0; i < span; i++) {
              var sc = u16[sIdx + i];
              if (sc !== stc) u16[dIdx + i] = sc;
            }
          }
        }
        return;
      }
    }
    prevBlt.call(this, dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha);
  };

  /* --- 13. Opera Mini Global Memory Symbols & Fast Views Init --- */
  var prevBuild3 = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    this.mem._ensureFastViews();
    prevBuild3.call(this);
    var mem = this.mem, cpu = this.cpu;
    function arg(i) { return i < 4 ? (cpu.r[i] >>> 0) : mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0); }
    function args(i) { return arg(i) | 0; }

    this.api.vm_global_get_max_alloc_size = function () {
      var mgr = mem.sharedMgr;
      var start = (mgr.startAdr + mgr.protectedSize) >>> 0;
      var end = (mgr.startAdr + mgr.memSize) >>> 0;
      var maxGap = 0, cur = start;
      for (var i = 0; i < mgr.regions.length; i++) {
        var reg = mgr.regions[i];
        if (reg.adr > cur) {
          var gap = reg.adr - cur;
          if (gap > maxGap) maxGap = gap;
        }
        var regEnd = (reg.adr + reg.size) >>> 0;
        if (regEnd > cur) cur = regEnd;
      }
      if (end > cur && (end - cur) > maxGap) maxGap = end - cur;
      return maxGap;
    };
    this.api.vm_global_malloc = function () { return mem.sharedMalloc(args(0), false, 8); };
    this.api.vm_global_calloc = function () {
      var sz = args(0), p = mem.sharedMalloc(sz, false, 8);
      if (p) mem.memset(p, 0, sz);
      return p;
    };
    this.api.vm_global_realloc = function () { return mem.sharedMgr.realloc(arg(0), args(1), mem); };
    this.api.vm_global_free = function () { mem.sharedFree(arg(0)); };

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