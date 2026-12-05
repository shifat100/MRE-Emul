/* Pure ES5 MREngine Runtime: Bridge, Printf/Scanf, Graphic/GIF/Text, VFS, Timers */
function MreRuntime(canvasEl, logFn) {
  this.mem = new EmuMemory(32 * 1024 * 1024);
  this.cpu = new ArmCpu(this.mem);
  this.cpu.init(128 * 1024);

  this.canvas = canvasEl;
  this.ctx = canvasEl.getContext("2d");
  this.imgData = this.ctx.createImageData(MRE_CONST.SCREEN_WIDTH, MRE_CONST.SCREEN_HEIGHT);
  this.screen565 = new Uint16Array(MRE_CONST.SCREEN_WIDTH * MRE_CONST.SCREEN_HEIGHT);
  this.screenChanged = true;

  this.baseBuf1 = this.mem.sharedMalloc(MRE_CONST.VM_CANVAS_DATA_OFFSET + MRE_CONST.SCREEN_WIDTH * MRE_CONST.SCREEN_HEIGHT * 2, false, 8);
  this.baseBuf2 = this.mem.sharedMalloc(MRE_CONST.VM_CANVAS_DATA_OFFSET + MRE_CONST.SCREEN_WIDTH * MRE_CONST.SCREEN_HEIGHT * 2, false, 8);
  this._initCanvasHeader(this.baseBuf1, MRE_CONST.SCREEN_WIDTH, MRE_CONST.SCREEN_HEIGHT);
  this._initCanvasHeader(this.baseBuf2, MRE_CONST.SCREEN_WIDTH, MRE_CONST.SCREEN_HEIGHT);

  this.vfs = {}; /* virtual files: lowercased path -> Uint8Array */
  this.unifontBin = null;
  this.startTick = Date.now();
  this.log = logFn || function () {};
  this.app = null;

  this.scratchMallocStat = this.mem.sharedMalloc(32, false, 4);
  this.scratchFrameProp = this.mem.sharedMalloc(32, false, 4);
  this.scratchImei = this.mem.sharedMalloc(20, false, 4);
  this.mem.writeCStr(this.scratchImei, "1234567890123456");
  this.scratchImsi = this.mem.sharedMalloc(20, false, 4);
  this.mem.writeCStr(this.scratchImsi, "123456789012345");
  this.scratchTmpInt = this.mem.sharedMalloc(4, false, 4);
  this.scratchUcs2 = this.mem.sharedMalloc(512, false, 4);

  this._buildBridge();
}

MreRuntime.prototype._initCanvasHeader = function (addr, w, h) {
  this.mem.writeCStr(addr, "MTKCANVAS");
  this.mem.w8(addr + 9, 1);
  this.mem.w8(addr + 10, 0xFF);
  this.mem.w8(addr + 11, 0);
  var fp = addr + 12;
  this.mem.memset(fp, 0, 20);
  this.mem.w16(fp + 5, w);
  this.mem.w16(fp + 7, h);
  this.mem.w32(fp + 12, 0xFFFFFFFF);
  this.mem.w32(fp + 16, w * h * 2);
};

