(function (global) {
  "use strict";

  var DB_NAME = "MREmuAppStore";
  var DB_VERSION = 2;
  var STORE_NAME = "apps";
  var VFS_FILES_STORE = "vfs_files";
  var VFS_DIRS_STORE = "vfs_dirs";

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
      if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4E && t3 === 0x44 && cLen === 0) {
        return p;
      }
    }
    return -1;
  }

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
      if (intro === 0x3B) return p;
      if (intro === 0x21) {
        if (p >= maxEnd) return -1;
        p++;
        while (p < maxEnd) {
          var subLen = bytes[p++];
          if (subLen === 0) break;
          p += subLen;
        }
      } else if (intro === 0x2C) {
        if (p + 9 > maxEnd) return -1;
        var imgPacked = bytes[p + 8];
        p += 9;
        if (imgPacked & 0x80) {
          p += 3 * (1 << ((imgPacked & 0x07) + 1));
        }
        if (p >= maxEnd) return -1;
        p++;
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
        } else if (bytes[i] === 0x47 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0x46 && bytes[i + 3] === 0x38 &&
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
        } else if (bytes[i] === 0x42 && bytes[i + 1] === 0x4D && i + 54 < end) {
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

  /* ================= Shared IndexedDB Connection (Apps + VFS) ================= */
  var dbInstance = null;
  var dbOpening = false;
  var dbWaiters = [];

  function flushDbWaiters(err, db) {
    var list = dbWaiters.slice(0);
    dbWaiters = [];
    dbOpening = false;
    for (var i = 0; i < list.length; i++) {
      list[i](err, db);
    }
  }

  function openDb(cb) {
    if (dbInstance) { cb(null, dbInstance); return; }
    dbWaiters.push(cb);
    if (dbOpening) return;
    dbOpening = true;

    var idb = global.indexedDB || global.mozIndexedDB || global.webkitIndexedDB;
    if (!idb) {
      flushDbWaiters(new Error("IndexedDB not supported"), null);
      return;
    }
    try {
      var req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (ev) {
        var db = ev.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(VFS_FILES_STORE)) {
          db.createObjectStore(VFS_FILES_STORE, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(VFS_DIRS_STORE)) {
          db.createObjectStore(VFS_DIRS_STORE, { keyPath: "path" });
        }
      };
      req.onsuccess = function (ev) {
        dbInstance = ev.target.result;
        dbInstance.onversionchange = function () {
          try { dbInstance.close(); } catch (e) {}
          dbInstance = null;
        };
        flushDbWaiters(null, dbInstance);
      };
      req.onerror = function (ev) {
        flushDbWaiters(ev.target.error || new Error("Failed to open IndexedDB"), null);
      };
      req.onblocked = function () {
        flushDbWaiters(new Error("IndexedDB upgrade blocked by another open tab"), null);
      };
    } catch (ex) {
      flushDbWaiters(ex, null);
    }
  }

  function getAllFromStore(db, storeName, cb) {
    try {
      var tx = db.transaction([storeName], "readonly");
      var store = tx.objectStore(storeName);
      if (store.getAll) {
        var req = store.getAll();
        req.onsuccess = function (ev) { cb(null, ev.target.result || []); };
        req.onerror = function (ev) { cb(ev.target.error, []); };
      } else {
        var list = [];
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
  }

  /* ================= VXP App Store (IndexedDB) ================= */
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
      getAllFromStore(db, STORE_NAME, cb);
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

  /* ================= Virtual Drive Manager (IndexedDB-backed D: / E: / C:) ================= */
  var VFS_PREFIX = "mremu_es5_vfs_";
  var VFS_DIRS_KEY = "mremu_es5_vfs_dirs";
  var cachedSpec = null;

  var vfsCache = {};       // rawKey (e.g. "e:\\folder\\file.bin") -> Uint8Array
  var vfsDirsCache = [];   // e.g. ["E:/folder"]
  var vfsReady = false;
  var vfsInitRunning = false;
  var vfsInitWaiters = [];

  function cloneUint8(src) {
    if (!src) return new Uint8Array(0);
    var out = new Uint8Array(src.length);
    out.set(src);
    return out;
  }

  function toArrayBufferCopy(uint8) {
    return uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength);
  }

  function decodeValueToBytes(val) {
    if (!val) return new Uint8Array(0);
    if (val instanceof Uint8Array) return cloneUint8(val);
    if (val instanceof ArrayBuffer) return new Uint8Array(val);
    if (Object.prototype.toString.call(val) === "[object Array]") return new Uint8Array(val);
    if (typeof val === "string") {
      if (val.charAt(0) === "[") {
        try { return new Uint8Array(JSON.parse(val)); } catch (e) {}
      }
      return base64ToBytes(val);
    }
    return new Uint8Array(0);
  }

  function detectVfsSpec(runtime) {
    if (cachedSpec) return cachedSpec;
    var spec = { slash: "\\", casing: "lower", memFormat: "uint8" };
    var src = "";
    try {
      if (typeof global.MreRuntime === "function") {
        src += global.MreRuntime.toString() + "\n";
        for (var k in global.MreRuntime.prototype) {
          if (typeof global.MreRuntime.prototype[k] === "function") {
            var fnStr = global.MreRuntime.prototype[k].toString();
            if (fnStr.indexOf("vfs") !== -1 || fnStr.indexOf("_normPath") !== -1) {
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
    var norm = String(rawKey || "").replace(/\\/g, "/");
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

  function encodeValueForMem(uint8, spec) {
    if (spec.memFormat === "base64") return bytesToBase64(uint8, 0, uint8.length);
    if (spec.memFormat === "array") {
      var arr = [];
      for (var i = 0; i < uint8.length; i++) arr.push(uint8[i]);
      return arr;
    }
    return cloneUint8(uint8);
  }

  function migrateLocalStorageVfs(db, runtime, cb) {
    var filesToMigrate = [];
    var dirsToMigrate = [];
    var lsKeysToRemove = [];

    try {
      if (global.localStorage) {
        for (var i = 0; i < global.localStorage.length; i++) {
          var lk = global.localStorage.key(i);
          if (!lk || lk.indexOf(VFS_PREFIX) !== 0) continue;
          lsKeysToRemove.push(lk);
          if (lk === VFS_DIRS_KEY) {
            try {
              var dArr = JSON.parse(global.localStorage.getItem(lk) || "[]");
              if (Object.prototype.toString.call(dArr) === "[object Array]") {
                for (var d = 0; d < dArr.length; d++) {
                  if (dArr[d]) dirsToMigrate.push(String(dArr[d]));
                }
              }
            } catch (eDir) {}
          } else {
            var rawKey = lk.substring(VFS_PREFIX.length);
            var parsed = parseVfsKey(rawKey);
            var normKey = makeVfsKey(parsed.drive, parsed.folderParts, parsed.name, runtime);
            var bytes = decodeValueToBytes(global.localStorage.getItem(lk));
            filesToMigrate.push({
              key: normKey,
              data: toArrayBufferCopy(bytes),
              size: bytes.length,
              updatedAt: Date.now()
            });
          }
        }
      }
    } catch (eLs) {
      cb(0);
      return;
    }

    if (filesToMigrate.length === 0 && dirsToMigrate.length === 0) {
      cb(0);
      return;
    }

    try {
      var tx = db.transaction([VFS_FILES_STORE, VFS_DIRS_STORE], "readwrite");
      var fStore = tx.objectStore(VFS_FILES_STORE);
      var dStore = tx.objectStore(VFS_DIRS_STORE);
      var fi, di;
      for (fi = 0; fi < filesToMigrate.length; fi++) {
        fStore.put(filesToMigrate[fi]);
      }
      for (di = 0; di < dirsToMigrate.length; di++) {
        dStore.put({ path: dirsToMigrate[di], createdAt: Date.now() });
      }
      tx.oncomplete = function () {
        try {
          for (var r = 0; r < lsKeysToRemove.length; r++) {
            global.localStorage.removeItem(lsKeysToRemove[r]);
          }
        } catch (eRm) {}
        cb(filesToMigrate.length);
      };
      tx.onerror = function () { cb(0); };
    } catch (ex) {
      cb(0);
    }
  }

  function syncToRuntime(runtime) {
    if (!runtime) return;
    if (!runtime.vfs) runtime.vfs = {};
    var spec = detectVfsSpec(runtime);
    for (var k in vfsCache) {
      if (Object.prototype.hasOwnProperty.call(vfsCache, k)) {
        if (!runtime.vfs[k]) {
          runtime.vfs[k] = encodeValueForMem(vfsCache[k], spec);
        }
      }
    }
  }

  function init(runtime, cb) {
    if (vfsReady) {
      syncToRuntime(runtime);
      if (cb) cb(0);
      return;
    }
    if (cb) vfsInitWaiters.push(cb);
    if (vfsInitRunning) return;
    vfsInitRunning = true;

    function finish(migratedCount) {
      vfsReady = true;
      vfsInitRunning = false;
      syncToRuntime(runtime);
      var list = vfsInitWaiters.slice(0);
      vfsInitWaiters = [];
      for (var i = 0; i < list.length; i++) list[i](migratedCount);
    }

    openDb(function (err, db) {
      if (err || !db) {
        finish(0);
        return;
      }
      migrateLocalStorageVfs(db, runtime, function (migratedCount) {
        getAllFromStore(db, VFS_FILES_STORE, function (fErr, fileRows) {
          if (!fErr && fileRows) {
            for (var i = 0; i < fileRows.length; i++) {
              var rec = fileRows[i];
              if (rec && rec.key) {
                vfsCache[rec.key] = decodeValueToBytes(rec.data);
              }
            }
          }
          getAllFromStore(db, VFS_DIRS_STORE, function (dErr, dirRows) {
            if (!dErr && dirRows) {
              var seen = {};
              for (var j = 0; j < vfsDirsCache.length; j++) seen[vfsDirsCache[j]] = true;
              for (var k = 0; k < dirRows.length; k++) {
                var d = dirRows[k];
                if (d && d.path && !seen[d.path]) {
                  seen[d.path] = true;
                  vfsDirsCache.push(d.path);
                }
              }
            }
            finish(migratedCount);
          });
        });
      });
    });
  }

  function ensureReady(runtime, cb) {
    if (vfsReady) {
      syncToRuntime(runtime);
      if (cb) cb();
      return;
    }
    init(runtime, function () {
      if (cb) cb();
    });
  }

  function putVfsFileIdb(key, uint8Bytes, cb) {
    openDb(function (err, db) {
      if (err || !db) { if (cb) cb(err || new Error("IndexedDB unavailable")); return; }
      try {
        var tx = db.transaction([VFS_FILES_STORE], "readwrite");
        var req = tx.objectStore(VFS_FILES_STORE).put({
          key: key,
          data: toArrayBufferCopy(uint8Bytes),
          size: uint8Bytes.length,
          updatedAt: Date.now()
        });
        req.onsuccess = function () { if (cb) cb(null); };
        req.onerror = function (ev) { if (cb) cb(ev.target.error || new Error("IndexedDB write failed")); };
      } catch (ex) {
        if (cb) cb(ex);
      }
    });
  }

  function deleteVfsFileIdb(key, cb) {
    openDb(function (err, db) {
      if (err || !db) { if (cb) cb(err); return; }
      try {
        var tx = db.transaction([VFS_FILES_STORE], "readwrite");
        var req = tx.objectStore(VFS_FILES_STORE)["delete"](key);
        req.onsuccess = function () { if (cb) cb(null); };
        req.onerror = function (ev) { if (cb) cb(ev.target.error); };
      } catch (ex) {
        if (cb) cb(ex);
      }
    });
  }

  function persistRuntimeEntry(rawKey, uint8OrVal, cb) {
    if (!rawKey) { if (cb) cb(null); return; }
    if (!uint8OrVal) {
      delete vfsCache[rawKey];
      deleteVfsFileIdb(rawKey, cb);
      return;
    }
    var bytes = decodeValueToBytes(uint8OrVal);
    vfsCache[rawKey] = bytes;
    putVfsFileIdb(rawKey, bytes, cb);
  }

  function addFolder(drive, parentParts, folderName, cb) {
    var clean = String(folderName || "").replace(/[\\/:*?"<>|]/g, "_").replace(/^\s+|\s+$/g, "");
    if (!clean) { if (cb) cb(false); return false; }
    var pathStr = drive.toUpperCase() + ":/" + parentParts.concat([clean]).join("/");
    if (vfsDirsCache.indexOf(pathStr) === -1) {
      vfsDirsCache.push(pathStr);
      openDb(function (err, db) {
        if (err || !db) { if (cb) cb(false); return; }
        try {
          var tx = db.transaction([VFS_DIRS_STORE], "readwrite");
          var req = tx.objectStore(VFS_DIRS_STORE).put({ path: pathStr, createdAt: Date.now() });
          req.onsuccess = function () { if (cb) cb(true); };
          req.onerror = function () { if (cb) cb(false); };
        } catch (ex) {
          if (cb) cb(false);
        }
      });
    } else if (cb) {
      cb(true);
    }
    return true;
  }

  function addFolderFromPath(rawPath, cb) {
    var norm = String(rawPath || "").replace(/\\/g, "/");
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
    if (cleanSegs.length === 0) return false;
    var name = cleanSegs.pop();
    return addFolder(drive, cleanSegs, name, cb);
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

    for (var k in vfsCache) {
      if (Object.prototype.hasOwnProperty.call(vfsCache, k)) {
        inspectEntry(k, vfsCache[k] ? vfsCache[k].length : 0);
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

    for (var d = 0; d < vfsDirsCache.length; d++) {
      var parts = vfsDirsCache[d].split("/");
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

  function saveFile(drive, folderParts, fileName, uint8Bytes, runtime, cb) {
    var spec = detectVfsSpec(runtime);
    var cleanName = String(fileName || "file.bin").replace(/[\\/:*?"<>|]/g, "_");
    var key = makeVfsKey(drive, folderParts, cleanName, runtime);
    var copy = cloneUint8(uint8Bytes);

    vfsCache[key] = copy;
    if (runtime) {
      if (!runtime.vfs) runtime.vfs = {};
      runtime.vfs[key] = encodeValueForMem(copy, spec);
    }

    putVfsFileIdb(key, copy, function (err) {
      if (cb) {
        if (err) cb({ ok: false, error: "IndexedDB save error for " + cleanName + ": " + (err.message || err) });
        else cb({ ok: true, key: key, name: cleanName });
      }
    });

    return { ok: true, key: key, name: cleanName };
  }

  function readFileBytes(key, runtime) {
    if (vfsCache[key]) return cloneUint8(vfsCache[key]);
    if (runtime && runtime.vfs && runtime.vfs[key]) return decodeValueToBytes(runtime.vfs[key]);
    return new Uint8Array(0);
  }

  function renameFile(oldKey, newName, runtime, cb) {
    var clean = String(newName || "").replace(/[\\/:*?"<>|]/g, "_").replace(/^\s+|\s+$/g, "");
    if (!clean) {
      var bad = { ok: false, error: "Invalid file name" };
      if (cb) cb(bad);
      return bad;
    }
    var parsed = parseVfsKey(oldKey);
    var newKey = makeVfsKey(parsed.drive, parsed.folderParts, clean, runtime);
    if (newKey === oldKey) {
      var same = { ok: true, key: newKey };
      if (cb) cb(same);
      return same;
    }

    var bytes = readFileBytes(oldKey, runtime);
    var spec = detectVfsSpec(runtime);

    vfsCache[newKey] = cloneUint8(bytes);
    delete vfsCache[oldKey];

    if (runtime && runtime.vfs) {
      runtime.vfs[newKey] = encodeValueForMem(bytes, spec);
      delete runtime.vfs[oldKey];
    }

    openDb(function (err, db) {
      if (err || !db) {
        if (cb) cb({ ok: false, error: err ? err.message : "IndexedDB error" });
        return;
      }
      try {
        var tx = db.transaction([VFS_FILES_STORE], "readwrite");
        var store = tx.objectStore(VFS_FILES_STORE);
        store.put({
          key: newKey,
          data: toArrayBufferCopy(bytes),
          size: bytes.length,
          updatedAt: Date.now()
        });
        store["delete"](oldKey);
        tx.oncomplete = function () { if (cb) cb({ ok: true, key: newKey }); };
        tx.onerror = function (ev) { if (cb) cb({ ok: false, error: ev.target.error ? ev.target.error.message : "Rename error" }); };
      } catch (ex) {
        if (cb) cb({ ok: false, error: ex.message });
      }
    });

    return { ok: true, key: newKey };
  }

  function deleteFile(key, runtime, cb) {
    delete vfsCache[key];
    if (runtime && runtime.vfs) {
      delete runtime.vfs[key];
    }
    deleteVfsFileIdb(key, cb);
  }

  function deleteFolder(drive, folderParts, folderName, runtime, cb) {
    var targetDrive = drive.toUpperCase();
    var targetPrefix = folderParts.concat([folderName]).join("/").toLowerCase();

    var keysToDelete = [];
    for (var rawKey in vfsCache) {
      if (Object.prototype.hasOwnProperty.call(vfsCache, rawKey)) {
        var p = parseVfsKey(rawKey);
        var fp = p.folderParts.join("/").toLowerCase();
        if (p.drive === targetDrive && (fp === targetPrefix || fp.indexOf(targetPrefix + "/") === 0)) {
          keysToDelete.push(rawKey);
        }
      }
    }
    if (runtime && runtime.vfs) {
      for (var vk in runtime.vfs) {
        if (Object.prototype.hasOwnProperty.call(runtime.vfs, vk) && !vfsCache[vk]) {
          var pv = parseVfsKey(vk);
          var fpv = pv.folderParts.join("/").toLowerCase();
          if (pv.drive === targetDrive && (fpv === targetPrefix || fpv.indexOf(targetPrefix + "/") === 0)) {
            keysToDelete.push(vk);
          }
        }
      }
    }

    for (var j = 0; j < keysToDelete.length; j++) {
      delete vfsCache[keysToDelete[j]];
      if (runtime && runtime.vfs) delete runtime.vfs[keysToDelete[j]];
    }

    var dirPrefix = (targetDrive + ":/" + targetPrefix).toLowerCase();
    var dirsToDelete = [];
    var kept = [];
    for (var d = 0; d < vfsDirsCache.length; d++) {
      var dl = vfsDirsCache[d].toLowerCase();
      if (dl === dirPrefix || dl.indexOf(dirPrefix + "/") === 0) {
        dirsToDelete.push(vfsDirsCache[d]);
      } else {
        kept.push(vfsDirsCache[d]);
      }
    }
    vfsDirsCache = kept;

    openDb(function (err, db) {
      if (err || !db) { if (cb) cb(); return; }
      try {
        var tx = db.transaction([VFS_FILES_STORE, VFS_DIRS_STORE], "readwrite");
        var fStore = tx.objectStore(VFS_FILES_STORE);
        var dStore = tx.objectStore(VFS_DIRS_STORE);
        for (var a = 0; a < keysToDelete.length; a++) fStore["delete"](keysToDelete[a]);
        for (var b = 0; b < dirsToDelete.length; b++) dStore["delete"](dirsToDelete[b]);
        tx.oncomplete = function () { if (cb) cb(); };
        tx.onerror = function () { if (cb) cb(); };
      } catch (ex) {
        if (cb) cb();
      }
    });
  }

  function clearAll(runtime, cb) {
    var count = 0;
    for (var k in vfsCache) {
      if (Object.prototype.hasOwnProperty.call(vfsCache, k)) count++;
    }
    if (runtime && runtime.vfs) {
      for (var vk in runtime.vfs) {
        if (Object.prototype.hasOwnProperty.call(runtime.vfs, vk) && !vfsCache[vk]) count++;
      }
      runtime.vfs = {};
    }
    vfsCache = {};
    vfsDirsCache = [];

    try {
      if (global.localStorage) {
        var lsKeys = [];
        for (var i = 0; i < global.localStorage.length; i++) {
          var lk = global.localStorage.key(i);
          if (lk && lk.indexOf(VFS_PREFIX) === 0) lsKeys.push(lk);
        }
        for (var j = 0; j < lsKeys.length; j++) global.localStorage.removeItem(lsKeys[j]);
      }
    } catch (eLs) {}

    openDb(function (err, db) {
      if (err || !db) { if (cb) cb(count); return; }
      try {
        var tx = db.transaction([VFS_FILES_STORE, VFS_DIRS_STORE], "readwrite");
        tx.objectStore(VFS_FILES_STORE).clear();
        tx.objectStore(VFS_DIRS_STORE).clear();
        tx.oncomplete = function () { if (cb) cb(count); };
        tx.onerror = function () { if (cb) cb(count); };
      } catch (ex) {
        if (cb) cb(count);
      }
    });

    return count;
  }

  global.VxpStore = {
    installFile: installFile,
    getAll: getAll,
    updateApp: updateApp,
    removeApp: removeApp,
    makeVectorIcon: makeVectorIcon
  };

  global.VfsDrive = {
    init: init,
    ensureReady: ensureReady,
    syncToRuntime: syncToRuntime,
    persistRuntimeEntry: persistRuntimeEntry,
    listDirectory: listDirectory,
    saveFile: saveFile,
    readFileBytes: readFileBytes,
    renameFile: renameFile,
    deleteFile: deleteFile,
    addFolder: addFolder,
    addFolderFromPath: addFolderFromPath,
    deleteFolder: deleteFolder,
    clearAll: clearAll
  };
})(window);