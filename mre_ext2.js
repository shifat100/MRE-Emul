/* Pure ES5 Complete Extension: PNG, Interlaced GIF, 24/32/PARGB Blt, Polygon/Gradient/RoundRect, Bitstream Audio, Net/Sys Stubs */
(function (global) {
  function cfSize(cf) {
    if (cf === 0) return 2;
    if (cf === 1) return 3;
    if (cf === 2 || cf === 3) return 4;
    return 0;
  }

  function readColor(mem, fmt, addr, tc) {
    if (fmt === 0) {
      var c = mem.r16(addr);
      if (c === tc) return [0, 0, 0, 0];
      return [((c >>> 11) & 31) << 3, ((c >>> 5) & 63) << 2, (c & 31) << 3, 255];
    }
    if (fmt === 1) {
      var r = mem.r8(addr), g = mem.r8(addr + 1), b = mem.r8(addr + 2);
      var v = r | (g << 8) | (b << 16);
      if (v === tc) return [0, 0, 0, 0];
      return [r, g, b, 255];
    }
    return [mem.r8(addr), mem.r8(addr + 1), mem.r8(addr + 2), mem.r8(addr + 3)];
  }

  function writeColor(mem, fmt, addr, tc, rgba) {
    var r = rgba[0], g = rgba[1], b = rgba[2], a = rgba[3];
    if (fmt === 0) {
      if (a === 0 && tc !== -1) mem.w16(addr, tc);
      else mem.w16(addr, ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3));
    } else if (fmt === 1) {
      if (a === 0 && tc !== -1) {
        mem.w8(addr, tc & 0xFF); mem.w8(addr + 1, (tc >>> 8) & 0xFF); mem.w8(addr + 2, (tc >>> 16) & 0xFF);
      } else {
        mem.w8(addr, r); mem.w8(addr + 1, g); mem.w8(addr + 2, b);
      }
    } else {
      mem.w8(addr, r); mem.w8(addr + 1, g); mem.w8(addr + 2, b); mem.w8(addr + 3, a);
    }
  }

  function blendRGBA(src, dst, ga, useGa, isSrcPargb) {
    var sa = src[3], sr = src[0], sg = src[1], sb = src[2];
    if (useGa) {
      sa = (sa * ga / 255) | 0;
      if (isSrcPargb) {
        sr = (sr * ga / 255) | 0; sg = (sg * ga / 255) | 0; sb = (sb * ga / 255) | 0;
      }
    }
    if (sa === 0) return dst;
    if (sa === 255 && !isSrcPargb) return [sr, sg, sb, 255];
    var srp = isSrcPargb ? sr : ((sr * sa / 255) | 0);
    var sgp = isSrcPargb ? sg : ((sg * sa / 255) | 0);
    var sbp = isSrcPargb ? sb : ((sb * sa / 255) | 0);
    var inv = 255 - sa;
    if (dst[3] === 255) {
      return [
        srp + ((dst[0] * inv / 255) | 0),
        sgp + ((dst[1] * inv / 255) | 0),
        sbp + ((dst[2] * inv / 255) | 0),
        255
      ];
    }
    var da = dst[3];
    var oa = sa + ((da * inv / 255) | 0);
    if (oa === 0) return [0, 0, 0, 0];
    return [
      ((srp * 255 + dst[0] * da * inv / 255) / oa) | 0,
      ((sgp * 255 + dst[1] * da * inv / 255) / oa) | 0,
      ((sbp * 255 + dst[2] * da * inv / 255) / oa) | 0,
      oa
    ];
  }

  /* --- Pure ES5 PNG Decoder --- */
  function paeth(a, b, c) {
    var p = a + b - c;
    var pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  }

  function decodePngEs5(bytes) {
    if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4E || bytes[3] !== 0x47) return null;
    if (typeof global.pako === "undefined" || !global.pako.inflate) return null;
    var pos = 8, w = 0, h = 0, bitDepth = 8, colorType = 6, interlace = 0;
    var plte = null, trns = null, idatParts = [], idatLen = 0;

    function r32be(off) {
      return ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
    }
    while (pos + 12 <= bytes.length) {
      var len = r32be(pos);
      var type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      var dStart = pos + 8;
      if (dStart + len > bytes.length) break;
      if (type === "IHDR") {
        w = r32be(dStart); h = r32be(dStart + 4);
        bitDepth = bytes[dStart + 8]; colorType = bytes[dStart + 9]; interlace = bytes[dStart + 12];
      } else if (type === "PLTE") {
        plte = bytes.subarray(dStart, dStart + len);
      } else if (type === "tRNS") {
        trns = bytes.subarray(dStart, dStart + len);
      } else if (type === "IDAT") {
        idatParts.push(bytes.subarray(dStart, dStart + len));
        idatLen += len;
      } else if (type === "IEND") {
        break;
      }
      pos = dStart + len + 4;
    }
    if (w <= 0 || h <= 0 || idatLen === 0 || interlace !== 0) return null;

    var comp = new Uint8Array(idatLen), cOff = 0, i;
    for (i = 0; i < idatParts.length; i++) {
      comp.set(idatParts[i], cOff); cOff += idatParts[i].length;
    }
    var raw = global.pako.inflate(comp);
    var spp = colorType === 0 ? 1 : (colorType === 2 ? 3 : (colorType === 3 ? 1 : (colorType === 4 ? 2 : 4)));
    var bpp = Math.max(1, Math.ceil(spp * bitDepth / 8));
    var stride = Math.ceil(w * spp * bitDepth / 8);
    var recon = new Uint8Array(h * stride);

    for (var y = 0; y < h; y++) {
      var rowIn = y * (stride + 1);
      var ftype = raw[rowIn];
      var rowOut = y * stride;
      var prevOut = (y - 1) * stride;
      for (var x = 0; x < stride; x++) {
        var val = raw[rowIn + 1 + x];
        var a = x >= bpp ? recon[rowOut + x - bpp] : 0;
        var b = y > 0 ? recon[prevOut + x] : 0;
        var c = (y > 0 && x >= bpp) ? recon[prevOut + x - bpp] : 0;
        if (ftype === 1) val = (val + a) & 0xFF;
        else if (ftype === 2) val = (val + b) & 0xFF;
        else if (ftype === 3) val = (val + ((a + b) >> 1)) & 0xFF;
        else if (ftype === 4) val = (val + paeth(a, b, c)) & 0xFF;
        recon[rowOut + x] = val;
      }
    }

    var rgba = new Uint8Array(w * h * 4);
    var hasAlpha = (colorType === 4 || colorType === 6 || trns !== null);
    for (y = 0; y < h; y++) {
      var rOff = y * stride;
      for (x = 0; x < w; x++) {
        var di = (y * w + x) * 4;
        if (colorType === 6) {
          rgba[di] = recon[rOff + x * 4]; rgba[di + 1] = recon[rOff + x * 4 + 1];
          rgba[di + 2] = recon[rOff + x * 4 + 2]; rgba[di + 3] = recon[rOff + x * 4 + 3];
        } else if (colorType === 2) {
          rgba[di] = recon[rOff + x * 3]; rgba[di + 1] = recon[rOff + x * 3 + 1];
          rgba[di + 2] = recon[rOff + x * 3 + 2]; rgba[di + 3] = 255;
        } else if (colorType === 0) {
          var g = bitDepth === 8 ? recon[rOff + x] : 0;
          if (bitDepth < 8) {
            var ppb = 8 / bitDepth;
            var shift = (ppb - 1 - (x % ppb)) * bitDepth;
            g = ((recon[rOff + ((x / ppb) | 0)] >>> shift) & ((1 << bitDepth) - 1)) * (255 / ((1 << bitDepth) - 1));
          }
          rgba[di] = g; rgba[di + 1] = g; rgba[di + 2] = g; rgba[di + 3] = 255;
        } else if (colorType === 4) {
          rgba[di] = recon[rOff + x * 2]; rgba[di + 1] = recon[rOff + x * 2];
          rgba[di + 2] = recon[rOff + x * 2]; rgba[di + 3] = recon[rOff + x * 2 + 1];
        } else if (colorType === 3) {
          var ci = 0;
          if (bitDepth === 8) ci = recon[rOff + x];
          else {
            var ppb2 = 8 / bitDepth;
            ci = (recon[rOff + ((x / ppb2) | 0)] >>> ((ppb2 - 1 - (x % ppb2)) * bitDepth)) & ((1 << bitDepth) - 1);
          }
          if (plte && ci * 3 + 2 < plte.length) {
            rgba[di] = plte[ci * 3]; rgba[di + 1] = plte[ci * 3 + 1]; rgba[di + 2] = plte[ci * 3 + 2];
          }
          rgba[di + 3] = (trns && ci < trns.length) ? trns[ci] : 255;
        }
      }
    }
    return [{ w: w, h: h, x: 0, y: 0, delay: 0, hasTrans: hasAlpha, trans565: 0xF81F, rgba: rgba }];
  }

  /* --- Upgrade Image Loading (PNG + CF + Resize) --- */
  var origLoadImage = MreRuntime.prototype._loadImage;
  MreRuntime.prototype._loadImage = function (imgAddr, imgLen, cf, resizeW, resizeH) {
    cf = cf || 0;
    if (!this.app || !imgAddr || imgLen <= 0 || cf >= 4) return 0;
    var raw = this.mem.u8.subarray(imgAddr, imgAddr + imgLen);
    var frames = null;

    if (imgLen >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4E && raw[3] === 0x47) {
      frames = decodePngEs5(raw);
    } else if (imgLen >= 6 && raw[0] === 0x47 && raw[1] === 0x49 && raw[2] === 0x46) {
      frames = this._decodeGif(raw);
    } else if (imgLen >= 54 && raw[0] === 0x42 && raw[1] === 0x4D) {
      frames = this._decodeBmp(raw);
    }
    if (!frames || frames.length === 0) return origLoadImage.call(this, imgAddr, imgLen);

    if (resizeW > 0 && resizeH > 0) {
      var f0 = frames[0];
      var outRgba = new Uint8Array(resizeW * resizeH * 4);
      for (var ry = 0; ry < resizeH; ry++) {
        var sy = Math.floor(ry * f0.h / resizeH);
        for (var rx = 0; rx < resizeW; rx++) {
          var sx = Math.floor(rx * f0.w / resizeW);
          var si = (sy * f0.w + sx) * 4, di = (ry * resizeW + rx) * 4;
          outRgba[di] = f0.rgba[si]; outRgba[di + 1] = f0.rgba[si + 1];
          outRgba[di + 2] = f0.rgba[si + 2]; outRgba[di + 3] = f0.rgba[si + 3];
        }
      }
      frames = [{ w: resizeW, h: resizeH, x: 0, y: 0, delay: f0.delay, hasTrans: f0.hasTrans, trans565: 0xF81F, rgba: outRgba }];
    }

    var bpp = cfSize(cf);
    var total = 12 + frames.length * 20;
    var i;
    for (i = 0; i < frames.length; i++) total += frames[i].w * frames[i].h * bpp;
    var canvas = this.app.appMemory.malloc(total, false, 4);
    if (!canvas) return 0;

    this.mem.writeCStr(canvas, "MTKCANVAS");
    this.mem.w8(canvas + 9, frames.length);
    this.mem.w8(canvas + 10, 0xFF);
    this.mem.w8(canvas + 11, cf);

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
      this.mem.w32(fp + 12, f.hasTrans ? (cf === 0 ? 0xF81F : 0x00FF00FF) : 0xFFFFFFFF);
      this.mem.w32(fp + 16, f.w * f.h * bpp);
      var pix = fp + 20;
      var tc = f.hasTrans ? (cf === 0 ? 0xF81F : 0x00FF00FF) : -1;
      for (var p = 0; p < f.w * f.h; p++) {
        var c = [f.rgba[p * 4], f.rgba[p * 4 + 1], f.rgba[p * 4 + 2], f.rgba[p * 4 + 3]];
        if (cf === 0 && f.hasTrans && c[3] < 128) c[3] = 0;
        writeColor(this.mem, cf, pix + p * bpp, tc, c);
      }
      off += 20 + f.w * f.h * bpp;
    }
    return canvas;
  };

  /* --- Multi-format Master Blitter (matches Blt.cpp) --- */
  MreRuntime.prototype._blt = function (dstBuf, xd, yd, srcBuf, xs, ys, width, height, frameIdx, alpha, useAlpha) {
    var csD = this._findCanvasSig(dstBuf), csS = this._findCanvasSig(srcBuf);
    if (!csD || !csS) return;
    var dstFmt = this.mem.r8(csD + 11), srcFmt = this.mem.r8(csS + 11);
    if (dstFmt === 0 && srcFmt === 0 && !useAlpha) {
      /* Fast path 16->16 */
      var fpD0 = csD + 12, fpS0 = this._getFramePtr(csS, frameIdx);
      if (!fpS0) return;
      var dw0 = this.mem.r16(fpD0 + 5), dh0 = this.mem.r16(fpD0 + 7), pD0 = fpD0 + 20;
      var sf0 = this.mem.r8(fpS0), sl0 = this.mem.r16(fpS0 + 1), st0 = this.mem.r16(fpS0 + 3);
      var sw0 = this.mem.r16(fpS0 + 5), sh0 = this.mem.r16(fpS0 + 7), stc0 = sf0 ? this.mem.r16(fpS0 + 12) : -1, pS0 = fpS0 + 20;
      var xo0 = xd - xs + sl0, yo0 = yd - ys + st0;
      var b0 = this._clipBox(xd, yd, xd + width, yd + height, dw0, dh0);
      if (b0[0] < xo0) b0[0] = xo0; if (b0[1] < yo0) b0[1] = yo0;
      if (b0[2] > xo0 + sw0) b0[2] = xo0 + sw0; if (b0[3] > yo0 + sh0) b0[3] = yo0 + sh0;
      for (var sy0 = b0[1]; sy0 < b0[3]; sy0++) {
        for (var sx0 = b0[0]; sx0 < b0[2]; sx0++) {
          var sc0 = this.mem.r16(pS0 + ((sy0 - yo0) * sw0 + (sx0 - xo0)) * 2);
          if (!sf0 || sc0 !== stc0) this.mem.w16(pD0 + (sy0 * dw0 + sx0) * 2, sc0);
        }
      }
      return;
    }

    var fpD = csD + 12, fpS = this._getFramePtr(csS, frameIdx);
    if (!fpS) return;
    var dw = this.mem.r16(fpD + 5), dh = this.mem.r16(fpD + 7), df = this.mem.r8(fpD), dtc = df ? this.mem.r32s(fpD + 12) : -1, pD = fpD + 20;
    var sf = this.mem.r8(fpS), sLeft = this.mem.r16(fpS + 1), sTop = this.mem.r16(fpS + 3);
    var sw = this.mem.r16(fpS + 5), sh = this.mem.r16(fpS + 7), stc = sf ? this.mem.r32s(fpS + 12) : -1, pS = fpS + 20;
    var dBpp = cfSize(dstFmt), sBpp = cfSize(srcFmt), isPargb = (srcFmt === 3);

    var xOff = xd - xs + sLeft, yOff = yd - ys + sTop;
    var b = this._clipBox(xd, yd, xd + width, yd + height, dw, dh);
    if (b[0] < xOff) b[0] = xOff; if (b[1] < yOff) b[1] = yOff;
    if (b[2] > xOff + sw) b[2] = xOff + sw; if (b[3] > yOff + sh) b[3] = yOff + sh;

    for (var sy = b[1]; sy < b[3]; sy++) {
      for (var sx = b[0]; sx < b[2]; sx++) {
        var dAdr = pD + (sy * dw + sx) * dBpp;
        var sAdr = pS + ((sy - yOff) * sw + (sx - xOff)) * sBpp;
        var dc = readColor(this.mem, dstFmt, dAdr, dtc);
        var sc = readColor(this.mem, srcFmt, sAdr, stc);
        writeColor(this.mem, dstFmt, dAdr, dtc, blendRGBA(sc, dc, alpha, useAlpha, isPargb));
      }
    }
  };

  /* --- RoundRect, Polygon, Gradient Helpers (matches Graphic.cpp) --- */
  function onRound(dx, dy, r) {
    if (dx < 0 || dy < 0 || dx >= r || dy >= r) return false;
    var cx = r - dx, cy = r - dy, cr = cx * cx + cy * cy;
    return cr < r * r && cr > (r - 1) * (r - 1);
  }
  function inRound(dx, dy, r) {
    if (dx < 0 || dy < 0) return false;
    if (dx >= r || dy >= r) return true;
    var cx = r - dx, cy = r - dy;
    return cx * cx + cy * cy < r * r;
  }
  function mapVal(ab, ae, bb, be, bv) {
    return (((bv - bb) * (ae - ab)) / (be - bb) + ab) | 0;
  }
  function mapColor16(bc, ec, ib, ie, iv) {
    if (ib === ie) return bc;
    var r5 = Math.max(0, Math.min(31, mapVal((bc >>> 11) & 31, (ec >>> 11) & 31, ib, ie, iv)));
    var g6 = Math.max(0, Math.min(63, mapVal((bc >>> 5) & 63, (ec >>> 5) & 63, ib, ie, iv)));
    var b5 = Math.max(0, Math.min(31, mapVal(bc & 31, ec & 31, ib, ie, iv)));
    return (r5 << 11) | (g6 << 5) | b5;
  }

  /* --- Bitstream PCM Audio (ScriptProcessorNode) --- */
  var BS_RATES = [8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000];
  MreRuntime.prototype._bsOpenPcm = function (handlePtr, cfgPtr, cb) {
    if (!this.app) return -1;
    if (!this.bitstreams) { this.bitstreams = {}; this.nextBsId = 1; }
    var codec = this.mem.r8(cfgPtr);
    var stereo = this.mem.r32(cfgPtr + 4) !== 0;
    var bps = this.mem.r8(cfgPtr + 8);
    var freqIdx = this.mem.r8(cfgPtr + 9);
    if (codec !== 1 && codec !== 0 && bps !== 16) return -1;
    if (freqIdx >= BS_RATES.length) return -1;
    var id = this.nextBsId++;
    this.bitstreams[id] = {
      stereo: stereo,
      rate: BS_RATES[freqIdx] || 16000,
      cb: cb,
      samples: new Int16Array(10240),
      readPos: 0,
      dataSize: 0,
      playing: false,
      finished: false,
      startMs: 0,
      node: null
    };
    this.mem.w32(handlePtr, id);
    return 0;
  };

  MreRuntime.prototype._bsStart = function (id, paraPtr) {
    var bs = this.bitstreams && this.bitstreams[id];
    var ctx = this._ensureAudio();
    if (!bs || !ctx) return -1;
    if (ctx.state === "suspended") ctx.resume();
    bs.playing = true;
    bs.finished = false;
    bs.startMs = Date.now();
    if (!bs.node && ctx.createScriptProcessor) {
      var node = ctx.createScriptProcessor(2048, 0, bs.stereo ? 2 : 1);
      var ratio = bs.rate / ctx.sampleRate;
      node.onaudioprocess = function (ev) {
        var ch0 = ev.outputBuffer.getChannelData(0);
        var ch1 = bs.stereo ? ev.outputBuffer.getChannelData(1) : null;
        for (var i = 0; i < ch0.length; i++) {
          if (bs.dataSize > 0) {
            var s = bs.samples[bs.readPos] / 32768.0;
            ch0[i] = s;
            if (ch1) ch1[i] = s;
            if (Math.random() < ratio || ratio >= 1) {
              bs.readPos = (bs.readPos + 1) % bs.samples.length;
              bs.dataSize--;
            }
          } else {
            ch0[i] = 0;
            if (ch1) ch1[i] = 0;
          }
        }
      };
      node.connect(ctx.destination);
      bs.node = node;
    }
    return 0;
  };

  /* --- Attach all remaining MRE APIs --- */
  var prevBuildBridge = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    prevBuildBridge.call(this);
    var self = this, mem = this.mem, cpu = this.cpu;
    function arg(i) { return i < 4 ? (cpu.r[i] >>> 0) : mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0); }
    function args(i) { return arg(i) | 0; }

    var ext2 = {
      /* Graphics & Canvas CF */
      vm_graphic_create_canvas_cf: function () {
        var cf = args(0), w = args(1), h = args(2), bpp = cfSize(cf);
        if (!self.app || !bpp) return 0;
        var c = self.app.appMemory.malloc(32 + w * h * bpp, false, 4);
        if (!c) return 0;
        self._initCanvasHeader(c, w, h);
        mem.w8(c + 11, cf);
        mem.w32(c + 28, w * h * bpp);
        return c;
      },
      vm_graphic_release_canvas_ex: function () { self.api.vm_graphic_release_canvas(); },
      vm_graphic_get_canvas_buffer_size: function () {
        var c = arg(0);
        if (!c || mem.readCStr(c, 9) !== "MTKCANVAS") return -1;
        var cnt = mem.r8(c + 9), off = 12;
        for (var i = 0; i < cnt; i++) off += 20 + mem.r32(c + off + 16);
        return off;
      },
      vm_graphic_create_layer_cf: function () {
        return self._createLayerEx(args(1), args(2), args(3), args(4), -1, args(6), arg(7));
      },
      vm_graphic_load_image_cf: function () { return self._loadImage(arg(1), args(2), args(0), 0, 0); },
      vm_graphic_load_image_resized: function () { return self._loadImage(arg(0), args(1), 0, args(2), args(3)); },
      vm_graphic_load_image_resized_cf: function () { return self._loadImage(arg(1), args(2), args(0), args(3), args(4)); },
      vm_graphic_get_layer_clip: function () {
        var h = args(0), out = arg(1);
        if (!self.app || !self.app.layers[h] || !out) return -1;
        var cl = self.app.layers[h].clip || { left: 0, top: 0, right: self.app.layers[h].w, bottom: self.app.layers[h].h, flag: 0 };
        mem.w16(out, cl.left); mem.w16(out + 2, cl.top); mem.w16(out + 4, cl.right); mem.w16(out + 6, cl.bottom); mem.w8(out + 8, cl.flag);
        return 0;
      },
      vm_graphic_set_layer_clip: function () {
        var h = args(0);
        if (!self.app || !self.app.layers[h]) return -1;
        self.app.layers[h].clip = { left: args(1), top: args(2), right: args(3), bottom: args(4), flag: 1 };
        return 0;
      },
      vm_graphic_roundrect: function () {
        var buf = arg(0), x = args(1), y = args(2), width = args(3), height = args(4), cw = args(5), col = arg(6) & 0xFFFF;
        var cs = self._findCanvasSig(buf); if (!cs) return;
        var fp = cs + 12, dw = mem.r16(fp + 5), dh = mem.r16(fp + 7), pix = fp + 20;
        var b = self._clipBox(x, y, x + width, y + height, dw, dh);
        cw = Math.min(cw, Math.min(width >> 1, height >> 1));
        for (var sy = b[1]; sy < b[3]; sy++) {
          for (var sx = b[0]; sx < b[2]; sx++) {
            var dx1 = sx - x, dx2 = x + width - 1 - sx, dy1 = sy - y, dy2 = y + height - 1 - sy;
            if (onRound(dx1, dy1, cw) || onRound(dx2, dy1, cw) || onRound(dx1, dy2, cw) || onRound(dx2, dy2, cw) ||
               (dx1 >= cw && dx2 >= cw && (dy1 === 0 || dy2 === 0)) ||
               (dy1 >= cw && dy2 >= cw && (dx1 === 0 || dx2 === 0))) {
              mem.w16(pix + (sy * dw + sx) * 2, col);
            }
          }
        }
      },
      vm_graphic_roundrect_ex: function () {
        var h = args(0); if (!self.app || !self.app.layers[h]) return;
        var buf = self.app.layers[h].buf, col = self.app.globalColor565;
        var x = args(1), y = args(2), width = args(3), height = args(4), cw = args(5);
        cpu.r[0] = buf; cpu.r[1] = x; cpu.r[2] = y; cpu.r[3] = width;
        /* Direct helper call */
        var cs = self._findCanvasSig(buf); if (!cs) return;
        var fp = cs + 12, dw = mem.r16(fp + 5), dh = mem.r16(fp + 7), pix = fp + 20;
        var b = self._clipBox(x, y, x + width, y + height, dw, dh);
        cw = Math.min(cw, Math.min(width >> 1, height >> 1));
        for (var sy = b[1]; sy < b[3]; sy++) for (var sx = b[0]; sx < b[2]; sx++) {
          var dx1 = sx - x, dx2 = x + width - 1 - sx, dy1 = sy - y, dy2 = y + height - 1 - sy;
          if (onRound(dx1, dy1, cw) || onRound(dx2, dy1, cw) || onRound(dx1, dy2, cw) || onRound(dx2, dy2, cw) ||
             (dx1 >= cw && dx2 >= cw && (dy1 === 0 || dy2 === 0)) || (dy1 >= cw && dy2 >= cw && (dx1 === 0 || dx2 === 0))) {
            mem.w16(pix + (sy * dw + sx) * 2, col);
          }
        }
      },
      vm_graphic_fill_roundrect: function () {
        var buf = arg(0), x = args(1), y = args(2), width = args(3), height = args(4), cw = args(5), col = arg(6) & 0xFFFF;
        var cs = self._findCanvasSig(buf); if (!cs) return;
        var fp = cs + 12, dw = mem.r16(fp + 5), dh = mem.r16(fp + 7), pix = fp + 20;
        var b = self._clipBox(x, y, x + width, y + height, dw, dh);
        cw = Math.min(cw, Math.min(width >> 1, height >> 1));
        for (var sy = b[1]; sy < b[3]; sy++) for (var sx = b[0]; sx < b[2]; sx++) {
          var dx1 = sx - x, dx2 = x + width - 1 - sx, dy1 = sy - y, dy2 = y + height - 1 - sy;
          if (inRound(dx1, dy1, cw) && inRound(dx2, dy1, cw) && inRound(dx1, dy2, cw) && inRound(dx2, dy2, cw)) {
            mem.w16(pix + (sy * dw + sx) * 2, col);
          }
        }
      },
      vm_graphic_fill_roundrect_ex: function () {
        var h = args(0); if (!self.app || !self.app.layers[h]) return;
        var buf = self.app.layers[h].buf, col = self.app.globalColor565;
        var x = args(1), y = args(2), width = args(3), height = args(4), cw = args(5);
        var cs = self._findCanvasSig(buf); if (!cs) return;
        var fp = cs + 12, dw = mem.r16(fp + 5), dh = mem.r16(fp + 7), pix = fp + 20;
        var b = self._clipBox(x, y, x + width, y + height, dw, dh);
        cw = Math.min(cw, Math.min(width >> 1, height >> 1));
        for (var sy = b[1]; sy < b[3]; sy++) for (var sx = b[0]; sx < b[2]; sx++) {
          var dx1 = sx - x, dx2 = x + width - 1 - sx, dy1 = sy - y, dy2 = y + height - 1 - sy;
          if (inRound(dx1, dy1, cw) && inRound(dx2, dy1, cw) && inRound(dx1, dy2, cw) && inRound(dx2, dy2, cw)) {
            mem.w16(pix + (sy * dw + sx) * 2, col);
          }
        }
      },
      vm_graphic_fill_polygon: function () {
        var h = args(0), ptsPtr = arg(1), n = args(2);
        if (!self.app || !self.app.layers[h] || n <= 0) return;
        var L = self.app.layers[h], pts = [], i;
        var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
        for (i = 0; i < n; i++) {
          var px = mem.r32s(ptsPtr + i * 8), py = mem.r32s(ptsPtr + i * 8 + 4);
          pts.push([px, py]);
          if (px < minX) minX = px; if (py < minY) minY = py;
          if (px >= maxX) maxX = px + 1; if (py >= maxY) maxY = py + 1;
        }
        var b = self._clipBox(minX, minY, maxX, maxY, L.w, L.h);
        var col = self.app.globalColor565;
        for (var sy = b[1]; sy < b[3]; sy++) {
          for (var sx = b[0]; sx < b[2]; sx++) {
            var inside = false, j = n - 1;
            for (i = 0; i < n; i++) {
              if (sx === pts[i][0] && sy === pts[i][1]) { inside = true; break; }
              if ((pts[i][1] > sy) !== (pts[j][1] > sy)) {
                var slope = (sx - pts[i][0]) * (pts[j][1] - pts[i][1]) - (pts[j][0] - pts[i][0]) * (sy - pts[i][1]);
                if (slope === 0) { inside = true; break; }
                if ((slope < 0) !== (pts[j][1] < pts[i][1])) inside = !inside;
              }
              j = i;
            }
            if (inside) mem.w16(L.buf + (sy * L.w + sx) * 2, col);
          }
        }
      },
      vm_graphic_gradient_paint_rect: function () {
        var h = args(0), x1 = args(1), y1 = args(2), x2 = args(3), y2 = args(4);
        var c1 = arg(5) & 0xFFFF, c2 = arg(7) & 0xFFFF, style = args(9);
        if (!self.app || !self.app.layers[h]) return;
        var L = self.app.layers[h], b = self._clipBox(x1, y1, x2, y2, L.w, L.h);
        var sx, sy, col;
        if (style === 0) { /* HOR */
          for (sx = b[0]; sx < b[2]; sx++) {
            col = mapColor16(c1, c2, x1, x2, sx);
            for (sy = b[1]; sy < b[3]; sy++) mem.w16(L.buf + (sy * L.w + sx) * 2, col);
          }
        } else if (style === 1) { /* VER */
          for (sy = b[1]; sy < b[3]; sy++) {
            col = mapColor16(c1, c2, y1, y2, sy);
            for (sx = b[0]; sx < b[2]; sx++) mem.w16(L.buf + (sy * L.w + sx) * 2, col);
          }
        } else if (style === 2 || style === 3) { /* DIA / DIA_INV */
          var mv = x1 + y1, xv = x2 + y2;
          if (style === 3) { var t = mv; mv = xv; xv = t; }
          for (sy = b[1]; sy < b[3]; sy++) for (sx = b[0]; sx < b[2]; sx++) {
            mem.w16(L.buf + (sy * L.w + sx) * 2, mapColor16(c1, c2, mv, xv, sx + sy));
          }
        } else if (style === 4) { /* FLIP */
          var mid = ((y1 + y2) / 2) | 0;
          for (sy = b[1]; sy < b[3]; sy++) {
            col = mapColor16(c1, c2, y1, mid, Math.abs(sy - mid));
            for (sx = b[0]; sx < b[2]; sx++) mem.w16(L.buf + (sy * L.w + sx) * 2, col);
          }
        }
      },

      /* Textout Extras */
      vm_graphic_get_character_info: function () {
        var c = arg(0) & 0xFFFF, out = arg(1);
        if (!out) return -1;
        var cw = self._charWidth(c);
        mem.w32(out, cw); mem.w32(out + 4, cw); mem.w32(out + 8, 16);
        mem.w32(out + 12, 2); mem.w32(out + 16, 0);
        return 0;
      },
      vm_graphic_get_char_num_in_width: function () {
        var s = mem.readWStr(arg(0)), maxW = arg(1), gap = arg(3), w = 0;
        for (var i = 0; i < s.length; i++) {
          var cw = self._charWidth(s.charCodeAt(i));
          if (maxW >= w && maxW < w + cw + gap) return i;
          w += cw + gap;
        }
        return s.length;
      },
      vm_graphic_show_truncated_text: function () {
        var h = args(0), x = args(1), y = args(2), xw = args(3);
        var st = mem.readWStr(arg(4)), sym = mem.readWStr(arg(5)), col = arg(7) & 0xFFFF;
        if (!self.app || !self.app.layers[h]) return -1;
        var buf = self.app.layers[h].buf;
        if (self._strWidth(st) <= xw) { self._textOut(buf, x, y, st, st.length, col); return 0; }
        var sw = self._strWidth(sym) - 1, tw = 0, ti = 0;
        for (; ti < st.length; ti++) {
          var cw = self._charWidth(st.charCodeAt(ti));
          if (tw + cw + sw > xw) break;
          tw += cw;
        }
        self._textOut(buf, x, y, st, ti, col);
        self._textOut(buf, x + tw, y, sym, sym.length, col);
        return 0;
      },
      vm_graphic_get_char_baseline_alllang: function () { return 16; },
      vm_dd_initialize_clip_rect: function () { self.api.vm_graphic_reset_clip(); },
      vm_dd_set_clip: function () {
        if (self.app) self.app.clip = { left: args(0), top: args(1), right: args(0) + args(2) - 1, bottom: args(1) + args(3) - 1, flag: 1 };
      },
      vm_dd_reset_clip: function () { self.api.vm_graphic_reset_clip(); },
      vm_dd_clean: function () { var c = arg(1) & 0xFFFF; self._fillRect(arg(0), 0, 0, 1000, 1000, c, c); },

      /* Bitstream PCM Audio & Audio Bytes */
      vm_bitstream_audio_open: function () { return self._bsOpenPcm(arg(0), arg(1), arg(2)); },
      vm_bitstream_audio_open_pcm: function () { return self._bsOpenPcm(arg(0), arg(1), arg(2)); },
      vm_bitstream_audio_finished: function () {
        var bs = self.bitstreams && self.bitstreams[args(0)];
        if (!bs) return -1; bs.finished = true; return 0;
      },
      vm_bitstream_audio_close: function () {
        var id = args(0), bs = self.bitstreams && self.bitstreams[id];
        if (!bs) return -1;
        if (bs.node) { try { bs.node.disconnect(); } catch (e) {} }
        delete self.bitstreams[id];
        return 0;
      },
      vm_bitstream_audio_get_buffer_status: function () {
        var bs = self.bitstreams && self.bitstreams[args(0)], st = arg(1);
        if (!bs || !st) return -1;
        mem.w32(st, bs.samples.length);
        mem.w32(st + 4, bs.samples.length - bs.dataSize);
        return 0;
      },
      vm_bitstream_audio_put_data: function () {
        var bs = self.bitstreams && self.bitstreams[args(0)], buf = arg(1), sz = arg(2), wrPtr = arg(3);
        if (!bs) return -1;
        var s16 = (sz >>> 1), cap = bs.samples.length - bs.dataSize;
        var toWrite = Math.min(s16, cap);
        for (var i = 0; i < toWrite; i++) {
          var wp = (bs.readPos + bs.dataSize + i) % bs.samples.length;
          bs.samples[wp] = mem.r16s(buf + i * 2);
        }
        bs.dataSize += toWrite;
        if (wrPtr) mem.w32(wrPtr, toWrite * 2);
        return 0;
      },
      vm_bitstream_audio_start: function () { return self._bsStart(args(0), arg(1)); },
      vm_bitstream_audio_stop: function () {
        var bs = self.bitstreams && self.bitstreams[args(0)];
        if (!bs) return -1;
        bs.playing = false; bs.dataSize = 0; bs.readPos = 0;
        if (bs.node) { try { bs.node.disconnect(); } catch (e) {} bs.node = null; }
        return 0;
      },
      vm_bitstream_audio_get_play_time: function () {
        var bs = self.bitstreams && self.bitstreams[args(0)], p = arg(1);
        if (!bs || !p) return -1;
        mem.w32(p, bs.playing ? (Date.now() - bs.startMs) : 0);
        return 0;
      },
      vm_audio_play_bytes: function () {
        var ctx = self._ensureAudio(), addr = arg(0), len = arg(1);
        if (!ctx || !addr || !len) return -1;
        var copy = new Uint8Array(len);
        copy.set(mem.u8.subarray(addr, addr + len));
        ctx.decodeAudioData(copy.buffer, function (abuf) {
          var src = ctx.createBufferSource();
          src.buffer = abuf;
          src.connect(ctx.destination);
          src.start(0);
          self.curAudioSrc = src;
        }, function () {});
        return 0;
      },
      vm_audio_pause: function () { return 0; },
      vm_audio_resume: function () { return 0; },
      vm_audio_stop: function () {
        if (self.curAudioSrc) { try { self.curAudioSrc.stop(); } catch (e) {} self.curAudioSrc = null; }
        return 0;
      },
      vm_audio_resume_bg_play: function () {},
      vm_audio_suspend_bg_play: function () {},

      /* CharSet, File/DynArray, ProgramManager, SIM, Network Safe Stubs */
      vm_gb2312_to_ucs2: function () { return self.api.vm_ascii_to_ucs2(); },
      vm_ucs2_to_gb2312: function () { return self.api.vm_ucs2_to_ascii(); },
      vm_chset_convert: function () {
        mem.writeCStr(arg(3), mem.readCStr(arg(2)), args(4));
        return 0;
      },
      vm_get_language_ssc: function () {
        if (!arg(0)) return -1;
        mem.writeCStr(arg(0), "*#0044#");
        return 0;
      },
      vm_dyn_array_del: function () {
        var arr = arg(0), idx = args(1);
        if (!arr) return -1;
        var ptr = mem.r32(arr), blk = mem.r32(arr + 4), cnt = mem.r32(arr + 16);
        if (idx < 0 || idx >= cnt) return -1;
        if (cnt - idx - 1 > 0) mem.memcpy(ptr + idx * blk, ptr + (idx + 1) * blk, (cnt - idx - 1) * blk);
        mem.w32(arr + 16, cnt - 1);
        return 0;
      },
      vm_file_set_attributes: function () { return 0; },
      vm_file_get_modify_time: function () { return self.api.vm_get_time(arg(1)); },
      vm_get_disk_info: function () { return -1; },
      vm_input_move_cursor_to_start: function () {},
      vm_input_set_editor_title: function () { return 1; },
      vm_selector_run: function () { return -1; },
      vm_set_active_sim_card: function () { return args(0) === 1 ? 1 : 0; },
      vm_sim_max_card_count: function () { return 1; },
      vm_sim_get_prefer_sim_card: function () { return 1; },
      vm_post_msg: function () { return 1; },
      vm_start_app: function () { self.log("vm_start_app(" + mem.readWStr(arg(0)) + ")"); },
      vm_start_app_with_para: function () {},
      vm_appmgr_is_installed: function () { return 0; },
      vm_appmgr_get_installed_list: function () { if (arg(2)) mem.w32(arg(2), 0); return 0; },
      vm_open_wap_url: function () { self.log("URL: " + mem.readWStr(arg(0))); return 0; },
      vm_get_resource_offset_from_file: function () { return self.api.vm_get_resource_offset(); },
      vm_get_res_header: function () { return 0; },

      /* Network stubs (Browser sandbox blocks raw TCP/UDP) */
      vm_soc_get_host_by_name: function () { return -1; },
      vm_tcp_connect: function () { return -1; },
      vm_tcp_close: function () {},
      vm_tcp_read: function () { return -1; },
      vm_tcp_write: function () { return -1; },
      vm_udp_create: function () { return -1; },
      vm_udp_sendto: function () { return -1; },
      vm_udp_recvfrom: function () { return -1; },
      vm_udp_close: function () { return 0; }
    };

    for (var name in ext2) {
      if (ext2.hasOwnProperty(name)) this.api[name] = ext2[name];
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
})(window);