MreRuntime.prototype._buildBridge = function () {
  var self = this;
  var mem = this.mem;
  var cpu = this.cpu;

  function arg(i) {
    if (i < 4) return cpu.r[i] >>> 0;
    return mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0);
  }
  function args(i) {
    return arg(i) | 0;
  }

  /* Minimal ES5 vsprintf for vm_sprintf / vm_vsprintf */
  function formatPrintf(fmt, readArgFn) {
    var out = [];
    var idx = 0;
    for (var i = 0; i < fmt.length; i++) {
      var ch = fmt.charAt(i);
      if (ch !== "%") { out.push(ch); continue; }
      i++;
      if (i >= fmt.length) break;
      if (fmt.charAt(i) === "%") { out.push("%"); continue; }
      var zeroPad = false, leftAlign = false, width = 0, prec = -1;
      while (i < fmt.length) {
        var f = fmt.charAt(i);
        if (f === "0") zeroPad = true;
        else if (f === "-") leftAlign = true;
        else if (f === "+" || f === " ") {}
        else break;
        i++;
      }
      if (fmt.charAt(i) === "*") { width = readArgFn() | 0; i++; }
      else {
        while (i < fmt.length && fmt.charAt(i) >= "0" && fmt.charAt(i) <= "9") {
          width = width * 10 + (fmt.charAt(i).charCodeAt(0) - 48);
          i++;
        }
      }
      if (fmt.charAt(i) === ".") {
        i++; prec = 0;
        if (fmt.charAt(i) === "*") { prec = readArgFn() | 0; i++; }
        else {
          while (i < fmt.length && fmt.charAt(i) >= "0" && fmt.charAt(i) <= "9") {
            prec = prec * 10 + (fmt.charAt(i).charCodeAt(0) - 48);
            i++;
          }
        }
      }
      if (fmt.charAt(i) === "l" || fmt.charAt(i) === "h") {
        i++;
        if (fmt.charAt(i) === "l" || fmt.charAt(i) === "h") i++;
      }
      var spec = fmt.charAt(i);
      var s = "";
      if (spec === "d" || spec === "i") s = String(readArgFn() | 0);
      else if (spec === "u") s = String(readArgFn() >>> 0);
      else if (spec === "x" || spec === "p") s = (readArgFn() >>> 0).toString(16);
      else if (spec === "X") s = (readArgFn() >>> 0).toString(16).toUpperCase();
      else if (spec === "o") s = (readArgFn() >>> 0).toString(8);
      else if (spec === "c") s = String.fromCharCode(readArgFn() & 0xFF);
      else if (spec === "s") {
        var sp = readArgFn() >>> 0;
        s = sp ? mem.readCStr(sp) : "(null)";
        if (prec >= 0 && s.length > prec) s = s.substring(0, prec);
      } else {
        s = String(readArgFn() | 0);
      }
      var padChar = (zeroPad && !leftAlign) ? "0" : " ";
      while (s.length < width) s = leftAlign ? (s + " ") : (padChar + s);
      out.push(s);
    }
    return out.join("");
  }

  this.api = {
    vm_get_sym_entry: function () {
      var name = mem.readCStr(arg(0));
      return self.getSymEntry(name);
    },

    /* ARModule replacement */
    vm_sprintf: function () {
      var dst = arg(0), fmt = mem.readCStr(arg(1)), ai = 2;
      var s = formatPrintf(fmt, function () { return arg(ai++); });
      return mem.writeCStr(dst, s);
    },
    vm_vsprintf: function () {
      var dst = arg(0), fmt = mem.readCStr(arg(1)), va = arg(2);
      var s = formatPrintf(fmt, function () { var v = mem.r32(va); va += 4; return v; });
      return mem.writeCStr(dst, s);
    },
    vm_sscanf: function () { return 0; },

    /* System & Memory */
    vm_malloc: function () { return self.app ? self.app.appMemory.malloc(args(0), false, 4) : 0; },
    vm_calloc: function () {
      var sz = args(0);
      var p = self.app ? self.app.appMemory.malloc(sz, false, 4) : 0;
      if (p) mem.memset(p, 0, sz);
      return p;
    },
    vm_realloc: function () { return self.app ? self.app.appMemory.realloc(arg(0), args(1), mem) : 0; },
    vm_free: function () { if (self.app) self.app.appMemory.free(arg(0)); },
    vm_get_malloc_stat: function () {
      var st = self.scratchMallocStat;
      var mm = self.app.appMemory;
      mem.w32(st, 0);
      mem.w32(st + 4, mm.memSize - mm.freeMemorySize);
      mem.w32(st + 8, 0);
      mem.w32(st + 12, mm.freeMemorySize);
      return st;
    },
    vm_get_mre_total_mem_size: function () { return mem.size; },
    vm_get_tick_count: function () { return (Date.now() - self.startTick) | 0; },
    vm_get_time: function () {
      var p = arg(0), d = new Date();
      if (p) {
        mem.w32(p, d.getFullYear());
        mem.w32(p + 4, d.getMonth() + 1);
        mem.w32(p + 8, d.getDate());
        mem.w32(p + 12, d.getHours());
        mem.w32(p + 16, d.getMinutes());
        mem.w32(p + 20, d.getSeconds());
      }
      return 0;
    },
    vm_get_curr_utc: function () {
      var p = arg(0);
      if (!p) return -1;
      mem.w32(p, Math.floor(Date.now() / 1000) >>> 0);
      return 0;
    },
    vm_reg_sysevt_callback: function () { if (self.app) self.app.sysevt = arg(0); },
    vm_reg_keyboard_callback: function () { if (self.app) self.app.keyHandler = arg(0); },
    vm_reg_pen_callback: function () { if (self.app) self.app.penHandler = arg(0); },
    vm_reg_msg_proc: function () { if (self.app) self.app.msgProc = arg(0); },
    vm_pmng_get_current_handle: function () { return 2; },
    vm_exit_app: function () { if (self.app) self.app.closing = true; return 0; },
    vm_switch_power_saving_mode: function () { return 0; },
    vm_app_log: function () { self.log("[APP] " + mem.readCStr(arg(0))); },
    vm_get_exec_filename: function () { mem.writeWStr(arg(0), self.app ? self.app.path : "e:\\mre\\app.vxp", 260); return 0; },
    vm_get_vm_tag: function () {
      var tagNum = args(1), buf = arg(2), bufSizePtr = arg(3);
      if (!self.app) return MRE_CONST.GET_TAG_ERROR;
      var raw = self.app.tags.rawTags[tagNum];
      if (!raw) return MRE_CONST.GET_TAG_NOT_FOUND;
      var avail = mem.r32s(bufSizePtr);
      if (avail < raw.length) return MRE_CONST.GET_TAG_INSUFFICIENT_BUF;
      mem.writeBytes(buf, raw, 0, raw.length);
      mem.w32(bufSizePtr, raw.length);
      return MRE_CONST.GET_TAG_TRUE;
    },

    /* SIM & Stdlib */
    vm_has_sim_card: function () { return 1; },
    vm_get_imei: function () { return self.scratchImei; },
    vm_get_imsi: function () { return self.scratchImsi; },
    vm_sim_card_count: function () { return 1; },
    vm_sim_get_active_sim_card: function () { return 1; },
    srand: function () {},
    rand: function () { return (Math.random() * 0x7FFF) | 0; },
    strtoi: function () { return parseInt(mem.readCStr(arg(0)), 10) || 0; },

    /* Timers */
    vm_create_timer: function () { return self._createTimer(arg(0), arg(1), true); },
    vm_create_timer_ex: function () { return self._createTimer(arg(0), arg(1), false); },
    vm_delete_timer: function () { return self._deleteTimer(args(0)); },
    vm_delete_timer_ex: function () { return self._deleteTimer(args(0)); },

    /* CharSet / WStr */
    vm_wstrlen: function () {
      var p = arg(0); if (!p) return -1;
      var c = 0; while (mem.r16(p + c * 2) !== 0) c++;
      return c;
    },
    vm_wstrcpy: function () {
      var d = arg(0), s = arg(1); if (!d || !s) return -1;
      var i = 0; while (true) { var ch = mem.r16(s + i * 2); mem.w16(d + i * 2, ch); if (!ch) break; i++; }
      return i;
    },
    vm_wstrcat: function () {
      var d = arg(0), s = arg(1); if (!d || !s) return -1;
      var len = 0; while (mem.r16(d + len * 2) !== 0) len++;
      var i = 0; while (true) { var ch = mem.r16(s + i * 2); mem.w16(d + (len + i) * 2, ch); if (!ch) break; i++; }
      return i;
    },
    vm_wstrncpy: function () {
      var d = arg(0), s = arg(1), l = args(2); if (!d || !s) return -1;
      var i = 0; for (; i < l; i++) { var ch = mem.r16(s + i * 2); mem.w16(d + i * 2, ch); if (!ch) break; }
      return i;
    },
    vm_wstrcmp: function () {
      var a = arg(0), b = arg(1); if (!a || !b) return -1;
      var i = 0;
      while (true) {
        var ca = mem.r16(a + i * 2), cb = mem.r16(b + i * 2);
        if (ca !== cb || ca === 0) return ca - cb;
        i++;
      }
    },
    vm_ascii_to_ucs2: function () {
      var dst = arg(0), size = args(1), src = arg(2);
      var str = mem.readCStr(src);
      mem.writeWStr(dst, str, Math.floor(size / 2));
      return 0;
    },
    vm_ucs2_to_ascii: function () {
      var dst = arg(0), size = args(1), src = arg(2);
      var str = mem.readWStr(src);
      mem.writeCStr(dst, str, size);
      return 0;
    },
    vm_ucs2_string: function () {
      var s = arg(0);
      if (s) mem.writeWStr(self.scratchUcs2, mem.readCStr(s), 256);
      return self.scratchUcs2;
    },
    vm_get_language: function () { return 44; },

    /* Resources */
    vm_reg_res_provider: function () { if (self.app) self.app.resources.resProvider = arg(0); },
    vm_load_resource: function () {
      if (!self.app) return 0;
      var name = mem.readCStr(arg(0)).toLowerCase();
      var sizePtr = arg(1);
      var entry = self.app.resources.resMap[name];
      if (!entry) return 0;
      mem.w32(sizePtr, entry.size);
      var p = self.app.appMemory.malloc(entry.size, false, 4);
      if (!p) return 0;
      mem.writeBytes(p, self.app.resources.fileBytes, entry.offset, entry.size);
      return p;
    },
    vm_res_init: function () { return self._resInit(44); },
    vm_res_init_with_language: function () { return self._resInit(arg(0)); },
    vm_res_deinit: function () {
      if (self.app && self.app.resources.res2Strings) {
        self.app.appMemory.free(self.app.resources.res2Strings);
        self.app.resources.res2Strings = 0;
        self.app.resources.res2StringsMap = {};
        return MRE_CONST.VM_RES_SUCCESS;
      }
      return MRE_CONST.VM_RES_ITEM_NOT_FOUND;
    },
    vm_res_get_string: function () {
      if (!self.app) return 0;
      return self.app.resources.res2StringsMap[arg(0)] || 0;
    },
    vm_res_get_image_and_size: function () { return self._resGetById(arg(0), arg(1)); },
    vm_res_get_image: function () { return self._resGetById(arg(0), 0); },
    vm_res_get_audio: function () { return self._resGetById(arg(0), 0); },

    /* Virtual Filesystem */
    vm_get_removeable_driver: function () { return 101; /* 'e' */ },
    vm_get_system_driver: function () { return 99; /* 'c' */ },
    vm_get_disk_free_space: function () { return 256 * 1024 * 1024; },
    vm_file_open: function () { return self._fileOpen(mem.readWStr(arg(0)), arg(1)); },
    vm_file_close: function () { self._fileClose(args(0)); },
    vm_file_read: function () { return self._fileRead(args(0), arg(1), arg(2), arg(3)); },
    vm_file_write: function () { return self._fileWrite(args(0), arg(1), arg(2), arg(3)); },
    vm_file_seek: function () { return self._fileSeek(args(0), args(1), args(2)); },
    vm_file_tell: function () { return self._fileTell(args(0)); },
    vm_file_getfilesize: function () { return self._fileGetSize(args(0), arg(1)); },
    vm_file_delete: function () {
      var k = self._normPath(mem.readWStr(arg(0)));
      if (self.vfs[k]) { delete self.vfs[k]; return 0; }
      return -1;
    },
    vm_file_mkdir: function () { return 0; },

    /* Graphics */
    vm_graphic_get_screen_width: function () { return MRE_CONST.SCREEN_WIDTH; },
    vm_graphic_get_screen_height: function () { return MRE_CONST.SCREEN_HEIGHT; },
    vm_graphic_get_bits_per_pixel: function () { return 2; },
    vm_graphic_create_layer: function () { return self._createLayer(args(0), args(1), args(2), args(3), args(4)); },
    vm_graphic_create_layer_ex: function () { return self._createLayerEx(args(0), args(1), args(2), args(3), args(4), args(5), arg(6)); },
    vm_graphic_delete_layer: function () { return self._deleteLayer(args(0)); },
    vm_graphic_active_layer: function () {
      var h = args(0);
      if (!self.app || h < 0 || h >= self.app.layers.length) return -1;
      self.app.activeLayer = h;
      return 0;
    },
    vm_graphic_get_layer_buffer: function () {
      var h = args(0);
      if (!self.app || h < 0 || h >= self.app.layers.length) return 0;
      return self.app.layers[h].buf;
    },
    vm_graphic_clear_layer_bg: function () {
      var h = args(0);
      if (!self.app || h < 0 || h >= self.app.layers.length) return -1;
      var l = self.app.layers[h];
      if (l.transColor === -1) return -1;
      self._fillRect(l.buf, 0, 0, l.w, l.h, l.transColor, l.transColor);
      return 0;
    },
    vm_graphic_translate_layer: function () {
      var h = args(0);
      if (!self.app || h < 0 || h >= self.app.layers.length) return -1;
      self.app.layers[h].x = args(1);
      self.app.layers[h].y = args(2);
      return 0;
    },
    vm_graphic_flush_layer: function () { return self._flushLayer(arg(0), args(1)); },
    vm_graphic_flatten_layer: function () { return self._flattenLayer(arg(0), args(1)); },
    vm_graphic_flush_screen: function () { self.runSysEvent(MRE_CONST.VM_MSG_PAINT, 0); },
    vm_graphic_set_clip: function () {
      if (self.app) self.app.clip = { left: args(0), top: args(1), right: args(2), bottom: args(3), flag: 1 };
    },
    vm_graphic_reset_clip: function () {
      if (self.app) self.app.clip = { left: 0, top: 0, right: MRE_CONST.SCREEN_WIDTH, bottom: MRE_CONST.SCREEN_HEIGHT, flag: 0 };
    },
    vm_graphic_setcolor: function () {
      if (self.app && arg(0)) self.app.globalColor565 = mem.r16(arg(0));
      return 0;
    },
    vm_graphic_fill_rect: function () { self._fillRect(arg(0), args(1), args(2), args(3), args(4), arg(5) & 0xFFFF, arg(6) & 0xFFFF); },
    vm_graphic_fill_rect_ex: function () {
      var h = args(0);
      if (!self.app || h < 0 || h >= self.app.layers.length) return;
      var c = self.app.globalColor565;
      self._fillRect(self.app.layers[h].buf, args(1), args(2), args(3), args(4), c, c);
    },
    vm_graphic_rect: function () { self._rect(arg(0), args(1), args(2), args(3), args(4), arg(5) & 0xFFFF); },
    vm_graphic_line: function () { self._line(arg(0), args(1), args(2), args(3), args(4), arg(5) & 0xFFFF); },
    vm_graphic_set_pixel: function () { self._setPixel(arg(0), args(1), args(2), arg(3) & 0xFFFF); },
    vm_graphic_get_pixel: function () { return self._getPixel(arg(0), args(1), args(2)); },

    /* Canvas & Image */
    vm_graphic_create_canvas: function () { return self._createCanvas(args(0), args(1)); },
    vm_graphic_release_canvas: function () { if (self.app && arg(0)) self.app.appMemory.free(arg(0)); },
    vm_graphic_get_canvas_buffer: function () { return arg(0); },
    vm_graphic_get_img_buffer: function () { return arg(0) ? ((arg(0) + MRE_CONST.VM_CANVAS_DATA_OFFSET) >>> 0) : 0; },
    vm_graphic_get_frame_number: function () {
      var c = arg(0);
      return c ? mem.r8(c + 9) : 0;
    },
    vm_graphic_canvas_set_trans_color: function () {
      var c = arg(0);
      if (!c) return -1;
      mem.w8(c + 12, 1);
      mem.w32(c + 24, arg(1));
      return 0;
    },
    vm_graphic_load_image: function () { return self._loadImage(arg(0), args(1)); },
    vm_graphic_get_img_property: function () { return self._getImgProp(arg(0), args(1)); },
    vm_graphic_blt: function () {
      self._blt(arg(0), args(1), args(2), arg(3), args(4), args(5), args(6), args(7), args(8), 255, false);
    },
    vm_graphic_blt_ex: function () {
      self._blt(arg(0), args(1), args(2), arg(3), args(4), args(5), args(6), args(7), args(8), args(9) & 0xFF, true);
    },

    /* Textout */
    vm_graphic_get_character_height: function () { return 16; },
    vm_graphic_get_character_width: function () { return self._charWidth(arg(0) & 0xFFFF); },
    vm_graphic_get_string_width: function () { return self._strWidth(mem.readWStr(arg(0))); },
    vm_graphic_get_string_height: function () { return 16; },
    vm_graphic_textout: function () {
      self._textOut(arg(0), args(1), args(2), mem.readWStr(arg(3), args(4)), args(4), arg(5) & 0xFFFF);
    },
    vm_graphic_textout_to_layer: function () {
      var h = args(0);
      if (!self.app || h < 0 || h >= self.app.layers.length) return -1;
      self._textOut(self.app.layers[h].buf, args(1), args(2), mem.readWStr(arg(3), args(4)), args(4), self.app.globalColor565);
      return 0;
    },

    /* Audio stubs (safe no-op in core) */
    vm_set_volume: function () {},
    vm_get_volume: function () { return 3; },
    vm_midi_play: function () { return 0; },
    vm_midi_play_by_bytes: function () { return 0; },
    vm_midi_stop: function () {},
    vm_midi_stop_all: function () {}
  };

  /* Build stub table in shared RAM (2 bytes per entry: BX LR = 0x70, 0x47; last: B . = 0xFE, 0xE7) */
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
      var ret = self.api[name]();
      if (ret !== undefined) cpu.r[0] = ret >>> 0;
    }
  };
};

