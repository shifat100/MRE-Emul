(function (global) {
  "use strict";

  var DB_NAME = "MREmuAppStore";
  var DB_VERSION = 1;
  var STORE_NAME = "apps";

  function readU16LE(b, off) {
    if (off + 2 > b.length) return 0;
    return (b[off] | (b[off + 1] << 8)) >>> 0;
  }

  function readU32LE(b, off) {
    if (off + 4 > b.length) return 0;
    return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
  }

  function readU32BE(b, off) {
    if (off + 4 > b.length) return 0;
    return (((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0);
  }

  function bytesToBase64(bytes, start, end) {
    var table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var out = [];
    var i = start;
    while (i < end) {
      var b1 = bytes[i++];
      var has2 = i < end;
      var b2 = has2 ? bytes[i++] : 0;
      var has3 = i < end;
      var b3 = has3 ? bytes[i++] : 0;
      var n = (b1 << 16) | (b2 << 8) | b3;
      out.push(
        table.charAt((n >> 18) & 63) +
        table.charAt((n >> 12) & 63) +
        (has2 ? table.charAt((n >> 6) & 63) : "=") +
        (has3 ? table.charAt(n & 63) : "=")
      );
    }
    return out.join("");
  }

  function base64ToBytes(b64) {
    try {
      var bin = global.atob(b64);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xFF;
      return out;
    } catch (e) {
      return new Uint8Array(0);
    }
  }

  function decodeMreString(bytes, start, len) {
    if (len <= 0 || start + len > bytes.length) return "";
    var zeroOdd = 0;
    var pairs = Math.floor(len / 2);
    var i;
    for (i = 0; i < pairs; i++) {
      if (bytes[start + i * 2 + 1] === 0) zeroOdd++;
    }
    var isUtf16 = (len >= 2 && (bytes[start + 1] === 0 || zeroOdd >= Math.ceil(pairs * 0.5)));
    var chars = [];
    if (isUtf16) {
      for (i = 0; i + 1 < len; i += 2) {
        var code = bytes[start + i] | (bytes[start + i + 1] << 8);
        if (code === 0) break;
        if (code >= 32) chars.push(String.fromCharCode(code));
      }
    } else {
      for (i = 0; i < len; i++) {
        var c = bytes[start + i];
        if (c === 0) break;
        if (c >= 32 && c < 127) chars.push(String.fromCharCode(c));
      }
    }
    return chars.join("").replace(/^\s+|\s+$/g, "");
  }

  function decodeMultiName(bytes, start, len) {
    if (len <= 4 || start + len > bytes.length) return "";
    var best = "";
    var i = start;
    var end = start + len;
    while (i + 3 < end) {
      var c0 = bytes[i] | (bytes[i + 1] << 8);
      if (c0 >= 32 && c0 < 0xD800) {
        var candidate = decodeMreString(bytes, i, end - i);
        if (candidate.length >= 2 && candidate.length > best.length) {
          best = candidate;
          if (/^[A-Za-z0-9]/.test(best)) return best;
        }
        i += Math.max(2, candidate.length * 2);
      } else {
        i += 2;
      }
    }
    return best;
  }

  function findVde10TagOffset(bytes) {
    var magic = [0x56, 0x44, 0x45, 0x31, 0x30]; // "VDE10"
    var minStart = Math.max(0, bytes.length - 16384);
    var i, j, idx = -1;
    for (i = bytes.length - 5; i >= minStart; i--) {
      var ok = true;
      for (j = 0; j < 5; j++) {
        if (bytes[i + j] !== magic[j]) { ok = false; break; }
      }
      if (ok) { idx = i; break; }
    }
    if (idx === -1) return -1;

    var candidates = [];
    if (idx >= 4) candidates.push(readU32LE(bytes, idx - 4));
    if (idx + 9 <= bytes.length) candidates.push(readU32LE(bytes, idx + 5));
    if (idx + 12 <= bytes.length) candidates.push(readU32LE(bytes, idx + 8));
    if (bytes.length >= 4) candidates.push(readU32LE(bytes, bytes.length - 4));
    if (bytes.length >= 12) candidates.push(readU32LE(bytes, bytes.length - 12));

    for (i = 0; i < candidates.length; i++) {
      var off = candidates[i];
      if (off <= 0 || off + 8 > bytes.length) continue;
      var cur = off;
      var count = 0;
      var valid = false;
      while (cur + 8 <= bytes.length && count < 128) {
        var tid = readU32LE(bytes, cur);
        var tlen = readU32LE(bytes, cur + 4);
        if (tid === 0 && tlen === 0) {
          valid = count > 0;
          break;
        }
        if (tid > 0x100 || tlen > 65536 || cur + 8 + tlen > bytes.length) break;
        cur += 8 + tlen;
        count++;
      }
      if (valid) return off;
    }
    return -1;
  }

  function parseVxpTags(bytes) {
    var info = { name: "", developer: "", version: "", resolution: "", description: "" };
    var off = findVde10TagOffset(bytes);
    if (off < 0) return info;

    var cur = off;
    var guard = 0;
    while (cur + 8 <= bytes.length && guard < 128) {
      var tid = readU32LE(bytes, cur);
      var tlen = readU32LE(bytes, cur + 4);
      var dOff = cur + 8;
      if (tid === 0 && tlen === 0) break;
      if (dOff + tlen > bytes.length) break;

      if (tid === 0x01 && !info.developer) {
        info.developer = decodeMreString(bytes, dOff, tlen);
      } else if (tid === 0x04) {
        var nm = decodeMreString(bytes, dOff, tlen);
        if (nm) info.name = nm;
      } else if (tid === 0x19 && !info.name) {
        info.name = decodeMultiName(bytes, dOff, tlen);
      } else if (tid === 0x05 && tlen >= 4) {
        var v = readU32LE(bytes, dOff);
        if (v > 0) {
          info.version = v >= 65536
            ? ((v >> 16) & 255) + "." + ((v >> 8) & 255) + "." + (v & 255)
            : "v" + v;
        }
      } else if (tid === 0x10 && tlen >= 4) {
        var w = readU16LE(bytes, dOff);
        var h = readU16LE(bytes, dOff + 2);
        if (w >= 64 && w <= 1024 && h >= 64 && h <= 1024) {
          info.resolution = w + "x" + h;
        }
      } else if (tid === 0x17 && !info.description) {
        info.description = decodeMreString(bytes, dOff, tlen);
      }
      cur = dOff + tlen;
      guard++;
    }
    return info;
  }

  function findVmResRange(bytes) {
    if (bytes.length < 52 || bytes[0] !== 0x7F || bytes[1] !== 0x45 || bytes[2] !== 0x4C || bytes[3] !== 0x46) {
      return { start: 0, end: bytes.length };
    }
    var shoff = readU32LE(bytes, 0x20);
    var shentsize = readU16LE(bytes, 0x2E);
    var shnum = readU16LE(bytes, 0x30);
    var shstrndx = readU16LE(bytes, 0x32);
    if (!shoff || !shentsize || !shnum || shstrndx >= shnum || shoff + shnum * shentsize > bytes.length) {
      return { start: 0, end: bytes.length };
    }

    var strHdr = shoff + shstrndx * shentsize;
    var strOff = readU32LE(bytes, strHdr + 16);
    var strSize = readU32LE(bytes, strHdr + 20);
    if (strOff + strSize > bytes.length) return { start: 0, end: bytes.length };

    for (var i = 0; i < shnum; i++) {
      var hdr = shoff + i * shentsize;
      var nameIdx = readU32LE(bytes, hdr);
      var sOff = readU32LE(bytes, hdr + 16);
      var sSize = readU32LE(bytes, hdr + 20);
      var name = "";
      var p = strOff + nameIdx;
      while (p < strOff + strSize && bytes[p] !== 0 && name.length < 32) {
        name += String.fromCharCode(bytes[p++]);
      }
      if ((name === ".vm_res" || name === ".mre_res" || name === "vm_res") && sOff + sSize <= bytes.length) {
        return { start: sOff, end: sOff + sSize };
      }
    }
    return { start: 0, end: bytes.length };
  }

  function hasIconHintBefore(bytes, pos) {
    var from = Math.max(0, pos - 96);
    var txt = "";
    for (var i = from; i < pos; i++) {
      var c = bytes[i];
      if (c >= 32 && c < 127) txt += String.fromCharCode(c).toLowerCase();
    }
    return txt.indexOf("icon") !== -1 || txt.indexOf("logo") !== -1;
  }

  // Exact PNG chunk walker (never cuts short or captures partial image)
  function measurePngEnd(bytes, start, maxEnd) {
    var p = start + 8;
    if (p + 25 > maxEnd) return -1;
    var chunks = 0;
    while (p + 12 <= maxEnd && chunks < 256) {
      var cLen = readU32BE(bytes, p);
      if (p + 12 + cLen > maxEnd) return -1;
      var t0 = bytes[p + 4], t1 = bytes[p + 5], t2 = bytes[p + 6], t3 = bytes[p + 7];
      p += 12 + cLen;
      chunks++;
      // "IEND"
      if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4E && t3 === 0x44 && cLen === 0) {
        return p;
      }
    }
    return -1;
  }

  // Exact GIF block walker (never stops early at 0x3B inside LZW pixel bytes)
  function measureGifEnd(bytes, start, maxEnd) {
    if (start + 13 > maxEnd) return -1;
    var p = start + 6;
    var packed = bytes[p + 4];
    p += 7;
    if (packed & 0x80) {
      p += 3 * (1 << ((packed & 0x07) + 1));
    }
    if (p >= maxEnd) return -1;

    var guard = 0;
    while (p < maxEnd && guard < 2048) {
      guard++;
      var intro = bytes[p++];
      if (intro === 0x3B) return p; // True GIF trailer
      if (intro === 0x21) { // Extension block
        if (p >= maxEnd) return -1;
        p++; // skip label
        while (p < maxEnd) {
          var subLen = bytes[p++];
          if (subLen === 0) break;
          p += subLen;
        }
      } else if (intro === 0x2C) { // Image Descriptor
        if (p + 9 > maxEnd) return -1;
        var imgPacked = bytes[p + 8];
        p += 9;
        if (imgPacked & 0x80) {
          p += 3 * (1 << ((imgPacked & 0x07) + 1));
        }
        if (p >= maxEnd) return -1;
        p++; // LZW min code size
        while (p < maxEnd) {
          var blkLen = bytes[p++];
          if (blkLen === 0) break;
          p += blkLen;
        }
      } else {
        return -1;
      }
    }
    return -1;
  }

  function collectIconCandidates(bytes) {
    var range = findVmResRange(bytes);
    var candidates = [];

    function scanRange(start, end) {
      var i;
      for (i = start; i + 16 < end; i++) {
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if (bytes[i] === 0x89 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x4E && bytes[i + 3] === 0x47 &&
            bytes[i + 4] === 0x0D && bytes[i + 5] === 0x0A && bytes[i + 6] === 0x1A && bytes[i + 7] === 0x0A) {
          var pw = readU32BE(bytes, i + 16);
          var ph = readU32BE(bytes, i + 20);
          var pngEnd = measurePngEnd(bytes, i, end);
          if (pngEnd > i && pw >= 12 && pw <= 256 && ph >= 12 && ph <= 256) {
            var score = 15;
            if (hasIconHintBefore(bytes, i)) score += 100;
            if (pw === ph) score += 30;
            if (pw >= 16 && pw <= 96 && ph >= 16 && ph <= 96) score += 40;
            candidates.push({
              score: score,
              dataUrl: "data:image/png;base64," + bytesToBase64(bytes, i, pngEnd)
            });
            i = pngEnd - 1;
          }
        }
        // GIF87a / GIF89a
        else if (bytes[i] === 0x47 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0x46 && bytes[i + 3] === 0x38 &&
                 (bytes[i + 4] === 0x37 || bytes[i + 4] === 0x39) && bytes[i + 5] === 0x61) {
          var gw = readU16LE(bytes, i + 6);
          var gh = readU16LE(bytes, i + 8);
          var gifEnd = measureGifEnd(bytes, i, Math.min(end, i + 131072));
          if (gifEnd > i && gw >= 12 && gw <= 256 && gh >= 12 && gh <= 256) {
            var gScore = 10 + (hasIconHintBefore(bytes, i) ? 100 : 0) + (gw === gh ? 30 : 0) + ((gw <= 96 && gh <= 96) ? 35 : 0);
            candidates.push({
              score: gScore,
              dataUrl: "data:image/gif;base64," + bytesToBase64(bytes, i, gifEnd)
            });
            i = gifEnd - 1;
          }
        }
        // BMP "BM"
        else if (bytes[i] === 0x42 && bytes[i + 1] === 0x4D && i + 54 < end) {
          var bfSize = readU32LE(bytes, i + 2);
          var dibSize = readU32LE(bytes, i + 14);
          var bw = readU32LE(bytes, i + 18);
          var bh = readU32LE(bytes, i + 22);
          var planes = readU16LE(bytes, i + 26);
          if (dibSize >= 40 && planes === 1 && bfSize > 54 && bfSize <= 131072 &&
              i + bfSize <= end && bw >= 12 && bw <= 128 && bh >= 12 && bh <= 128) {
            var bScore = 10 + (hasIconHintBefore(bytes, i) ? 95 : 0) + (bw === bh ? 25 : 0);
            candidates.push({
              score: bScore,
              dataUrl: "data:image/bmp;base64," + bytesToBase64(bytes, i, i + bfSize)
            });
            i = i + bfSize - 1;
          }
        }
      }
    }

    scanRange(range.start, range.end);
    if (candidates.length === 0 && (range.start !== 0 || range.end !== bytes.length)) {
      scanRange(0, bytes.length);
    }
    candidates.sort(function (a, b) { return b.score - a.score; });
    return candidates;
  }

  // Crisp SVG Vector Fallback Icon when VXP contains no valid icon
  function makeVectorIcon(appName) {
    var clean = String(appName || "VXP").replace(/[^A-Za-z0-9]/g, "");
    var letters = (clean.length >= 2 ? clean.substring(0, 2) : String(appName || "VX").substring(0, 2)).toUpperCase();
    var hash = 0;
    for (var i = 0; i < appName.length; i++) {
      hash = ((hash << 5) - hash + appName.charCodeAt(i)) | 0;
    }
    var palettes = [
      ["#3b82f6", "#1d4ed8"],
      ["#14b8a6", "#0f766e"],
      ["#f59e0b", "#b45309"],
      ["#8b5cf6", "#5b21b6"],
      ["#ef4444", "#b91c1c"]
    ];
    var pal = palettes[Math.abs(hash) % palettes.length];
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
      '<defs>' +
      '<linearGradient id="g" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' + pal[0] + '"/>' +
      '<stop offset="100%" stop-color="' + pal[1] + '"/>' +
      '</linearGradient>' +
      '</defs>' +
      '<rect x="3" y="3" width="58" height="58" rx="14" fill="url(#g)" stroke="#ffffff" stroke-opacity="0.35" stroke-width="2"/>' +
      '<path d="M12 16 C12 10 18 7 32 7 C46 7 52 10 52 16 L52 24 C40 28 24 28 12 24 Z" fill="#ffffff" fill-opacity="0.14"/>' +
      '<rect x="18" y="13" width="28" height="6" rx="3" fill="#ffffff" fill-opacity="0.28"/>' +
      '<text x="32" y="42" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="22" font-weight="bold" fill="#ffffff">' +
      letters.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
      '</text>' +
      '</svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function verifyImageUrl(dataUrl, cb) {
    var img = new Image();
    var settled = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      cb(ok);
    }
    img.onload = function () {
      if (!(img.naturalWidth >= 4 && img.naturalHeight >= 4)) {
        finish(false);
        return;
      }
      if (typeof img.decode === "function") {
        try {
          img.decode().then(function () { finish(true); }, function () { finish(true); });
        } catch (e) {
          finish(true);
        }
      } else {
        finish(true);
      }
    };
    img.onerror = function () { finish(false); };
    img.src = dataUrl;
  }

  function tryDecompressZlib(bytes, cb) {
    if (bytes.length < 16 || bytes[0] !== 0x78) {
      cb(null);
      return;
    }
    try {
      if (global.Zlib && typeof global.Zlib.Inflate === "function") {
        var inf = new global.Zlib.Inflate(bytes);
        var out = inf.decompress();
        if (out && out.length > 32) { cb(out); return; }
      }
    } catch (e1) {}

    try {
      if (typeof global.DecompressionStream === "function" && typeof global.Response === "function") {
        var ds = new global.DecompressionStream("deflate");
        var stream = new global.Response(bytes).body.pipeThrough(ds);
        new global.Response(stream).arrayBuffer().then(
          function (ab) { cb(new Uint8Array(ab)); },
          function () { cb(null); }
        );
        return;
      }
    } catch (e2) {}

    cb(null);
  }

  function resolveVerifiedIcon(bytes, appName, cb) {
    var candidates = collectIconCandidates(bytes);

    function testList(list, idx) {
      if (idx >= list.length) {
        var vecUrl = makeVectorIcon(appName);
        verifyImageUrl(vecUrl, function () { cb(vecUrl); });
        return;
      }
      verifyImageUrl(list[idx].dataUrl, function (ok) {
        if (ok) cb(list[idx].dataUrl);
        else testList(list, idx + 1);
      });
    }

    if (candidates.length > 0) {
      testList(candidates, 0);
      return;
    }

    tryDecompressZlib(bytes, function (unpacked) {
      if (unpacked) {
        var unpackedCandidates = collectIconCandidates(unpacked);
        if (unpackedCandidates.length > 0) {
          testList(unpackedCandidates, 0);
          return;
        }
      }
      var vecUrl = makeVectorIcon(appName);
      verifyImageUrl(vecUrl, function () { cb(vecUrl); });
    });
  }

  function computeAppId(bytes, fileName) {
    var h = 2166136261;
    var step = Math.max(1, Math.floor(bytes.length / 2048));
    for (var i = 0; i < bytes.length; i += step) {
      h ^= bytes[i];
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return "vxp_" + bytes.length + "_" + h.toString(16) + "_" + (fileName || "app").replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  function cleanFileName(fileName) {
    return (fileName || "MRE Application").replace(/\.vxp$/i, "");
  }

  function inspectVxpAsync(bytes, fileName, cb) {
    var tags = parseVxpTags(bytes);
    var originalName = tags.name || cleanFileName(fileName);
    resolveVerifiedIcon(bytes, originalName, function (verifiedIconUrl) {
      cb({
        id: computeAppId(bytes, fileName),
        fileName: fileName || (originalName + ".vxp"),
        name: originalName,
        developer: tags.developer || "",
        version: tags.version || "",
        resolution: tags.resolution || "240x320",
        description: tags.description || "",
        iconDataUrl: verifiedIconUrl,
        size: bytes.length
      });
    });
  }

  var dbInstance = null;

  function openDb(cb) {
    if (dbInstance) { cb(null, dbInstance); return; }
    var idb = global.indexedDB || global.mozIndexedDB || global.webkitIndexedDB;
    if (!idb) { cb(new Error("IndexedDB not supported"), null); return; }
    var req = idb.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = function (ev) {
      var db = ev.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = function (ev) {
      dbInstance = ev.target.result;
      cb(null, dbInstance);
    };
    req.onerror = function (ev) {
      cb(ev.target.error || new Error("Failed to open IndexedDB"), null);
    };
  }

  function installFile(uint8Bytes, fileName, cb) {
    inspectVxpAsync(uint8Bytes, fileName, function (meta) {
      openDb(function (err, db) {
        if (err) { cb(err, null); return; }
        var ab = uint8Bytes.buffer.slice(uint8Bytes.byteOffset, uint8Bytes.byteOffset + uint8Bytes.byteLength);
        var record = {
          id: meta.id,
          fileName: meta.fileName,
          name: meta.name,
          developer: meta.developer,
          version: meta.version,
          resolution: meta.resolution,
          description: meta.description,
          iconDataUrl: meta.iconDataUrl,
          size: meta.size,
          data: ab,
          installedAt: Date.now(),
          lastPlayedAt: Date.now()
        };
        try {
          var tx = db.transaction([STORE_NAME], "readwrite");
          var store = tx.objectStore(STORE_NAME);
          var putReq = store.put(record);
          putReq.onsuccess = function () { cb(null, record); };
          putReq.onerror = function (ev) { cb(ev.target.error || new Error("Store error"), null); };
        } catch (ex) {
          cb(ex, null);
        }
      });
    });
  }

  function getAll(cb) {
    openDb(function (err, db) {
      if (err) { cb(err, []); return; }
      try {
        var tx = db.transaction([STORE_NAME], "readonly");
        var store = tx.objectStore(STORE_NAME);
        var list = [];
        if (store.getAll) {
          var req = store.getAll();
          req.onsuccess = function (ev) { cb(null, ev.target.result || []); };
          req.onerror = function (ev) { cb(ev.target.error, []); };
        } else {
          var curReq = store.openCursor();
          curReq.onsuccess = function (ev) {
            var cur = ev.target.result;
            if (cur) { list.push(cur.value); cur["continue"](); }
            else cb(null, list);
          };
          curReq.onerror = function (ev) { cb(ev.target.error, []); };
        }
      } catch (ex) {
        cb(ex, []);
      }
    });
  }

  function updateApp(id, patch, cb) {
    openDb(function (err, db) {
      if (err) { if (cb) cb(err); return; }
      var tx = db.transaction([STORE_NAME], "readwrite");
      var store = tx.objectStore(STORE_NAME);
      var req = store.get(id);
      req.onsuccess = function (ev) {
        var rec = ev.target.result;
        if (!rec) { if (cb) cb(new Error("App not found")); return; }
        for (var k in patch) {
          if (Object.prototype.hasOwnProperty.call(patch, k)) rec[k] = patch[k];
        }
        var putReq = store.put(rec);
        putReq.onsuccess = function () { if (cb) cb(null, rec); };
        putReq.onerror = function (e2) { if (cb) cb(e2.target.error); };
      };
      req.onerror = function (e1) { if (cb) cb(e1.target.error); };
    });
  }

  function removeApp(id, cb) {
    openDb(function (err, db) {
      if (err) { if (cb) cb(err); return; }
      var tx = db.transaction([STORE_NAME], "readwrite");
      var req = tx.objectStore(STORE_NAME)["delete"](id);
      req.onsuccess = function () { if (cb) cb(null); };
      req.onerror = function (ev) { if (cb) cb(ev.target.error); };
    });
  }

  /* ================= Virtual Drive Manager (D: / E: / C:) ================= */
  var VFS_PREFIX = "mremu_es5_vfs_";
  var VFS_DIRS_KEY = "mremu_es5_vfs_dirs";
  var cachedSpec = null;

  function detectVfsSpec(runtime) {
    if (cachedSpec) return cachedSpec;
    var spec = { slash: "\\", casing: "lower", lsFormat: "base64", memFormat: "uint8" };
    var src = "";
    try {
      if (typeof global.MreRuntime === "function") {
        src += global.MreRuntime.toString() + "\n";
        for (var k in global.MreRuntime.prototype) {
          if (typeof global.MreRuntime.prototype[k] === "function") {
            var fnStr = global.MreRuntime.prototype[k].toString();
            if (fnStr.indexOf("vfs") !== -1 || fnStr.indexOf("mremu_es5_vfs_") !== -1) {
              src += fnStr + "\n";
            }
          }
        }
      }
    } catch (e) {}

    if (src.indexOf("replace(/\\\\/g, \"/\")") !== -1 || src.indexOf("replace(/\\\\/g, '/')") !== -1) {
      spec.slash = "/";
    } else if (src.indexOf("replace(/\\//g, \"\\\\\")") !== -1 || src.indexOf("replace(/\\//g, '\\\\')") !== -1) {
      spec.slash = "\\";
    }

    if (src.indexOf("toUpperCase") !== -1 && src.indexOf("toLowerCase") === -1) {
      spec.casing = "upper";
    }
    if (src.indexOf("JSON.parse") !== -1 && src.indexOf("mremu_es5_vfs_") !== -1 && src.indexOf("btoa") === -1) {
      spec.lsFormat = "json";
    }

    // Check any existing localStorage entries or runtime.vfs entries for ground truth
    for (var i = 0; i < localStorage.length; i++) {
      var lsKey = localStorage.key(i);
      if (lsKey && lsKey.indexOf(VFS_PREFIX) === 0) {
        var rel = lsKey.substring(VFS_PREFIX.length);
        if (rel.indexOf("/") !== -1) spec.slash = "/";
        else if (rel.indexOf("\\") !== -1) spec.slash = "\\";
        if (/^[A-Z]:/.test(rel)) spec.casing = "upper";
        else if (/^[a-z]:/.test(rel)) spec.casing = "lower";
        var raw = localStorage.getItem(lsKey) || "";
        if (raw.charAt(0) === "[") spec.lsFormat = "json";
        break;
      }
    }

    if (runtime && runtime.vfs) {
      for (var vk in runtime.vfs) {
        if (Object.prototype.hasOwnProperty.call(runtime.vfs, vk)) {
          var vVal = runtime.vfs[vk];
          if (vVal instanceof Uint8Array) spec.memFormat = "uint8";
          else if (Object.prototype.toString.call(vVal) === "[object Array]") spec.memFormat = "array";
          else if (typeof vVal === "string") spec.memFormat = "base64";
          break;
        }
      }
    }

    cachedSpec = spec;
    return spec;
  }

  function makeVfsKey(drive, folderParts, fileName, runtime) {
    var spec = detectVfsSpec(runtime);
    var sl = spec.slash;
    var parts = [];
    for (var i = 0; i < folderParts.length; i++) {
      if (folderParts[i]) parts.push(folderParts[i]);
    }
    if (fileName) parts.push(fileName);
    var p = drive + ":" + sl + parts.join(sl);
    return spec.casing === "upper" ? p.toUpperCase() : p.toLowerCase();
  }

  function parseVfsKey(rawKey) {
    var norm = rawKey.replace(/\\/g, "/");
    var drive = "E";
    var rest = norm;
    var m = /^([a-zA-Z]):\/(.*)$/.exec(norm);
    if (m) {
      drive = m[1].toUpperCase();
      rest = m[2];
    } else if (norm.charAt(0) === "/") {
      rest = norm.substring(1);
    }
    var segs = rest.split("/");
    var cleanSegs = [];
    for (var i = 0; i < segs.length; i++) {
      if (segs[i]) cleanSegs.push(segs[i]);
    }
    var name = cleanSegs.length ? cleanSegs.pop() : "";
    return {
      drive: drive,
      folderParts: cleanSegs,
      name: name,
      displayPath: drive + ":\\" + (cleanSegs.length ? cleanSegs.join("\\") + "\\" : "") + name
    };
  }

  function encodeValueForLs(uint8, spec) {
    if (spec.lsFormat === "json") {
      var arr = [];
      for (var i = 0; i < uint8.length; i++) arr.push(uint8[i]);
      return JSON.stringify(arr);
    }
    return bytesToBase64(uint8, 0, uint8.length);
  }

  function decodeValueToBytes(val) {
    if (!val) return new Uint8Array(0);
    if (val instanceof Uint8Array) return val;
    if (Object.prototype.toString.call(val) === "[object Array]") return new Uint8Array(val);
    if (typeof val === "string") {
      if (val.charAt(0) === "[") {
        try { return new Uint8Array(JSON.parse(val)); } catch (e) {}
      }
      return base64ToBytes(val);
    }
    return new Uint8Array(0);
  }

  function encodeValueForMem(uint8, spec) {
    if (spec.memFormat === "base64") return bytesToBase64(uint8, 0, uint8.length);
    if (spec.memFormat === "array") {
      var arr = [];
      for (var i = 0; i < uint8.length; i++) arr.push(uint8[i]);
      return arr;
    }
    return uint8;
  }

  function getSavedFolders() {
    try {
      var raw = localStorage.getItem(VFS_DIRS_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Object.prototype.toString.call(arr) === "[object Array]" ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function saveFoldersList(arr) {
    try { localStorage.setItem(VFS_DIRS_KEY, JSON.stringify(arr)); } catch (e) {}
  }

  function addFolder(drive, parentParts, folderName) {
    var clean = String(folderName || "").replace(/[\\/:*?"<>|]/g, "_").replace(/^\s+|\s+$/g, "");
    if (!clean) return false;
    var pathStr = drive.toUpperCase() + ":/" + parentParts.concat([clean]).join("/");
    var list = getSavedFolders();
    if (list.indexOf(pathStr) === -1) {
      list.push(pathStr);
      saveFoldersList(list);
    }
    return true;
  }

  function listDirectory(drive, folderParts, runtime) {
    var filesMap = {};
    var foldersMap = {};
    var prefixPath = folderParts.join("/");
    var targetDrive = drive.toUpperCase();

    function inspectEntry(rawKey, sizeBytes) {
      var parsed = parseVfsKey(rawKey);
      if (!parsed.name || parsed.drive !== targetDrive) return;
      if (parsed.folderParts.length === folderParts.length &&
          parsed.folderParts.join("/").toLowerCase() === prefixPath.toLowerCase()) {
        filesMap[rawKey] = {
          type: "file",
          key: rawKey,
          name: parsed.name,
          displayPath: parsed.displayPath,
          size: sizeBytes
        };
      } else if (parsed.folderParts.length > folderParts.length) {
        var match = true;
        for (var i = 0; i < folderParts.length; i++) {
          if (parsed.folderParts[i].toLowerCase() !== folderParts[i].toLowerCase()) {
            match = false;
            break;
          }
        }
        if (match) {
          var sub = parsed.folderParts[folderParts.length];
          foldersMap[sub.toLowerCase()] = { type: "folder", name: sub };
        }
      }
    }

    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(VFS_PREFIX) === 0) {
        var rawKey = k.substring(VFS_PREFIX.length);
        var bytes = decodeValueToBytes(localStorage.getItem(k));
        inspectEntry(rawKey, bytes.length);
      }
    }

    if (runtime && runtime.vfs) {
      for (var vk in runtime.vfs) {
        if (Object.prototype.hasOwnProperty.call(runtime.vfs, vk)) {
          if (!filesMap[vk]) {
            var vb = decodeValueToBytes(runtime.vfs[vk]);
            inspectEntry(vk, vb.length);
          }
        }
      }
    }

    var savedDirs = getSavedFolders();
    for (var d = 0; d < savedDirs.length; d++) {
      var parts = savedDirs[d].split("/");
      var dDrive = (parts.shift() || "E:").replace(":", "").toUpperCase();
      if (dDrive !== targetDrive || parts.length <= folderParts.length) continue;
      var ok = true;
      for (var p = 0; p < folderParts.length; p++) {
        if (parts[p].toLowerCase() !== folderParts[p].toLowerCase()) { ok = false; break; }
      }
      if (ok) {
        var fName = parts[folderParts.length];
        if (fName) foldersMap[fName.toLowerCase()] = { type: "folder", name: fName };
      }
    }

    var folders = [];
    for (var fk in foldersMap) {
      if (Object.prototype.hasOwnProperty.call(foldersMap, fk)) folders.push(foldersMap[fk]);
    }
    folders.sort(function (a, b) { return a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });

    var files = [];
    for (var flk in filesMap) {
      if (Object.prototype.hasOwnProperty.call(filesMap, flk)) files.push(filesMap[flk]);
    }
    files.sort(function (a, b) { return a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });

    return folders.concat(files);
  }

  function saveFile(drive, folderParts, fileName, uint8Bytes, runtime) {
    var spec = detectVfsSpec(runtime);
    var cleanName = String(fileName || "file.bin").replace(/[\\/:*?"<>|]/g, "_");
    var key = makeVfsKey(drive, folderParts, cleanName, runtime);
    var encodedLs = encodeValueForLs(uint8Bytes, spec);
    try {
      localStorage.setItem(VFS_PREFIX + key, encodedLs);
    } catch (e) {
      return { ok: false, error: "Storage full (localStorage limit exceeded for " + cleanName + ")" };
    }
    if (runtime) {
      if (!runtime.vfs) runtime.vfs = {};
      runtime.vfs[key] = encodeValueForMem(uint8Bytes, spec);
    }
    return { ok: true, key: key, name: cleanName };
  }

  function readFileBytes(key, runtime) {
    var raw = localStorage.getItem(VFS_PREFIX + key);
    if (raw !== null) return decodeValueToBytes(raw);
    if (runtime && runtime.vfs && runtime.vfs[key]) return decodeValueToBytes(runtime.vfs[key]);
    return new Uint8Array(0);
  }

  function renameFile(oldKey, newName, runtime) {
    var clean = String(newName || "").replace(/[\\/:*?"<>|]/g, "_").replace(/^\s+|\s+$/g, "");
    if (!clean) return { ok: false, error: "Invalid file name" };
    var parsed = parseVfsKey(oldKey);
    var newKey = makeVfsKey(parsed.drive, parsed.folderParts, clean, runtime);
    if (newKey === oldKey) return { ok: true, key: newKey };

    var bytes = readFileBytes(oldKey, runtime);
    var spec = detectVfsSpec(runtime);
    try {
      localStorage.setItem(VFS_PREFIX + newKey, encodeValueForLs(bytes, spec));
      localStorage.removeItem(VFS_PREFIX + oldKey);
    } catch (e) {
      return { ok: false, error: e.message };
    }
    if (runtime && runtime.vfs) {
      runtime.vfs[newKey] = encodeValueForMem(bytes, spec);
      delete runtime.vfs[oldKey];
    }
    return { ok: true, key: newKey };
  }

  function deleteFile(key, runtime) {
    localStorage.removeItem(VFS_PREFIX + key);
    if (runtime && runtime.vfs) {
      delete runtime.vfs[key];
    }
  }

  function deleteFolder(drive, folderParts, folderName, runtime) {
    var targetDrive = drive.toUpperCase();
    var targetPrefix = folderParts.concat([folderName]).join("/").toLowerCase();

    var keysToDelete = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(VFS_PREFIX) === 0) {
        var rawKey = k.substring(VFS_PREFIX.length);
        var p = parseVfsKey(rawKey);
        var fp = p.folderParts.join("/").toLowerCase();
        if (p.drive === targetDrive && (fp === targetPrefix || fp.indexOf(targetPrefix + "/") === 0)) {
          keysToDelete.push(rawKey);
        }
      }
    }
    for (var j = 0; j < keysToDelete.length; j++) {
      deleteFile(keysToDelete[j], runtime);
    }

    var dirPrefix = targetDrive + ":/" + targetPrefix;
    var dirs = getSavedFolders();
    var kept = [];
    for (var d = 0; d < dirs.length; d++) {
      var dl = dirs[d].toLowerCase();
      if (dl !== dirPrefix.toLowerCase() && dl.indexOf(dirPrefix.toLowerCase() + "/") !== 0) {
        kept.push(dirs[d]);
      }
    }
    saveFoldersList(kept);
  }

  global.VxpStore = {
    installFile: installFile,
    getAll: getAll,
    updateApp: updateApp,
    removeApp: removeApp,
    makeVectorIcon: makeVectorIcon
  };

  global.VfsDrive = {
    listDirectory: listDirectory,
    saveFile: saveFile,
    readFileBytes: readFileBytes,
    renameFile: renameFile,
    deleteFile: deleteFile,
    addFolder: addFolder,
    deleteFolder: deleteFolder
  };
})(window);
