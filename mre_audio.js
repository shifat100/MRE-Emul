/* Pure ES5 Clean Audio Engine: Lookahead GM-MIDI, Deterministic Linear PCM Resampler, WAV/ADPCM Fallback */
(function (global) {
  var BS_RATES = [8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000];

  MreRuntime.prototype._ensureAudio = function () {
    if (this.audioCtx) {
      if (this.audioCtx.state === "suspended") {
        try { this.audioCtx.resume(); } catch (e) {}
      }
      return this.audioCtx;
    }
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return null;
    this.audioCtx = new AC();
    if (this.audioCtx.state === "suspended") {
      try { this.audioCtx.resume(); } catch (e2) {}
    }
    this.masterGain = this.audioCtx.createGain();
    var vol = (this.appVolume !== undefined) ? this.appVolume : 4;
    this.masterGain.gain.value = Math.max(0, Math.min(1, vol / 6)) * 0.5;
    this.masterGain.connect(this.audioCtx.destination);

    this.midiGain = this.audioCtx.createGain();
    this.midiGain.gain.value = 0.6;
    this.midiGain.connect(this.masterGain);

    /* White noise buffer for clean MIDI percussion */
    var sr = this.audioCtx.sampleRate;
    var nb = this.audioCtx.createBuffer(1, sr, sr);
    var nd = nb.getChannelData(0);
    for (var i = 0; i < sr; i++) nd[i] = Math.random() * 2 - 1;
    this.noiseBuf = nb;
    return this.audioCtx;
  };

  /* --- 1. Clean Lookahead MIDI Synth with ADSR + Drums + Multi-Channel --- */
  function waveForProgram(prog) {
    if (prog >= 32 && prog <= 39) return "triangle"; /* Bass */
    if (prog >= 80 && prog <= 87) return "square";   /* Lead */
    if (prog >= 56 && prog <= 71) return "sawtooth"; /* Brass / Reed */
    if ((prog >= 40 && prog <= 55) || (prog >= 88 && prog <= 103)) return "sine"; /* Strings / Pad */
    return "triangle"; /* Piano / Keys / Guitar */
  }

  MreRuntime.prototype._triggerDrum = function (ctx, when, note, vel) {
    var v = Math.max(0.05, Math.min(1, vel / 127));
    if (note === 35 || note === 36 || note === 41 || note === 43 || note === 45) {
      /* Kick / Low Tom */
      var osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note <= 36 ? 130 : 170, when);
      osc.frequency.exponentialRampToValueAtTime(42, when + 0.09);
      g.gain.setValueAtTime(0.55 * v, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.12);
      osc.connect(g); g.connect(this.midiGain);
      osc.start(when); osc.stop(when + 0.13);
    } else if (this.noiseBuf) {
      /* Snare / Hi-Hat / Crash */
      var src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      var flt = ctx.createBiquadFilter();
      var isHat = (note === 42 || note === 44 || note === 46 || note === 49 || note === 51);
      flt.type = isHat ? "highpass" : "bandpass";
      flt.frequency.setValueAtTime(isHat ? 6000 : 1800, when);
      var gn = ctx.createGain();
      var dur = (note === 46 || note === 49) ? 0.18 : (isHat ? 0.045 : 0.09);
      gn.gain.setValueAtTime((isHat ? 0.22 : 0.35) * v, when);
      gn.gain.exponentialRampToValueAtTime(0.001, when + dur);
      src.connect(flt); flt.connect(gn); gn.connect(this.midiGain);
      src.start(when); src.stop(when + dur + 0.01);
    }
  };

  MreRuntime.prototype._parseAndPlayMidi = function (addr, len, repeat) {
    var ctx = this._ensureAudio();
    if (!ctx || !addr || len < 4) return -1;
    var b = this.mem.u8.subarray(addr, addr + len);

    /* If non-MIDI audio (WAV/MP3/OGG) was passed to midi_play, decode via WebAudio */
    if (b[0] !== 0x4D || b[1] !== 0x54 || b[2] !== 0x68 || b[3] !== 0x64) {
      return this._playAudioBytes(addr, len, repeat);
    }
    if (len < 14) return -1;
    this._stopMidi();

    var division = (b[12] << 8) | b[13];
    if (division <= 0 || (division & 0x8000)) division = 480;

    var pos = 14, events = [], seq = 0;
    while (pos + 8 <= b.length) {
      if (b[pos] !== 0x4D || b[pos + 1] !== 0x54 || b[pos + 2] !== 0x72 || b[pos + 3] !== 0x6B) break;
      var trkLen = ((b[pos + 4] << 24) | (b[pos + 5] << 16) | (b[pos + 6] << 8) | b[pos + 7]) >>> 0;
      pos += 8;
      var trkEnd = Math.min(b.length, pos + trkLen);
      var tick = 0, runStatus = 0;

      while (pos < trkEnd) {
        var delta = 0, bv;
        do { bv = b[pos++]; delta = (delta << 7) | (bv & 0x7F); } while ((bv & 0x80) && pos < trkEnd);
        tick += delta;
        if (pos >= trkEnd) break;

        var st = b[pos];
        if (st < 0x80) { st = runStatus; } else { pos++; if (st < 0xF0) runStatus = st; }
        var type = st & 0xF0, ch = st & 0x0F;

        if (type === 0x90 || type === 0x80) {
          var note = b[pos++], vel = b[pos++];
          events.push({ tick: tick, seq: seq++, type: (type === 0x90 && vel > 0) ? 1 : 0, ch: ch, note: note, vel: vel });
        } else if (type === 0xA0 || type === 0xE0) {
          pos += 2;
        } else if (type === 0xB0) {
          var cc = b[pos++], cval = b[pos++];
          if (cc === 7 || cc === 120 || cc === 123) {
            events.push({ tick: tick, seq: seq++, type: 3, ch: ch, cc: cc, val: cval });
          }
        } else if (type === 0xC0) {
          events.push({ tick: tick, seq: seq++, type: 4, ch: ch, prog: b[pos++] });
        } else if (type === 0xD0) {
          pos += 1;
        } else if (st === 0xFF) {
          var meta = b[pos++], mlen = 0;
          do { bv = b[pos++]; mlen = (mlen << 7) | (bv & 0x7F); } while ((bv & 0x80) && pos < trkEnd);
          if (meta === 0x51 && mlen === 3 && pos + 2 < trkEnd) {
            var uspb = (b[pos] << 16) | (b[pos + 1] << 8) | b[pos + 2];
            events.push({ tick: tick, seq: seq++, type: 2, tempo: uspb });
          }
          pos += mlen;
        } else if (st === 0xF0 || st === 0xF7) {
          var slen = 0;
          do { bv = b[pos++]; slen = (slen << 7) | (bv & 0x7F); } while ((bv & 0x80) && pos < trkEnd);
          pos += slen;
        }
      }
      pos = trkEnd;
    }

    if (events.length === 0) return -1;
    events.sort(function (a, b2) { return (a.tick - b2.tick) || (a.seq - b2.seq); });

    var secPerTick = 0.5 / division;
    var curSec = 0, lastTick = 0;
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      curSec += (ev.tick - lastTick) * secPerTick;
      lastTick = ev.tick;
      ev.sec = curSec;
      if (ev.type === 2 && ev.tempo > 0) secPerTick = (ev.tempo / 1000000) / division;
    }

    var self = this;
    var active = {};
    var chProg = new Uint8Array(16);
    var chVol = [];
    for (var c = 0; c < 16; c++) chVol[c] = 1.0;

    var baseCtxTime = ctx.currentTime + 0.04;
    var idx = 0;
    var remRepeats = repeat;

    function killNote(key, when) {
      var n = active[key];
      if (!n) return;
      delete active[key];
      try {
        n.g.gain.cancelScheduledValues(when);
        n.g.gain.setValueAtTime(Math.max(0.0001, n.g.gain.value || 0.05), when);
        n.g.gain.exponentialRampToValueAtTime(0.0001, when + 0.04);
        n.osc.stop(when + 0.05);
      } catch (e) {}
    }

    function pumpMidi() {
      if (!self.midiState) return;
      if (ctx.state === "suspended") ctx.resume();
      var horizon = ctx.currentTime + 0.14;
      while (idx < events.length) {
        var e = events[idx];
        var when = baseCtxTime + e.sec;
        if (when > horizon) break;
        idx++;
        if (when < ctx.currentTime - 0.05) when = ctx.currentTime;

        if (e.type === 4) {
          chProg[e.ch] = e.prog;
        } else if (e.type === 3) {
          if (e.cc === 7) chVol[e.ch] = Math.max(0, Math.min(1, e.val / 127));
          else {
            for (var k in active) if (active.hasOwnProperty(k) && ((k >> 7) === e.ch)) killNote(k, when);
          }
        } else if (e.type === 1) {
          if (e.ch === 9) {
            self._triggerDrum(ctx, when, e.note, e.vel);
          } else {
            var key = (e.ch << 7) | e.note;
            if (active[key]) killNote(key, when);
            var osc = ctx.createOscillator();
            var g = ctx.createGain();
            var wf = waveForProgram(chProg[e.ch]);
            osc.type = wf;
            osc.frequency.setValueAtTime(440 * Math.pow(2, (e.note - 69) / 12), when);
            var peak = (wf === "square" || wf === "sawtooth" ? 0.16 : 0.28) * (e.vel / 127) * chVol[e.ch];
            if (peak < 0.005) peak = 0.005;
            g.gain.setValueAtTime(0.0001, when);
            g.gain.linearRampToValueAtTime(peak, when + 0.008);
            g.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * 0.65), when + 0.12);
            osc.connect(g);
            g.connect(self.midiGain);
            osc.start(when);
            active[key] = { osc: osc, g: g };
          }
        } else if (e.type === 0 && e.ch !== 9) {
          killNote((e.ch << 7) | e.note, when);
        }
      }

      if (idx >= events.length) {
        if (remRepeats === 0 || remRepeats > 1) {
          if (remRepeats > 1) remRepeats--;
          baseCtxTime = baseCtxTime + curSec + 0.02;
          if (baseCtxTime < ctx.currentTime) baseCtxTime = ctx.currentTime + 0.02;
          idx = 0;
        } else if (ctx.currentTime > baseCtxTime + curSec + 0.15) {
          self._stopMidi();
        }
      }
    }

    this.midiState = {
      startMs: Date.now(),
      active: active,
      timer: global.setInterval(pumpMidi, 25)
    };
    pumpMidi();
    return 1;
  };

  MreRuntime.prototype._stopMidi = function () {
    if (!this.midiState) return;
    global.clearInterval(this.midiState.timer);
    var act = this.midiState.active;
    for (var k in act) {
      if (act.hasOwnProperty(k)) {
        try { act[k].osc.stop(); } catch (e) {}
      }
    }
    this.midiState = null;
  };

  /* --- 2. Clean Bitstream PCM Resampler (Linear Interpolation + True Stereo) --- */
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
      samples: new Int16Array(65536),
      readPos: 0,
      dataSize: 0,
      phase: 0,
      playing: false,
      finished: false,
      startMs: 0,
      node: null
    };
    this.mem.w32(handlePtr, id);
    return 0;
  };

  MreRuntime.prototype._bsStart = function (id) {
    var bs = this.bitstreams && this.bitstreams[id];
    var ctx = this._ensureAudio();
    if (!bs || !ctx) return -1;
    bs.playing = true;
    bs.finished = false;
    bs.startMs = Date.now();
    if (!bs.node && ctx.createScriptProcessor) {
      var node = ctx.createScriptProcessor(2048, 0, bs.stereo ? 2 : 1);
      var ratio = bs.rate / ctx.sampleRate;
      var cap = bs.samples.length;
      node.onaudioprocess = function (ev) {
        var ch0 = ev.outputBuffer.getChannelData(0);
        var ch1 = bs.stereo ? ev.outputBuffer.getChannelData(1) : null;
        var len = ch0.length, smp = bs.samples;
        if (!bs.playing || bs.dataSize < (bs.stereo ? 2 : 1)) {
          for (var z = 0; z < len; z++) { ch0[z] = 0; if (ch1) ch1[z] = 0; }
          return;
        }
        if (!bs.stereo) {
          for (var i = 0; i < len; i++) {
            if (bs.dataSize >= 1) {
              var s0 = smp[bs.readPos] / 32768.0;
              var s1 = bs.dataSize >= 2 ? (smp[(bs.readPos + 1) % cap] / 32768.0) : s0;
              ch0[i] = s0 + (s1 - s0) * bs.phase;
              bs.phase += ratio;
              while (bs.phase >= 1.0 && bs.dataSize > 0) {
                bs.phase -= 1.0;
                bs.readPos = (bs.readPos + 1) % cap;
                bs.dataSize--;
              }
            } else {
              ch0[i] = 0;
            }
          }
        } else {
          for (var j = 0; j < len; j++) {
            if (bs.dataSize >= 2) {
              var l0 = smp[bs.readPos] / 32768.0;
              var r0 = smp[(bs.readPos + 1) % cap] / 32768.0;
              var l1 = bs.dataSize >= 4 ? (smp[(bs.readPos + 2) % cap] / 32768.0) : l0;
              var r1 = bs.dataSize >= 4 ? (smp[(bs.readPos + 3) % cap] / 32768.0) : r0;
              ch0[j] = l0 + (l1 - l0) * bs.phase;
              ch1[j] = r0 + (r1 - r0) * bs.phase;
              bs.phase += ratio;
              while (bs.phase >= 1.0 && bs.dataSize >= 2) {
                bs.phase -= 1.0;
                bs.readPos = (bs.readPos + 2) % cap;
                bs.dataSize -= 2;
              }
            } else {
              ch0[j] = 0; ch1[j] = 0;
            }
          }
        }
      };
      node.connect(this.masterGain);
      bs.node = node;
    }
    return 0;
  };

  /* --- 3. WAV PCM / IMA-ADPCM Fallback + Audio Bytes --- */
  var IMA_INDEX_TAB = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
  var IMA_STEP_TAB = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
    253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
    1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
    3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
    12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
  ];

  function decodeWavManual(ctx, b) {
    if (b.length < 44 || b[0] !== 0x52 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x46) return null;
    if (b[8] !== 0x57 || b[9] !== 0x41 || b[10] !== 0x56 || b[11] !== 0x45) return null;
    var pos = 12, fmtTag = 1, chans = 1, rate = 16000, blkAlign = 2, bps = 16, dataOff = 0, dataSz = 0;
    while (pos + 8 <= b.length) {
      var id = String.fromCharCode(b[pos], b[pos + 1], b[pos + 2], b[pos + 3]);
      var sz = (b[pos + 4] | (b[pos + 5] << 8) | (b[pos + 6] << 16) | (b[pos + 7] << 24)) >>> 0;
      var p = pos + 8;
      if (id === "fmt " && sz >= 16) {
        fmtTag = b[p] | (b[p + 1] << 8);
        chans = b[p + 2] | (b[p + 3] << 8);
        rate = (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0;
        blkAlign = b[p + 12] | (b[p + 13] << 8);
        bps = b[p + 14] | (b[p + 15] << 8);
      } else if (id === "data") {
        dataOff = p; dataSz = Math.min(sz, b.length - p); break;
      }
      pos = p + sz + (sz & 1);
    }
    if (!dataOff || !dataSz || chans < 1 || chans > 2 || rate < 4000) return null;

    if (fmtTag === 1) {
      var frames = Math.floor(dataSz / (chans * (bps >> 3)));
      var ab = ctx.createBuffer(chans, frames, rate);
      for (var c = 0; c < chans; c++) {
        var ch = ab.getChannelData(c);
        for (var i = 0; i < frames; i++) {
          var off = dataOff + (i * chans + c) * (bps >> 3);
          if (bps === 8) ch[i] = (b[off] - 128) / 128.0;
          else { var v = b[off] | (b[off + 1] << 8); ch[i] = ((v << 16) >> 16) / 32768.0; }
        }
      }
      return ab;
    }

    if (fmtTag === 0x11 && chans === 1 && blkAlign >= 4) {
      var nBlocks = Math.floor(dataSz / blkAlign);
      var spb = 1 + (blkAlign - 4) * 2;
      var ab2 = ctx.createBuffer(1, nBlocks * spb, rate);
      var out = ab2.getChannelData(0), oi = 0;
      for (var bl = 0; bl < nBlocks; bl++) {
        var bp = dataOff + bl * blkAlign;
        var pred = ((b[bp] | (b[bp + 1] << 8)) << 16) >> 16;
        var stepIdx = Math.max(0, Math.min(88, b[bp + 2]));
        out[oi++] = pred / 32768.0;
        for (var k = 4; k < blkAlign; k++) {
          var byteVal = b[bp + k];
          for (var nib = 0; nib < 2; nib++) {
            var code = (nib === 0) ? (byteVal & 0xF) : (byteVal >> 4);
            var step = IMA_STEP_TAB[stepIdx];
            var diff = step >> 3;
            if (code & 4) diff += step;
            if (code & 2) diff += step >> 1;
            if (code & 1) diff += step >> 2;
            pred += (code & 8) ? -diff : diff;
            if (pred > 32767) pred = 32767; else if (pred < -32768) pred = -32768;
            stepIdx += IMA_INDEX_TAB[code];
            if (stepIdx < 0) stepIdx = 0; else if (stepIdx > 88) stepIdx = 88;
            out[oi++] = pred / 32768.0;
          }
        }
      }
      return ab2;
    }
    return null;
  }

  MreRuntime.prototype._playAudioBytes = function (addr, len, repeat) {
    var ctx = this._ensureAudio();
    if (!ctx || !addr || len <= 0) return -1;
    var b = this.mem.u8.subarray(addr, addr + len);
    if (len >= 4 && b[0] === 0x4D && b[1] === 0x54 && b[2] === 0x68 && b[3] === 0x64) {
      return this._parseAndPlayMidi(addr, len, repeat || 1);
    }
    var copy = new Uint8Array(len);
    copy.set(b);
    var self = this;
    function playBuf(abuf) {
      var src = ctx.createBufferSource();
      src.buffer = abuf;
      src.loop = (repeat === 0);
      src.connect(self.masterGain);
      src.start(0);
      self.curAudioSrc = src;
    }
    ctx.decodeAudioData(copy.buffer, playBuf, function () {
      var manual = decodeWavManual(ctx, copy);
      if (manual) playBuf(manual);
    });
    return 0;
  };

  MreRuntime.prototype._stopAllAudio = function () {
    this._stopMidi();
    if (this.curAudioSrc) { try { this.curAudioSrc.stop(); } catch (e) {} this.curAudioSrc = null; }
    if (this.bitstreams) {
      for (var id in this.bitstreams) {
        if (this.bitstreams.hasOwnProperty(id)) {
          var bs = this.bitstreams[id];
          bs.playing = false;
          if (bs.node) { try { bs.node.disconnect(); } catch (e2) {} bs.node = null; }
        }
      }
      this.bitstreams = {};
    }
  };

  var prevLaunchAudio = MreRuntime.prototype.launch;
  MreRuntime.prototype.launch = function (fileBytes, filename) {
    this._stopAllAudio();
    prevLaunchAudio.call(this, fileBytes, filename);
  };

  var prevBuildAudio = MreRuntime.prototype._buildBridge;
  MreRuntime.prototype._buildBridge = function () {
    prevBuildAudio.call(this);
    var self = this, mem = this.mem, cpu = this.cpu;
    function arg(i) { return i < 4 ? (cpu.r[i] >>> 0) : mem.r32((cpu.r[13] + (i - 4) * 4) >>> 0); }
    function args(i) { return arg(i) | 0; }

    this.api.vm_set_volume = function () {
      self.appVolume = Math.max(0, Math.min(6, args(0)));
      if (self.masterGain) self.masterGain.gain.value = (self.appVolume / 6) * 0.5;
    };
    this.api.vm_get_volume = function () { return (self.appVolume !== undefined) ? self.appVolume : 4; };
    this.api.vm_midi_play = function () {
      if (!self.app || !self.app.resources.resProvider) return -1;
      cpu.pushCpu();
      var buf = cpu.runCpu(self.app.resources.resProvider, [args(0), self.scratchTmpInt]);
      cpu.popCpu();
      var sz = mem.r32s(self.scratchTmpInt);
      if (!buf || sz <= 0) return -1;
      return self._parseAndPlayMidi(buf, sz, args(1));
    };
    this.api.vm_audio_play_bytes = function () { return self._playAudioBytes(arg(0), args(1), 1); };
    this.api.vm_audio_play_bytes_no_block = this.api.vm_audio_play_bytes;
    this.api.vm_audio_stop_all = function () { self._stopAllAudio(); return 0; };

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