MreRuntime.prototype.getSymEntry = function (name) {
  for (var i = 0; i < this.symNames.length; i++) {
    if (this.symNames[i] === name) {
      return (this.stubBase + i * 2) | 1;
    }
  }
  this.log("WARN: missing symbol " + name);
  return 0;
};

MreRuntime.prototype.launch = function (fileBytes, filename) {
  if (this._stopMidi) this._stopMidi();
  
  if (this.app) {
    this.mem.sharedFree(this.app.memLocation);
    this.app = null;
  }
  this.screen565.fill(0);
  this.screenChanged = true;
  this.updateCanvas();

  this.app = loadVxpApp(fileBytes, filename, this.mem, this.log);
  var symFn = this.getSymEntry("vm_get_sym_entry");
  if (this.app.isAds) {
    var dataBase = (this.app.memLocation + this.app.segmentsSize + 0x80) >>> 0;
    var heapBase = (dataBase + this.app.rwSize + this.app.ziSize) >>> 0;
    var heapLimit = (heapBase + 2048) >>> 0;
    this.cpu.adsStart(this.app.entryPoint, symFn, dataBase, heapBase, heapLimit, 3072);
  } else {
    this.cpu.runCpu(this.app.entryPoint, [symFn, 0, 0]);
  }
  this.runSysEvent(MRE_CONST.VM_MSG_CREATE, 0);
  this.runSysEvent(MRE_CONST.VM_MSG_PAINT, 0);
};

