/* Pure ES5 Extensions for ArmCpu & MreRuntime */
(function (global) {
  /* --- 1. ARMv5TE DSP Extensions (QADD/QSUB/SMLAxy/SMULxy) --- */
  var origStepArm = ArmCpu.prototype.stepArm;
  ArmCpu.prototype.stepArm = function (pc) {
    var op = this.mem.r32(pc);
    var cond = (op >>> 28) & 0xF;
    if (cond !== 0xF && this.condPass(cond)) {
      /* QADD / QSUB / QDADD / QDSUB: xxxx 0001 0xx0 rn rd 0000 0101 rm */
      if ((op & 0x0F900FF0) === 0x01000050) {
        var qOp = (op >>> 21) & 3;
        var rn = (op >>> 16) & 0xF, rd = (op >>> 12) & 0xF, rm = op & 0xF;
        var a = this.r[rm] | 0, b = this.r[rn] | 0;
        if (qOp === 2 || qOp === 3) {
          var db = b * 2;
          if (db > 2147483647) db = 2147483647;
          if (db < -2147483648) db = -2147483648;
          b = db;
        }
        var sum = (qOp === 0 || qOp === 2) ? (a + b) : (a - b);
        if (sum > 2147483647) sum = 2147483647;
        else if (sum < -2147483648) sum = -2147483648;
        this.r[rd] = sum >>> 0;
        this.r[15] = (pc + 4) >>> 0;
        return;
      }
      /* SMLAxy / SMULxy / SMLAWy / SMULWy: xxxx 0001 0xx0 rd rn rs 1yx0 rm */
      if ((op & 0x0F900090) === 0x01000080 && (op & 0x00600000) !== 0x00200000) {
        var sub = (op >>> 21) & 3;
        var rdM = (op >>> 16) & 0xF, rnM = (op >>> 12) & 0xF;
        var rsM = (op >>> 8) & 0xF, rmM = op & 0xF;
        var xHi = (op >>> 5) & 1, yHi = (op >>> 6) & 1;
        var vx = this.r[rmM], vy = this.r[rsM];
        var sx = ((xHi ? (vx >>> 16) : vx) << 16) >> 16;
        var sy = ((yHi ? (vy >>> 16) : vy) << 16) >> 16;
        if (sub === 0) {
          this.r[rdM] = (sx * sy + (this.r[rnM] | 0)) >>> 0;
          this.r[15] = (pc + 4) >>> 0;
          return;
        } else if (sub === 3) {
          this.r[rdM] = (sx * sy) >>> 0;
          this.r[15] = (pc + 4) >>> 0;
          return;
        }
      }
    }
    origStepArm.call(this, pc);
  };

  /* --- 2. Crisp ES5 5x7->8x16 Text Renderer --- */
  MreRuntime.prototype._charWidth = function (c) {
    if (c < 0x20 || c === 0x7F) return 0;
    if (this.unifontBin) {
      var off = readU32(this.unifontBin, c * 4);
      return off ? ((this.unifontBin[off] & 0xF) + 1) : 0;
    }
    return 7;
  };

  var origTextOut = MreRuntime.prototype._textOut;
  MreRuntime.prototype._textOut = function (buf, x, y, str, maxLen, col) {
    if (this.unifontBin) {
      origTextOut.call(this, buf, x, y, str, maxLen, col);
      return;
    }
    var cs = this._findCanvasSig(buf); if (!cs) return;
    var fp = cs + 12, dw = this.mem.r16(fp + 5), dh = this.mem.r16(fp + 7), pix = fp + 20;
    var b = this._clipBox(0, 0, dw, dh, dw, dh);
    var xOff = x;
    var len = maxLen < 0 ? str.length : Math.min(str.length, maxLen);

    for (var i = 0; i < len; i++) {
      var ch = str.charCodeAt(i);
      if (ch < 0x20 || ch === 0x7F) continue;
      if (ch < 0x20 || ch > 0x7E) ch = 0x3F;
      var gi = (ch - 0x20) * 5;
      for (var gx = 0; gx < 5; gx++) {
        var colBits = ES5_FONT_5X7[gi + gx];
        var px = xOff + gx;
        if (px < b[0] || px >= b[2]) continue;
        for (var gy = 0; gy < 7; gy++) {
          if ((colBits >>> gy) & 1) {
            var py0 = y + 2 + gy * 2;
            if (py0 >= b[1] && py0 < b[3]) this.mem.w16(pix + (py0 * dw + px) * 2, col);
            if (py0 + 1 >= b[1] && py0 + 1 < b[3]) this.mem.w16(pix + ((py0 + 1) * dw + px) * 2, col);
          }
        }
      }
      xOff += 7;
    }
  };

  /* --- 3. LocalStorage VFS Persistence --- */
  var VFS_PREFIX = "mremu_es5_vfs_";
  MreRuntime.prototype._loadPersistedVfs = function () {
    try {
      for (var i = 0; i < global.localStorage.length; i++) {
        var lk = global.localStorage.key(i);
        if (lk && lk.indexOf(VFS_PREFIX) === 0) {
          var vpath = lk.substring(VFS_PREFIX.length);
          var b64 = global.localStorage.getItem(lk);
          var bin = global.atob(b64);
          var arr = new Uint8Array(bin.length);
          for (var j = 0; j < bin.length; j++) arr[j] = bin.charCodeAt(j);
          this.vfs[vpath] = arr;
        }
      }
    } catch (e) {}
  };

  MreRuntime.prototype._persistFile = function (vpath) {
    try {
      var data = this.vfs[vpath];
      if (!data) { global.localStorage.removeItem(VFS_PREFIX + vpath); return; }
      var s = [];
      for (var i = 0; i < data.length; i++) s.push(String.fromCharCode(data[i]));
      global.localStorage.setItem(VFS_PREFIX + vpath, global.btoa(s.join("")));
    } catch (e) {}
  };

  var origFileClose = MreRuntime.prototype._fileClose;
  MreRuntime.prototype._fileClose = function (fd) {
    var f = this.app && this.app.files[fd];
    var key = f ? f.key : null;
    origFileClose.call(this, fd);
    if (key) this._persistFile(key);
  };

  /* --- 4. Pure ES5 WebAudio (MIDI + Bitstream PCM) --- */
  MreRuntime.prototype._ensureAudio = function () {
    if (this.audioCtx) return this.audioCtx;
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return null;
    this.audioCtx = new AC();
    this.midiGain = this.audioCtx.createGain();
    this.midiGain.gain.value = 0.25;
    this.midiGain.connect(this.audioCtx.destination);
    return this.audioCtx;
  };

  MreRuntime.prototype._parseAndPlayMidi = function (addr, len, repeat) {
    var ctx = this._ensureAudio();
    if (!ctx || !addr || len < 14) return -1;
    this._stopMidi();
    var b = this.mem.u8.subarray(addr, addr + len);
    if (b[0] !== 0x4D || b[1] !== 0x54 || b[2] !== 0x68 || b[3] !== 0x64) return -1;
    var division = (b[12] << 8) | b[13];
    if (division <= 0) division = 480;

    var pos = 14;
    var events = [];
    while (pos + 8 <= b.length) {
      if (b[pos] !== 0x4D || b[pos + 1] !== 0x54 || b[pos + 2] !== 0x72 || b[pos + 3] !== 0x6B) break;
      var trkLen = (b[pos + 4] << 24) | (b[pos + 5] << 16) | (b[pos + 6] << 8) | b[pos + 7];
      pos += 8;
      var trkEnd = Math.min(b.length, pos + (trkLen >>> 0));
      var tick = 0, runStatus = 0;
      while (pos < trkEnd) {
        var delta = 0, byteVal;
        do { byteVal = b[pos++]; delta = (delta << 7) | (byteVal & 0x7F); } while ((byteVal & 0x80) && pos < trkEnd);
        tick += delta;
        if (pos >= trkEnd) break;
        var st = b[pos];
        if (st < 0x80) { st = runStatus; } else { pos++; if (st < 0xF0) runStatus = st; }
        var type = st & 0xF0;
        if (type === 0x90 || type === 0x80) {
          var note = b[pos++], vel = b[pos++];
          events.push({ tick: tick, on: (type === 0x90 && vel > 0), note: note, vel: vel });
        } else if (type === 0xA0 || type === 0xB0 || type === 0xE0) {
          pos += 2;
        } else if (type === 0xC0 || type === 0xD0) {
          pos += 1;
        } else if (st === 0xFF) {
          var meta = b[pos++], mlen = 0;
          do { byteVal = b[pos++]; mlen = (mlen << 7) | (byteVal & 0x7F); } while ((byteVal & 0x80) && pos < trkEnd);
          if (meta === 0x51 && mlen === 3) {
            var uspb = (b[pos] << 16) | (b[pos + 1] << 8) | b[pos + 2];
            events.push({ tick: tick, tempo: uspb });
          }
          pos += mlen;
        } else if (st === 0xF0 || st === 0xF7) {
          var slen = 0;
          do { byteVal = b[pos++]; slen = (slen << 7) | (byteVal & 0x7F); } while ((byteVal & 0x80) && pos < trkEnd);
          pos += slen;
        }
      }
      pos = trkEnd;
    }

    events.sort(function (a, b2) { return a.tick - b2.tick; });
    var usPerTick = 500000 / division;
    var curTimeMs = 0, lastTick = 0;
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      curTimeMs += ((ev.tick - lastTick) * usPerTick) / 1000;
      lastTick = ev.tick;
      ev.ms = curTimeMs;
      if (ev.tempo) usPerTick = ev.tempo / division;
    }

    var activeOsc = {};
    var self = this;
    var startMs = Date.now();
    var idx = 0;
    this.midiState = {
      startMs: startMs,
      activeOsc: activeOsc,
      timer: global.setInterval(function () {
        if (ctx.state === "suspended") ctx.resume();
        var elapsed = Date.now() - startMs;
        while (idx < events.length && events[idx].ms <= elapsed) {
          var e = events[idx++];
          if (e.note !== undefined) {
            if (e.on) {
              if (activeOsc[e.note]) { try { activeOsc[e.note].stop(); } catch (err) {} }
              var osc = ctx.createOscillator();
              osc.type = "triangle";
              osc.frequency.value = 440 * Math.pow(2, (e.note - 69) / 12);
              osc.connect(self.midiGain);
              osc.start(0);
              activeOsc[e.note] = osc;
            } else if (activeOsc[e.note]) {
              try { activeOsc[e.note].stop(); } catch (err2) {}
              delete activeOsc[e.note];
            }
          }
        }
        if (idx >= events.length) {
          if (repeat === 0 || repeat > 1) {
            if (repeat > 1) repeat--;
            idx = 0; startMs = Date.now();
          } else {
            self._stopMidi();
          }
        }
      }, 15)
    };
    return 1;
  };

  MreRuntime.prototype._stopMidi = function () {
    if (!this.midiState) return;
    global.clearInterval(this.midiState.timer);
    for (var n in this.midiState.activeOsc) {
      if (this.midiState.activeOsc.hasOwnProperty(n)) {
        try { this.midiState.activeOsc[n].stop(); } catch (e) {}
      }
    }
    this.midiState = null;
  };

  /* --- 5. Wrap _buildBridge to attach all extended MRE APIs --- */
  var origBuildBridge = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    this._loadPersistedVfs();
    origBuildBridge.call(this);

    var self = this;
    var mem = this.mem;
    var cpu = this.cpu;
    function arg(i) { return i < 4 ? (cpu.r[i] >>> 0) : mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0); }
    function args(i) { return arg(i) | 0; }

    var ext = {
      /* vm_sscanf */
      vm_sscanf: function () {
        var str = mem.readCStr(arg(0)), fmt = mem.readCStr(arg(1));
        var si = 0, fi = 0, ai = 2, matched = 0;
        function skipWs() {
          while (si < str.length && (str.charAt(si) === " " || str.charAt(si) === "\t" || str.charAt(si) === "\n" || str.charAt(si) === "\r")) si++;
        }
        while (fi < fmt.length) {
          var fc = fmt.charAt(fi);
          if (fc === " " || fc === "\t" || fc === "\n") { skipWs(); fi++; continue; }
          if (fc !== "%") {
            if (str.charAt(si) !== fc) return matched;
            si++; fi++; continue;
          }
          fi++;
          if (fmt.charAt(fi) === "%") { if (str.charAt(si) !== "%") return matched; si++; fi++; continue; }
          var suppress = false, width = 0;
          if (fmt.charAt(fi) === "*") { suppress = true; fi++; }
          while (fi < fmt.length && fmt.charAt(fi) >= "0" && fmt.charAt(fi) <= "9") {
            width = width * 10 + (fmt.charAt(fi).charCodeAt(0) - 48); fi++;
          }
          if (fmt.charAt(fi) === "l" || fmt.charAt(fi) === "h") { fi++; if (fmt.charAt(fi) === "l") fi++; }
          var sp = fmt.charAt(fi++);
          if (sp !== "c" && sp !== "n") skipWs();
          if (si >= str.length && sp !== "n") return matched || -1;

          var tok = "", lim = width || 999999;
          if (sp === "d" || sp === "i" || sp === "u" || sp === "x" || sp === "X" || sp === "o") {
            var base = (sp === "x" || sp === "X") ? 16 : (sp === "o" ? 8 : (sp === "i" ? 0 : 10));
            var re = (base === 16) ? /^[+-]?0?[xX]?[0-9a-fA-F]+/ : (base === 8 ? /^[+-]?[0-7]+/ : (base === 0 ? /^[+-]?(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/ : /^[+-]?[0-9]+/));
            var m = str.substring(si, si + lim).match(re);
            if (!m) return matched;
            si += m[0].length;
            var num = base === 0 ? parseInt(m[0]) : parseInt(m[0], base);
            if (!suppress) { mem.w32(arg(ai++), num | 0); matched++; }
          } else if (sp === "s") {
            while (si < str.length && tok.length < lim && str.charAt(si) !== " " && str.charAt(si) !== "\t" && str.charAt(si) !== "\n") {
              tok += str.charAt(si++);
            }
            if (!tok.length) return matched;
            if (!suppress) { mem.writeCStr(arg(ai++), tok); matched++; }
          } else if (sp === "c") {
            var cCnt = width || 1;
            if (si + cCnt > str.length) return matched;
            if (!suppress) {
              var dst = arg(ai++);
              for (var k = 0; k < cCnt; k++) mem.w8(dst + k, str.charCodeAt(si + k));
              matched++;
            }
            si += cCnt;
          } else if (sp === "n") {
            if (!suppress) mem.w32(arg(ai++), si);
          }
        }
        return matched;
      },

      /* Additional System / SIM / Resources */
      vm_get_sys_scene: function () { return 0; },
      vm_get_sys_time_zone: function () { return -(new Date().getTimezoneOffset() / 60); },
      vm_get_sys_property: function () {
        var key = args(0), valPtr = arg(1), len = arg(2);
        var s = key === 1 ? "MREmuES5" : (key === 2 ? String(Math.floor(mem.size / 1024)) : "");
        if (valPtr) return mem.writeCStr(valPtr, s, len);
        return 0;
      },
      vm_is_support_keyborad: function () { return 1; },
      vm_is_support_pen_touch: function () { return 1; },
      vm_srv_sensor_is_available: function () { return 0; },
      vm_is_support_wifi: function () { return 1; },
      vm_wifi_is_connected: function () { return 0; },
      vm_get_operator: function () { return 0; },
      vm_get_sim_card_status: function () { return args(0) === 1 ? 1 : 0; },
      vm_query_operator_code: function () {
        var buf = arg(0), sz = arg(1);
        if (!buf || sz <= 5) return -1;
        mem.writeCStr(buf, "00000", sz);
        return 0;
      },
      vm_resource_get_data: function () {
        var dataPtr = arg(0), off = arg(1), sz = arg(2);
        if (!self.app || !dataPtr) return -1;
        if (self.app.resources.localOffsets) off += self.app.resources.vmResOffset;
        if (off + sz > self.app.resources.fileBytes.length) return -1;
        mem.writeBytes(dataPtr, self.app.resources.fileBytes, off, sz);
        return 0;
      },
      vm_get_resource_offset: function () {
        if (!self.app) return 0;
        var el = self.app.resources.resMap[mem.readCStr(arg(0)).toLowerCase()];
        return el ? el.offset : 0;
      },
      vm_res_delete: function () {
        if (!self.app) return -1;
        var id = arg(0);
        if (!self.app.resources.allocatedResMap[id]) return MRE_CONST.VM_RES_ITEM_NOT_FOUND;
        delete self.app.resources.allocatedResMap[id];
        return MRE_CONST.VM_RES_SUCCESS;
      },

      /* Dynamic Arrays & Strings */
      vm_safe_wstrcpy: function () {
        var d = arg(0), sz = args(1), s = arg(2);
        if (!d || !s || sz <= 0) return -1;
        return mem.writeWStr(d, mem.readWStr(s), sz);
      },
      vm_create_dyn_array: function () {
        var initSz = args(0), incSz = args(1), blkSz = args(2);
        if (!self.app || initSz < 0 || incSz <= 0 || blkSz < 0) return 0;
        var arr = self.app.appMemory.malloc(20, false, 4);
        var ptr = self.app.appMemory.malloc(initSz * blkSz, false, 4);
        if (!arr || !ptr) return 0;
        mem.w32(arr, ptr); mem.w32(arr + 4, blkSz); mem.w32(arr + 8, initSz);
        mem.w32(arr + 12, incSz); mem.w32(arr + 16, 0);
        return arr;
      },
      vm_dyn_array_add: function () {
        var arr = arg(0), data = arg(1);
        if (!self.app || !arr || !data) return -1;
        var ptr = mem.r32(arr), blk = mem.r32(arr + 4), cap = mem.r32(arr + 8), inc = mem.r32(arr + 12), cnt = mem.r32(arr + 16);
        if (cnt >= cap) {
          var newCap = cap + inc;
          var np = self.app.appMemory.realloc(ptr, newCap * blk, mem);
          if (!np) return -1;
          ptr = np; mem.w32(arr, ptr); mem.w32(arr + 8, newCap);
        }
        mem.memcpy((ptr + cnt * blk) >>> 0, data, blk);
        mem.w32(arr + 16, cnt + 1);
        return 0;
      },
      vm_dyn_array_del_all: function () { if (!arg(0)) return -1; mem.w32(arg(0) + 16, 0); return 0; },
      vm_free_dyn_array: function () {
        var arr = arg(0);
        if (self.app && arr) {
          self.app.appMemory.free(mem.r32(arr));
          self.app.appMemory.free(arr);
        }
      },

      /* Additional VFS & Find */
      vm_file_commit: function () {
        var f = self.app && self.app.files[args(0)];
        if (!f) return -1;
        self._persistFile(f.key);
        return 0;
      },
      vm_file_is_eof: function () {
        var f = self.app && self.app.files[args(0)];
        if (!f || !self.vfs[f.key]) return -1;
        return f.pos >= self.vfs[f.key].length ? 1 : 0;
      },
      vm_file_rename: function () {
        var o = self._normPath(mem.readWStr(arg(0))), n = self._normPath(mem.readWStr(arg(1)));
        if (!self.vfs[o]) return -1;
        self.vfs[n] = self.vfs[o]; delete self.vfs[o];
        self._persistFile(o); self._persistFile(n);
        return 0;
      },
      vm_file_get_attributes: function () {
        var p = self._normPath(mem.readWStr(arg(0)));
        if (self.vfs[p]) return 0;
        if (p.charAt(p.length - 1) === "\\") return MRE_CONST.VM_FS_ATTR_DIR;
        return -1;
      },
      vm_find_first: function () { return self._findFirst(mem.readWStr(arg(0)), arg(1), false); },
      vm_find_next: function () { return self._findNext(args(0), arg(1), false); },
      vm_find_close: function () { if (self.app) delete self.app.findHandles[args(0)]; },
      vm_find_first_ext: function () { return self._findFirst(mem.readWStr(arg(0)), arg(1), true); },
      vm_find_next_ext: function () { return self._findNext(args(0), arg(1), true); },
      vm_find_close_ext: function () { if (self.app) delete self.app.findHandles[args(0)]; },

      /* Text Input via Browser Prompt */
      vm_input_text: function () { return self._promptInput("", 250, arg(0)); },
      vm_input_text2: function () { return self._promptInput(mem.readWStr(arg(0)), 250, arg(2)); },
      vm_input_text3: function () { return self._promptInput(mem.readWStr(arg(0)), args(1), arg(3)); },
      vm_input_close_screen: function () {},

      /* Extended Graphics & GraphicOld */
      vm_graphic_line_ex: function () {
        var h = args(0); if (!self.app || !self.app.layers[h]) return;
        self._line(self.app.layers[h].buf, args(1), args(2), args(3), args(4), self.app.globalColor565);
      },
      vm_graphic_rect_ex: function () {
        var h = args(0); if (!self.app || !self.app.layers[h]) return;
        self._rect(self.app.layers[h].buf, args(1), args(2), args(3), args(4), self.app.globalColor565);
      },
      vm_graphic_set_pixel_ex: function () {
        var h = args(0); if (!self.app || !self.app.layers[h]) return;
        self._setPixel(self.app.layers[h].buf, args(1), args(2), self.app.globalColor565);
      },
      vm_graphic_get_blt_layer_count: function () { return self.app ? self.app.layers.length : 0; },
      vm_graphic_is_r2l_state: function () { return 0; },
      vm_graphic_roundrect: function () { self._rect(arg(0), args(1), args(2), args(3), args(4), arg(6) & 0xFFFF); },
      vm_graphic_fill_roundrect: function () {
        var c = arg(6) & 0xFFFF;
        self._fillRect(arg(0), args(1), args(2), args(3), args(4), c, c);
      },
      vm_graphic_ellipse: function () { self._ellipse(arg(0), args(1), args(2), args(3), args(4), arg(5) & 0xFFFF, false); },
      vm_graphic_fill_ellipse: function () { self._ellipse(arg(0), args(1), args(2), args(3), args(4), arg(5) & 0xFFFF, true); },
      vm_graphic_rotate: function () { self._rotate(arg(0), args(1), args(2), arg(3), args(4), args(5)); },
      vm_graphic_mirror: function () { self._mirror(arg(0), args(1), args(2), arg(3), args(4), args(5)); },
      vm_graphic_get_img_property_ex: function () {
        var c = self._loadImage(arg(0), args(1));
        if (!c) return -1;
        var p = arg(2);
        mem.w32(p, mem.r16(c + 12 + 5));
        mem.w32(p + 4, mem.r16(c + 12 + 7));
        if (self.app) self.app.appMemory.free(c);
        return 0;
      },
      vm_graphic_textout_by_baseline: function () {
        self._textOut(arg(0), args(1), args(2), mem.readWStr(arg(3), args(4)), args(4), arg(5) & 0xFFFF);
      },
      vm_graphic_get_string_baseline: function () { return 14; },
      vm_graphic_measure_character: function () {
        var c = arg(0) & 0xFFFF, wP = arg(1), hP = arg(2);
        if (!wP || !hP) return -1;
        mem.w32(wP, self._charWidth(c)); mem.w32(hP, 16);
        return 0;
      },
      vm_graphic_is_use_vector_font: function () { return 0; },
      vm_font_set_font_size: function () { return 0; },
      vm_font_set_font_style: function () { return 0; },
      vm_graphic_set_font: function () {},

      /* GraphicOld (MRE 1.x / VRE) */
      vm_graphic_lock: function () {
        if (!self.app) return;
        if (self.app.oldLayer === undefined) { self.app.oldLayer = -1; self.app.oldLayerInited = false; }
        if (self.app.oldLayer === -1 && !self.app.oldLayerInited) {
          self.app.oldLayer = self._createLayer(0, 0, MRE_CONST.SCREEN_WIDTH, MRE_CONST.SCREEN_HEIGHT, -1);
          self.app.clip = { left: 0, top: 0, right: MRE_CONST.SCREEN_WIDTH, bottom: MRE_CONST.SCREEN_HEIGHT, flag: 1 };
        }
      },
      vm_graphic_unlock: function () {
        if (!self.app || self.app.oldLayer === undefined || self.app.oldLayer === -1) return;
        var tmp = self.scratchTmpInt;
        mem.w32(tmp, self.app.oldLayer);
        self._flushLayer(tmp, 1);
        if (!self.app.oldLayerInited) {
          self._deleteLayer(self.app.oldLayer);
          self.app.oldLayer = -1;
        }
      },
      vm_graphic_get_buffer: function () {
        if (!self.app || self.app.oldLayer === undefined || self.app.oldLayer === -1) return 0;
        return self.app.layers[self.app.oldLayer].buf;
      },
      vm_graphic_flush_buffer: function () {
        if (!self.app || self.app.oldLayer === undefined || self.app.oldLayer === -1) return;
        var tmp = self.scratchTmpInt;
        mem.w32(tmp, self.app.oldLayer);
        self._flushLayer(tmp, 1);
      },
      vm_initialize_screen_buffer: function () {
        if (!self.app) return;
        if (self.app.oldLayer === undefined) { self.app.oldLayer = -1; self.app.oldLayerInited = false; }
        if (self.app.oldLayer === -1 && !self.app.oldLayerInited) {
          self.app.oldLayer = self._createLayer(0, 0, MRE_CONST.SCREEN_WIDTH, MRE_CONST.SCREEN_HEIGHT, -1);
          if (self.app.oldLayer !== -1) self.app.oldLayerInited = true;
        }
      },
      vm_finalize_screen_buffer: function () {
        if (self.app && self.app.oldLayerInited && self.app.oldLayer !== -1) {
          self._deleteLayer(self.app.oldLayer);
          self.app.oldLayer = -1; self.app.oldLayerInited = false;
        }
      },
      vm_graphic_drawtext: function () {
        if (!self.app) return;
        var buf = (self.app.oldLayer !== undefined && self.app.oldLayer !== -1)
          ? self.app.layers[self.app.oldLayer].buf
          : (self.app.layers.length ? self.app.layers[0].buf : 0);
        if (buf) self._textOut(buf, args(0), args(1), mem.readWStr(arg(2), args(3)), args(3), arg(4) & 0xFFFF);
      },
      vm_dd_load_image: function () { return self._loadImage(arg(0), args(1)); },
      vm_dd_get_img_property: function () { return self._getImgProp(arg(0), arg(1)); },
      vm_dd_get_frame_number: function () { return arg(0) ? mem.r8(arg(0) + 9) : 0; },
      vm_dd_clean: function () { var c = arg(1) & 0xFFFF; self._fillRect(arg(0), 0, 0, 1000, 1000, c, c); },

      /* MIDI Audio */
      vm_midi_play: function () { return self.api.vm_midi_play_ex(); },
      vm_midi_play_ex: function () {
        if (!self.app || !self.app.resources.resProvider) return -1;
        cpu.pushCpu();
        var buf = cpu.runCpu(self.app.resources.resProvider, [args(0), self.scratchTmpInt]);
        cpu.popCpu();
        var sz = mem.r32s(self.scratchTmpInt);
        if (!buf || sz <= 0) return -1;
        return self._parseAndPlayMidi(buf, sz, args(2));
      },
      vm_midi_play_by_bytes: function () { return self._parseAndPlayMidi(arg(0), args(1), args(2)); },
      vm_midi_play_by_bytes_ex: function () { return self._parseAndPlayMidi(arg(0), args(1), args(3)); },
      vm_midi_get_time: function () {
        if (!self.midiState) return -1;
        var ms = Math.max(1, Date.now() - self.midiState.startMs);
        mem.w32(arg(1), ms >>> 0);
        return 0;
      },
      vm_midi_stop: function () { self._stopMidi(); },
      vm_midi_stop_all: function () { self._stopMidi(); }
    };

    /* Merge extensions & rebuild stub table cleanly */
    for (var name in ext) {
      if (ext.hasOwnProperty(name)) this.api[name] = ext[name];
    }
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

  /* --- Helper implementations --- */
  MreRuntime.prototype._promptInput = function (defStr, maxSz, cb) {
    var self = this;
    global.setTimeout(function () {
      var res = global.prompt("MRE Text Input:", defStr || "");
      var state = (res === null) ? 2 /* CANCEL */ : 1 /* OK */;
      var text = (res === null) ? "" : res.substring(0, maxSz);
      if (self.app && cb) {
        var strPtr = self.mem.sharedMalloc((text.length + 1) * 2, false, 4);
        self.mem.writeWStr(strPtr, text, text.length + 1);
        self.cpu.pushCpu();
        self.cpu.runCpu(cb, [state, strPtr]);
        self.cpu.popCpu();
        self.mem.sharedFree(strPtr);
      }
    }, 10);
    return 0;
  };

  MreRuntime.prototype._findFirst = function (pattern, infoPtr, isExt) {
    if (!this.app || !infoPtr || !pattern) return -1;
    var pat = this._normPath(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    var rx = new RegExp("^" + pat + "$", "i");
    var matches = [];
    for (var k in this.vfs) {
      if (this.vfs.hasOwnProperty(k) && rx.test(k)) matches.push(k);
    }
    if (matches.length === 0) return -1;
    var h = this.app.nextFind++;
    this.app.findHandles[h] = { matches: matches, idx: 0 };
    this._packFindInfo(matches[0], infoPtr, isExt);
    this.app.findHandles[h].idx = 1;
    return h;
  };

  MreRuntime.prototype._findNext = function (h, infoPtr, isExt) {
    var fh = this.app && this.app.findHandles[h];
    if (!fh || fh.idx >= fh.matches.length) return -1;
    this._packFindInfo(fh.matches[fh.idx++], infoPtr, isExt);
    return 0;
  };

  MreRuntime.prototype._packFindInfo = function (fullPath, infoPtr, isExt) {
    var slash = fullPath.lastIndexOf("\\");
    var fname = slash >= 0 ? fullPath.substring(slash + 1) : fullPath;
    var sz = this.vfs[fullPath] ? this.vfs[fullPath].length : 0;
    if (!isExt) {
      this.mem.writeWStr(infoPtr, fname, 260);
      this.mem.w32(infoPtr + 520, sz);
    } else {
      this.mem.writeWStr(infoPtr, fname, 260);
      this.mem.w32(infoPtr + 540, sz);
    }
  };

  MreRuntime.prototype._ellipse = function (buf, x, y, width, height, col, filled) {
    var cs = this._findCanvasSig(buf); if (!cs) return;
    var fp = cs + 12, dw = this.mem.r16(fp + 5), dh = this.mem.r16(fp + 7), pix = fp + 20;
    var b = this._clipBox(x, y, x + width, y + height, dw, dh);
    var rx = width / 2, ry = height / 2, cx = x + rx, cy = y + ry;
    if (rx <= 0 || ry <= 0) return;
    for (var sy = b[1]; sy < b[3]; sy++) {
      for (var sx = b[0]; sx < b[2]; sx++) {
        var nx = (sx + 0.5 - cx) / rx, ny = (sy + 0.5 - cy) / ry;
        var d = nx * nx + ny * ny;
        if (filled ? (d <= 1.0) : (d <= 1.05 && d >= 0.75)) {
          this.mem.w16(pix + (sy * dw + sx) * 2, col);
        }
      }
    }
  };

  MreRuntime.prototype._rotate = function (dstBuf, xd, yd, srcBuf, frameIdx, deg) {
    var csD = this._findCanvasSig(dstBuf), csS = this._findCanvasSig(srcBuf);
    if (!csD || !csS) return;
    var fpD = csD + 12, fpS = this._getFramePtr(csS, frameIdx);
    if (!fpS) return;
    var dw = this.mem.r16(fpD + 5), dh = this.mem.r16(fpD + 7), pD = fpD + 20;
    var sf = this.mem.r8(fpS), sw = this.mem.r16(fpS + 5), sh = this.mem.r16(fpS + 7);
    var stc = sf ? this.mem.r16(fpS + 12) : -1, pS = fpS + 20;
    var rw = (deg === 90 || deg === 270) ? sh : sw;
    var rh = (deg === 90 || deg === 270) ? sw : sh;
    var b = this._clipBox(xd, yd, xd + rw, yd + rh, dw, dh);
    for (var sy = b[1]; sy < b[3]; sy++) {
      for (var sx = b[0]; sx < b[2]; sx++) {
        var dx = sx - xd, dy = sy - yd, ox = dx, oy = dy;
        if (deg === 90) { ox = dy; oy = sh - dx - 1; }
        else if (deg === 180) { ox = sw - dx - 1; oy = sh - dy - 1; }
        else if (deg === 270) { ox = sw - dy - 1; oy = dx; }
        var c = this.mem.r16(pS + (oy * sw + ox) * 2);
        if (sf && c === stc) continue;
        this.mem.w16(pD + (sy * dw + sx) * 2, c);
      }
    }
  };

  MreRuntime.prototype._mirror = function (dstBuf, xd, yd, srcBuf, frameIdx, dir) {
    var csD = this._findCanvasSig(dstBuf), csS = this._findCanvasSig(srcBuf);
    if (!csD || !csS) return;
    var fpD = csD + 12, fpS = this._getFramePtr(csS, frameIdx);
    if (!fpS) return;
    var dw = this.mem.r16(fpD + 5), dh = this.mem.r16(fpD + 7), pD = fpD + 20;
    var sf = this.mem.r8(fpS), sw = this.mem.r16(fpS + 5), sh = this.mem.r16(fpS + 7);
    var stc = sf ? this.mem.r16(fpS + 12) : -1, pS = fpS + 20;
    var b = this._clipBox(xd, yd, xd + sw, yd + sh, dw, dh);
    for (var sy = b[1]; sy < b[3]; sy++) {
      for (var sx = b[0]; sx < b[2]; sx++) {
        var ox = (dir === MRE_CONST.VM_MIRROR_X) ? (sw - (sx - xd) - 1) : (sx - xd);
        var oy = (dir === MRE_CONST.VM_MIRROR_Y) ? (sh - (sy - yd) - 1) : (sy - yd);
        var c = this.mem.r16(pS + (oy * sw + ox) * 2);
        if (sf && c === stc) continue;
        this.mem.w16(pD + (sy * dw + sx) * 2, c);
      }
    }
  };
})(window);