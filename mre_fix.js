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
})(window);