MreRuntime.prototype.runSysEvent = function (msg, param) {
  if (!this.app || !this.app.sysevt) return;
  this.cpu.pushCpu();
  this.cpu.runCpu(this.app.sysevt, [msg, param]);
  this.cpu.popCpu();
};

MreRuntime.prototype.pushKeyEvent = function (ev, code) {
  if (!this.app || !this.app.keyHandler) return;
  this.cpu.pushCpu();
  this.cpu.runCpu(this.app.keyHandler, [ev, code]);
  this.cpu.popCpu();
};

MreRuntime.prototype.pushPenEvent = function (ev, x, y) {
  if (!this.app || !this.app.penHandler) return;
  this.cpu.pushCpu();
  this.cpu.runCpu(this.app.penHandler, [ev, x, y]);
  this.cpu.popCpu();
};

MreRuntime.prototype.tick = function () {
  if (!this.app) return;
  var now = Date.now();
  for (var id in this.app.timers) {
    if (this.app.timers.hasOwnProperty(id)) {
      var t = this.app.timers[id];
      if (now - t.last >= t.interval) {
        t.last = now;
        this.cpu.pushCpu();
        this.cpu.runCpu(t.cb, [parseInt(id, 10)]);
        this.cpu.popCpu();
      }
    }
  }
  if (this.app.closing) {
  this.runSysEvent(MRE_CONST.VM_MSG_QUIT, 0);
  this.mem.sharedFree(this.app.memLocation);
  this.app = null;

  var ua = (navigator.userAgent || "").toUpperCase();
  var hasTouch = ("ontouchstart" in window) || (navigator.maxTouchPoints > 0);
  var isKaiOrCloud = (ua.indexOf("KAIOS") !== -1) ||
    (ua.indexOf("CLOUDPHONE") !== -1) ||
    (ua.indexOf("CLOUDMOSA") !== -1) ||
    (ua.indexOf("PUFFIN") !== -1) ||
    (!hasTouch && window.screen && window.screen.width <= 480);

  if (isKaiOrCloud) {
    window.location.reload();
  } else {
    this.log("App exited.");
    if (typeof this.onExit === "function") this.onExit();
  }
  }
  if (this.screenChanged) {
    this.updateCanvas();
  }
};

MreRuntime.prototype._createTimer = function (ms, cb, gui) {
  if (!this.app || !cb) return -1;
  var id = this.app.nextTimerId++;
  this.app.timers[id] = { cb: cb, interval: ms, last: Date.now(), gui: gui };
  return id;
};

MreRuntime.prototype._deleteTimer = function (id) {
  if (!this.app || !this.app.timers[id]) return -1;
  delete this.app.timers[id];
  return 0;
};

/* --- VFS --- */
MreRuntime.prototype._normPath = function (p) {
  return String(p || "").replace(/\//g, "\\").toLowerCase();
};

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
  this.app.files[fd] = {
    key: k,
    pos: (mode & MRE_CONST.MODE_APPEND) ? this.vfs[k].length : 0
  };
  return fd;
};

MreRuntime.prototype._fileClose = function (fd) {
  if (this.app && this.app.files[fd]) delete this.app.files[fd];
};

MreRuntime.prototype._fileRead = function (fd, dst, len, nreadPtr) {
  var f = this.app && this.app.files[fd];
  if (!f || !this.vfs[f.key]) return -1;
  var data = this.vfs[f.key];
  var avail = Math.max(0, Math.min(len >>> 0, data.length - f.pos));
  if (avail > 0) {
    this.mem.writeBytes(dst, data, f.pos, avail);
    f.pos += avail;
  }
  if (nreadPtr) this.mem.w32(nreadPtr, avail);
  return avail;
};

MreRuntime.prototype._fileWrite = function (fd, src, len, writtenPtr) {
  var f = this.app && this.app.files[fd];
  if (!f || !this.vfs[f.key]) return -1;
  var cur = this.vfs[f.key];
  var end = f.pos + (len >>> 0);
  if (end > cur.length) {
    var next = new Uint8Array(end);
    next.set(cur);
    this.vfs[f.key] = next;
    cur = next;
  }
  cur.set(this.mem.u8.subarray(src, src + len), f.pos);
  f.pos = end;
  if (writtenPtr) this.mem.w32(writtenPtr, len);
  return len;
};

MreRuntime.prototype._fileSeek = function (fd, off, base) {
  var f = this.app && this.app.files[fd];
  if (!f || !this.vfs[f.key]) return -1;
  var len = this.vfs[f.key].length;
  var np = f.pos;
  if (base === MRE_CONST.BASE_BEGIN) np = off;
  else if (base === MRE_CONST.BASE_CURR) np = f.pos + off;
  else if (base === MRE_CONST.BASE_END) np = len + off;
  else return -1;
  if (np < 0) np = 0;
  f.pos = np;
  return 0;
};

MreRuntime.prototype._fileTell = function (fd) {
  var f = this.app && this.app.files[fd];
  return f ? f.pos : -1;
};

MreRuntime.prototype._fileGetSize = function (fd, sizePtr) {
  var f = this.app && this.app.files[fd];
  if (!f || !this.vfs[f.key]) return -1;
  this.mem.w32(sizePtr, this.vfs[f.key].length);
  return 0;
};

/* --- Resources MRE 2.0 --- */
MreRuntime.prototype._resInit = function (lang) {
  if (!this.app) return -1;
  var res = this.app.resources;
  var el = res.res2Map[(lang | 0xFFFF0000) >>> 0];
  if (!el) return MRE_CONST.VM_RES_ITEM_NOT_FOUND;
  if (res.res2Strings) this.api.vm_res_deinit();
  var bytes = res.fileBytes;
  var count = readU32(bytes, el.offset);
  var begOff = 4 + 8 * count;
  var strSize = el.size - begOff;
  res.res2Strings = this.app.appMemory.malloc(strSize, false, 4);
  if (!res.res2Strings) return MRE_CONST.VM_RES_OUT_OF_MEM;
  this.mem.writeBytes(res.res2Strings, bytes, el.offset + begOff, strSize);
  var pos = el.offset + 4;
  for (var i = 0; i < count; i++) {
    var id = readU32(bytes, pos); pos += 4;
    if (id === 0xFFFFFFFF) break;
    var roff = readU32(bytes, pos); pos += 4;
    res.res2StringsMap[id] = (res.res2Strings + roff - begOff) >>> 0;
  }
  return MRE_CONST.VM_RES_SUCCESS;
};

MreRuntime.prototype._resGetById = function (id, sizePtr) {
  if (!this.app) return 0;
  var res = this.app.resources;
  var el = res.res2Map[id];
  if (!el) return 0;
  if (sizePtr) this.mem.w32(sizePtr, el.size);
  if (res.allocatedResMap[id]) return res.allocatedResMap[id];
  var p = this.app.appMemory.malloc(el.size, false, 4);
  if (!p) return 0;
  this.mem.writeBytes(p, res.fileBytes, el.offset, el.size);
  res.allocatedResMap[id] = p;
  return p;
};

/* --- Layers, Canvas & Blitting --- */
MreRuntime.prototype._findCanvasSig = function (bufAddr) {
  if (!bufAddr) return 0;
  if (this.mem.readCStr(bufAddr, 9) === "MTKCANVAS") return bufAddr;
  var shifted = (bufAddr - MRE_CONST.VM_CANVAS_DATA_OFFSET) >>> 0;
  if (this.mem.readCStr(shifted, 9) === "MTKCANVAS") return shifted;
  return 0;
};

MreRuntime.prototype._getFramePtr = function (cs, frameIndex) {
  var cnt = this.mem.r8(cs + 9);
  var idx = frameIndex > 0 ? (frameIndex - 1) : 0;
  if (idx < 0 || idx >= cnt) return 0;
  var off = 12;
  for (var i = 0; i < idx; i++) {
    var sz = this.mem.r32(cs + off + 16);
    off += 20 + sz;
  }
  return (cs + off) >>> 0;
};

MreRuntime.prototype._createLayer = function (x, y, w, h, transColor) {
  if (!this.app) return -1;
  var layers = this.app.layers;
  if (layers.length === 0) {
    if (x !== 0 || y !== 0 || w !== MRE_CONST.SCREEN_WIDTH || h !== MRE_CONST.SCREEN_HEIGHT) return -1;
    layers.push({ buf: (this.baseBuf1 + MRE_CONST.VM_CANVAS_DATA_OFFSET) >>> 0, x: x, y: y, w: w, h: h, transColor: transColor });
    this.app.activeLayer = 0;
    return 0;
  }
  if (layers.length === 1) {
    this.mem.w16(this.baseBuf2 + 12 + 5, w);
    this.mem.w16(this.baseBuf2 + 12 + 7, h);
    layers.push({ buf: (this.baseBuf2 + MRE_CONST.VM_CANVAS_DATA_OFFSET) >>> 0, x: x, y: y, w: w, h: h, transColor: transColor });
    return 1;
  }
  return -1;
};

MreRuntime.prototype._createLayerEx = function (x, y, w, h, transColor, mode, buf) {
  if (!this.app || !buf) return -1;
  var cs = this._findCanvasSig(buf);
  if (!cs) return -1;
  var pixBuf = (cs + MRE_CONST.VM_CANVAS_DATA_OFFSET) >>> 0;
  this.app.layers.push({ buf: pixBuf, x: x, y: y, w: w, h: h, transColor: transColor });
  return this.app.layers.length - 1;
};

MreRuntime.prototype._deleteLayer = function (h) {
  if (!this.app || h < 0 || h !== this.app.layers.length - 1) return -1;
  this.app.layers.pop();
  return 0;
};

MreRuntime.prototype._flushLayer = function (handlesPtr, count) {
  if (!this.app || !handlesPtr) return -1;
  var layers = this.app.layers;
  var ids = [];
  for (var i = 0; i < count; i++) {
    var h = this.mem.r32s(handlesPtr + i * 4);
    if (h < 0 || h >= layers.length) return -1;
    ids.push(h);
  }
  var W = MRE_CONST.SCREEN_WIDTH, H = MRE_CONST.SCREEN_HEIGHT;
  for (var sy = 0; sy < H; sy++) {
    for (var sx = 0; sx < W; sx++) {
      for (var lid = count - 1; lid >= 0; lid--) {
        var L = layers[ids[lid]];
        var lx = sx - L.x, ly = sy - L.y;
        if (lx < 0 || lx >= L.w || ly < 0 || ly >= L.h) continue;
        var col = this.mem.r16(L.buf + (ly * L.w + lx) * 2);
        if (col === L.transColor) continue;
        this.screen565[sy * W + sx] = col;
        break;
      }
    }
  }
  this.screenChanged = true;
  this.updateCanvas();
  return 0;
};

MreRuntime.prototype._flattenLayer = function (handlesPtr, count) {
  if (!this.app || !handlesPtr) return -1;
  var layers = this.app.layers;
  var act = layers[this.app.activeLayer];
  if (!act) return -1;
  var ids = [];
  for (var i = 0; i < count; i++) ids.push(this.mem.r32s(handlesPtr + i * 4));
  for (var sy = 0; sy < MRE_CONST.SCREEN_HEIGHT; sy++) {
    for (var sx = 0; sx < MRE_CONST.SCREEN_WIDTH; sx++) {
      var ax = sx - act.x, ay = sy - act.y;
      if (ax < 0 || ax >= act.w || ay < 0 || ay >= act.h) continue;
      for (var lid = count - 1; lid >= 0; lid--) {
        if (ids[lid] === this.app.activeLayer) continue;
        var L = layers[ids[lid]];
        if (!L) continue;
        var lx = sx - L.x, ly = sy - L.y;
        if (lx < 0 || lx >= L.w || ly < 0 || ly >= L.h) continue;
        var col = this.mem.r16(L.buf + (ly * L.w + lx) * 2);
        if (col === L.transColor) continue;
        this.mem.w16(act.buf + (ay * act.w + ax) * 2, col);
        break;
      }
    }
  }
  this.screenChanged = true;
  return 0;
};

MreRuntime.prototype._clipBox = function (x1, y1, x2, y2, w, h) {
  if (x1 < 0) x1 = 0;
  if (y1 < 0) y1 = 0;
  if (x2 > w) x2 = w;
  if (y2 > h) y2 = h;
  if (this.app && this.app.clip.flag) {
    var c = this.app.clip;
    if (x1 < c.left) x1 = c.left;
    if (y1 < c.top) y1 = c.top;
    if (x2 > c.right + 1) x2 = c.right + 1;
    if (y2 > c.bottom + 1) y2 = c.bottom + 1;
  }
  return [x1, y1, x2, y2];
};

MreRuntime.prototype._setPixel = function (buf, x, y, col) {
  var cs = this._findCanvasSig(buf); if (!cs) return;
  var fp = cs + 12, w = this.mem.r16(fp + 5), h = this.mem.r16(fp + 7);
  var pix = fp + 20;
  var b = this._clipBox(x, y, x + 1, y + 1, w, h);
  if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3]) this.mem.w16(pix + (y * w + x) * 2, col);
};

MreRuntime.prototype._getPixel = function (buf, x, y) {
  var cs = this._findCanvasSig(buf); if (!cs) return 0;
  var fp = cs + 12, w = this.mem.r16(fp + 5), h = this.mem.r16(fp + 7);
  if (x < 0 || y < 0 || x >= w || y >= h) return 0;
  return this.mem.r16(fp + 20 + (y * w + x) * 2);
};

MreRuntime.prototype._fillRect = function (buf, x, y, width, height, lc, bc) {
  var cs = this._findCanvasSig(buf); if (!cs) return;
  var fp = cs + 12, w = this.mem.r16(fp + 5), h = this.mem.r16(fp + 7), pix = fp + 20;
  var b = this._clipBox(x, y, x + width, y + height, w, h);
  for (var sy = b[1]; sy < b[3]; sy++) {
    for (var sx = b[0]; sx < b[2]; sx++) {
      var c = (sx === x || sy === y || sx === x + width - 1 || sy === y + height - 1) ? lc : bc;
      this.mem.w16(pix + (sy * w + sx) * 2, c);
    }
  }
};

MreRuntime.prototype._rect = function (buf, x, y, width, height, col) {
  var cs = this._findCanvasSig(buf); if (!cs) return;
  var fp = cs + 12, w = this.mem.r16(fp + 5), h = this.mem.r16(fp + 7), pix = fp + 20;
  var b = this._clipBox(x, y, x + width, y + height, w, h);
  var sx, sy;
  if (b[0] <= x && x < b[2]) for (sy = b[1]; sy < b[3]; sy++) this.mem.w16(pix + (sy * w + x) * 2, col);
  if (b[0] <= x + width - 1 && x + width - 1 < b[2]) for (sy = b[1]; sy < b[3]; sy++) this.mem.w16(pix + (sy * w + x + width - 1) * 2, col);
  if (b[1] <= y && y < b[3]) for (sx = b[0]; sx < b[2]; sx++) this.mem.w16(pix + (y * w + sx) * 2, col);
  if (b[1] <= y + height - 1 && y + height - 1 < b[3]) for (sx = b[0]; sx < b[2]; sx++) this.mem.w16(pix + ((y + height - 1) * w + sx) * 2, col);
};

MreRuntime.prototype._line = function (buf, x0, y0, x1, y1, col) {
  if (x0 === x1 && y0 === y1) { this._setPixel(buf, x0, y0, col); return; }
  var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  var err = dx - dy;
  while (true) {
    this._setPixel(buf, x0, y0, col);
    if (x0 === x1 && y0 === y1) break;
    var e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
};

MreRuntime.prototype._createCanvas = function (w, h) {
  if (!this.app) return 0;
  var sz = w * h * 2;
  var c = this.app.appMemory.malloc(MRE_CONST.VM_CANVAS_DATA_OFFSET + sz, false, 4);
  if (!c) return 0;
  this._initCanvasHeader(c, w, h);
  return c;
};

MreRuntime.prototype._blt = function (dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha) {
  var csD = this._findCanvasSig(dstBuf), csS = this._findCanvasSig(srcBuf);
  if (!csD || !csS) return;
  var fpD = csD + 12, fpS = this._getFramePtr(csS, frameIdx);
  if (!fpS) return;
  var dw = this.mem.r16(fpD + 5), dh = this.mem.r16(fpD + 7), pD = fpD + 20;
  var sf = this.mem.r8(fpS), sLeft = this.mem.r16(fpS + 1), sTop = this.mem.r16(fpS + 3);
  var sw = this.mem.r16(fpS + 5), sh = this.mem.r16(fpS + 7);
  var stc = sf ? this.mem.r16(fpS + 12) : -1, pS = fpS + 20;

  var xOff = xd - xs + sLeft, yOff = yd - ys + sTop;
  var b = this._clipBox(xd, yd, xd + width, yd + height, dw, dh);
  if (b[0] < xOff) b[0] = xOff;
  if (b[1] < yOff) b[1] = yOff;
  if (b[2] > xOff + sw) b[2] = xOff + sw;
  if (b[3] > yOff + sh) b[3] = yOff + sh;

  for (var sy = b[1]; sy < b[3]; sy++) {
    for (var sx = b[0]; sx < b[2]; sx++) {
      var sc = this.mem.r16(pS + ((sy - yOff) * sw + (sx - xOff)) * 2);
      if (sf && sc === stc) continue;
      if (!useAlpha || alpha === 255) {
        this.mem.w16(pD + (sy * dw + sx) * 2, sc);
      } else if (alpha > 0) {
        var dc = this.mem.r16(pD + (sy * dw + sx) * 2);
        var sr = ((sc >>> 11) & 31), sg = ((sc >>> 5) & 63), sb = (sc & 31);
        var dr = ((dc >>> 11) & 31), dg = ((dc >>> 5) & 63), db = (dc & 31);
        var inv = 255 - alpha;
        var nr = ((sr * alpha + dr * inv) / 255) | 0;
        var ng = ((sg * alpha + dg * inv) / 255) | 0;
        var nb = ((sb * alpha + db * inv) / 255) | 0;
        this.mem.w16(pD + (sy * dw + sx) * 2, (nr << 11) | (ng << 5) | nb);
      }
    }
  }
};

MreRuntime.prototype._getImgProp = function (hcanvas, frameIdx) {
  if (!hcanvas) return 0;
  var cs = this._findCanvasSig(hcanvas);
  if (!cs) return 0;
  var fp = this._getFramePtr(cs, frameIdx) || (cs + 12);
  var p = this.scratchFrameProp;
  this.mem.w8(p, this.mem.r8(fp));
  this.mem.w16(p + 1, this.mem.r16(fp + 1));
  this.mem.w16(p + 3, this.mem.r16(fp + 3));
  this.mem.w16(p + 5, this.mem.r16(fp + 5));
  this.mem.w16(p + 7, this.mem.r16(fp + 7));
  this.mem.w16(p + 9, this.mem.r16(fp + 9) * 10);
  this.mem.w8(p + 11, this.mem.r8(fp + 11));
  this.mem.w32(p + 12, this.mem.r32(fp + 12));
  this.mem.w32(p + 16, this.mem.r32(fp + 16));
  return p;
};

/* --- Pure ES5 GIF + BMP Synchronous Image Decoder --- */
MreRuntime.prototype._loadImage = function (imgAddr, imgLen) {
  if (!this.app || !imgAddr || imgLen <= 0) return 0;
  var raw = this.mem.u8.subarray(imgAddr, imgAddr + imgLen);
  var frames = null;
  if (imgLen >= 6 && raw[0] === 0x47 && raw[1] === 0x49 && raw[2] === 0x46) {
    frames = this._decodeGif(raw);
  } else if (imgLen >= 54 && raw[0] === 0x42 && raw[1] === 0x4D) {
    frames = this._decodeBmp(raw);
  } else if (imgLen >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && typeof window.UPNG !== "undefined") {
    var upng = window.UPNG.decode(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    var rgba = new Uint8Array(window.UPNG.toRGBA8(upng)[0]);
    frames = [{ w: upng.width, h: upng.height, x: 0, y: 0, delay: 0, hasTrans: true, trans565: 0xF81F, rgba: rgba }];
  }
  if (!frames || frames.length === 0) return 0;

  var total = 12 + frames.length * 20;
  var i;
  for (i = 0; i < frames.length; i++) total += frames[i].w * frames[i].h * 2;
  var canvas = this.app.appMemory.malloc(total, false, 4);
  if (!canvas) return 0;

  this.mem.writeCStr(canvas, "MTKCANVAS");
  this.mem.w8(canvas + 9, frames.length);
  this.mem.w8(canvas + 10, 0xFF);
  this.mem.w8(canvas + 11, 0);

  var off = 12;
  for (i = 0; i < frames.length; i++) {
    var f = frames[i];
    var fp = canvas + off;
    this.mem.w8(fp, f.hasTrans ? 1 : 0);
    this.mem.w16(fp + 1, f.x);
    this.mem.w16(fp + 3, f.y);
    this.mem.w16(fp + 5, f.w);
    this.mem.w16(fp + 7, f.h);
    this.mem.w16(fp + 9, f.delay);
    this.mem.w8(fp + 11, 0);
    this.mem.w32(fp + 12, f.hasTrans ? f.trans565 : 0xFFFFFFFF);
    this.mem.w32(fp + 16, f.w * f.h * 2);
    var pix = fp + 20;
    for (var p = 0; p < f.w * f.h; p++) {
      var r = f.rgba[p * 4], g = f.rgba[p * 4 + 1], b = f.rgba[p * 4 + 2], a = f.rgba[p * 4 + 3];
      var c565 = (f.hasTrans && a < 128) ? f.trans565 : (((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3));
      this.mem.w16(pix + p * 2, c565);
    }
    off += 20 + f.w * f.h * 2;
  }
  return canvas;
};

MreRuntime.prototype._decodeBmp = function (b) {
  var pixOff = readU32(b, 10);
  var w = readU32(b, 18) | 0;
  var h = readU32(b, 22) | 0;
  var bpp = readU16(b, 28);
  var topDown = h < 0;
  if (h < 0) h = -h;
  if (w <= 0 || h <= 0 || (bpp !== 24 && bpp !== 32 && bpp !== 16)) return null;
  var rgba = new Uint8Array(w * h * 4);
  var stride = Math.floor((bpp * w + 31) / 32) * 4;
  for (var y = 0; y < h; y++) {
    var srcY = topDown ? y : (h - 1 - y);
    var row = pixOff + srcY * stride;
    for (var x = 0; x < w; x++) {
      var di = (y * w + x) * 4;
      if (bpp === 24) {
        rgba[di] = b[row + x * 3 + 2]; rgba[di + 1] = b[row + x * 3 + 1]; rgba[di + 2] = b[row + x * 3]; rgba[di + 3] = 255;
      } else if (bpp === 32) {
        rgba[di] = b[row + x * 4 + 2]; rgba[di + 1] = b[row + x * 4 + 1]; rgba[di + 2] = b[row + x * 4]; rgba[di + 3] = 255;
      } else {
        var c16 = b[row + x * 2] | (b[row + x * 2 + 1] << 8);
        rgba[di] = ((c16 >> 10) & 31) << 3; rgba[di + 1] = ((c16 >> 5) & 31) << 3; rgba[di + 2] = (c16 & 31) << 3; rgba[di + 3] = 255;
      }
    }
  }
  return [{ w: w, h: h, x: 0, y: 0, delay: 0, hasTrans: false, trans565: 0, rgba: rgba }];
};

MreRuntime.prototype._decodeGif = function (b) {
  var pos = 10;
  var packed = b[pos++]; pos += 2;
  var gctFlag = (packed & 0x80) !== 0;
  var gctSize = gctFlag ? (1 << ((packed & 7) + 1)) : 0;
  var gct = null;
  if (gctFlag) { gct = b.subarray(pos, pos + gctSize * 3); pos += gctSize * 3; }

  var frames = [];
  var gce = { delay: 0, transIdx: -1 };
  while (pos < b.length) {
    var block = b[pos++];
    if (block === 0x3B) break;
    if (block === 0x21) {
      var label = b[pos++];
      if (label === 0xF9) {
        var sz = b[pos++];
        var fl = b[pos];
        gce.delay = readU16(b, pos + 1);
        gce.transIdx = (fl & 1) ? b[pos + 3] : -1;
        pos += sz + 1;
      } else {
        while (pos < b.length && b[pos] !== 0) pos += b[pos] + 1;
        pos++;
      }
    } else if (block === 0x2C) {
      var ix = readU16(b, pos), iy = readU16(b, pos + 2), iw = readU16(b, pos + 4), ih = readU16(b, pos + 6);
      var lp = b[pos + 8]; pos += 9;
      var lctFlag = (lp & 0x80) !== 0;
      var interlace = (lp & 0x40) !== 0;
      var pal = gct;
      if (lctFlag) {
        var lctSize = 1 << ((lp & 7) + 1);
        pal = b.subarray(pos, pos + lctSize * 3);
        pos += lctSize * 3;
      }
      var minCode = b[pos++];
      var subBytes = [];
      while (pos < b.length && b[pos] !== 0) {
        var cnt = b[pos++];
        for (var k = 0; k < cnt && pos < b.length; k++) subBytes.push(b[pos++]);
      }
      pos++;
      var idx = this._lzwDecode(minCode, subBytes, iw * ih);
      var rgba = new Uint8Array(iw * ih * 4);
      for (var p = 0; p < iw * ih; p++) {
        var ci = idx[p];
        if (ci === gce.transIdx) {
          rgba[p * 4 + 3] = 0;
        } else if (pal && ci * 3 + 2 < pal.length) {
          rgba[p * 4] = pal[ci * 3]; rgba[p * 4 + 1] = pal[ci * 3 + 1]; rgba[p * 4 + 2] = pal[ci * 3 + 2]; rgba[p * 4 + 3] = 255;
        }
      }
      if (interlace) { /* optional de-interlace omitted for brevity */ }
      frames.push({ w: iw, h: ih, x: ix, y: iy, delay: gce.delay, hasTrans: gce.transIdx >= 0, trans565: 0xF81F, rgba: rgba });
      gce = { delay: 0, transIdx: -1 };
    }
  }
  return frames;
};

MreRuntime.prototype._lzwDecode = function (minCode, data, outLen) {
  var clearCode = 1 << minCode;
  var eofCode = clearCode + 1;
  var codeSize = minCode + 1;
  var dict = [], out = new Uint8Array(outLen), outPos = 0;
  var bitBuf = 0, bitCnt = 0, bytePos = 0, prevCode = -1;

  function reset() {
    dict = [];
    for (var i = 0; i < clearCode; i++) dict[i] = [i];
    dict[clearCode] = [];
    dict[eofCode] = [];
    codeSize = minCode + 1;
  }
  reset();

  while (outPos < outLen) {
    while (bitCnt < codeSize && bytePos < data.length) {
      bitBuf |= (data[bytePos++] << bitCnt);
      bitCnt += 8;
    }
    if (bitCnt < codeSize) break;
    var code = bitBuf & ((1 << codeSize) - 1);
    bitBuf >>>= codeSize;
    bitCnt -= codeSize;

    if (code === clearCode) { reset(); prevCode = -1; continue; }
    if (code === eofCode) break;

    var entry;
    if (code < dict.length) {
      entry = dict[code];
    } else if (code === dict.length && prevCode >= 0) {
      entry = dict[prevCode].concat([dict[prevCode][0]]);
    } else {
      break;
    }
    for (var j = 0; j < entry.length && outPos < outLen; j++) out[outPos++] = entry[j];
    if (prevCode >= 0 && dict.length < 4096) {
      dict.push(dict[prevCode].concat([entry[0]]));
      if (dict.length === (1 << codeSize) && codeSize < 12) codeSize++;
    }
    prevCode = code;
  }
  return out;
};

/* --- Textout (Unifont binary or compact 8x16 ASCII fallback) --- */
MreRuntime.prototype._charWidth = function (c) {
  if (c < 0x20 || c === 0x7F) return 0;
  if (this.unifontBin) {
    var off = readU32(this.unifontBin, c * 4);
    if (!off) return 0;
    return (this.unifontBin[off] & 0xF) + 1;
  }
  return 8;
};

MreRuntime.prototype._strWidth = function (str) {
  var w = 0;
  for (var i = 0; i < str.length; i++) w += this._charWidth(str.charCodeAt(i));
  return w + 1;
};

MreRuntime.prototype._textOut = function (buf, x, y, str, maxLen, col) {
  var cs = this._findCanvasSig(buf); if (!cs) return;
  var fp = cs + 12, dw = this.mem.r16(fp + 5), dh = this.mem.r16(fp + 7), pix = fp + 20;
  var b = this._clipBox(0, 0, dw, dh, dw, dh);
  var xOff = x;
  var len = maxLen < 0 ? str.length : Math.min(str.length, maxLen);

  for (var i = 0; i < len; i++) {
    var ch = str.charCodeAt(i);
    if (ch < 0x20 || ch === 0x7F) continue;
    var cw = this._charWidth(ch);
    if (this.unifontBin) {
      var off = readU32(this.unifontBin, ch * 4);
      if (!off) continue;
      var gw = this.unifontBin[off] & 0xF;
      var sho = gw >= 8;
      for (var sy = Math.max(b[1], y); sy < Math.min(b[3], y + 16); sy++) {
        var ty = sy - y;
        var line = sho ? ((this.unifontBin[off + 2 + ty * 2] << 8) | this.unifontBin[off + 2 + ty * 2 + 1]) : (this.unifontBin[off + 2 + ty] << 8);
        for (var sx = Math.max(b[0], xOff); sx < Math.min(b[2], xOff + gw + 1); sx++) {
          if ((line >>> (15 - (sx - xOff))) & 1) this.mem.w16(pix + (sy * dw + sx) * 2, col);
        }
      }
      xOff += gw + 1;
    } else {
      /* Built-in minimalist 6x8 scaled fallback glyph block for printable ASCII when unifont isn't loaded */
      for (var gy = 2; gy < 14; gy++) {
        var py = y + gy;
        if (py < b[1] || py >= b[3]) continue;
        for (var gx = 1; gx < 7; gx++) {
          var px = xOff + gx;
          if (px < b[0] || px >= b[2]) continue;
          if (ch !== 32 && ((gy === 2 || gy === 13 || gx === 1 || gx === 6) || ((ch >> ((gx + gy) & 7)) & 1))) {
            this.mem.w16(pix + (py * dw + px) * 2, col);
          }
        }
      }
      xOff += cw;
    }
  }
};

MreRuntime.prototype.updateCanvas = function () {
  var d = this.imgData.data;
  var s = this.screen565;
  for (var i = 0; i < s.length; i++) {
    var c = s[i];
    d[i * 4]     = ((c >>> 11) & 31) << 3;
    d[i * 4 + 1] = ((c >>> 5) & 63) << 2;
    d[i * 4 + 2] = (c & 31) << 3;
    d[i * 4 + 3] = 255;
  }
  this.ctx.putImageData(this.imgData, 0, 0);
  this.screenChanged = false;
};
