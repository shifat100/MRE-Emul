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
    // Try scanning UTF-16LE runs inside tag 0x19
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
        if (tid > 0x100 || tlen > 65536 || cur + 8 + tlen > bytes.length) {
          break;
        }
        cur += 8 + tlen;
        count++;
      }
      if (valid) return off;
    }
    return -1;
  }

  function parseVxpTags(bytes) {
    var info = {
      name: "",
      developer: "",
      version: "",
      resolution: "",
      description: ""
    };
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
    // ELF32 magic: 7F 45 4C 46
    if (bytes.length < 52 || bytes[0] !== 0x7F || bytes[1] !== 0x45 || bytes[2] !== 0x4C || bytes[3] !== 0x46) {
      return { start: 0, end: bytes.length };
    }
    var shoff = readU32LE(bytes, 0x20);
    var shentsize = readU16LE(bytes, 0x2E);
    var shnum = readU16LE(bytes, 0x30);
    var shstrndx = readU16LE(bytes, 0x32);
    if (!shoff || !shentsize || !shnum || shstrndx >= shnum) {
      return { start: 0, end: bytes.length };
    }
    if (shoff + shnum * shentsize > bytes.length) {
      return { start: 0, end: bytes.length };
    }

    var strHdr = shoff + shstrndx * shentsize;
    var strOff = readU32LE(bytes, strHdr + 16);
    var strSize = readU32LE(bytes, strHdr + 20);
    if (strOff + strSize > bytes.length) {
      return { start: 0, end: bytes.length };
    }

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

  function extractEmbeddedIcon(bytes) {
    var range = findVmResRange(bytes);
    var candidates = [];

    function scanRange(start, end) {
      var i;
      for (i = start; i + 16 < end; i++) {
        // PNG signature: 89 50 4E 47 0D 0A 1A 0A
        if (bytes[i] === 0x89 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x4E && bytes[i + 3] === 0x47 &&
            bytes[i + 4] === 0x0D && bytes[i + 5] === 0x0A && bytes[i + 6] === 0x1A && bytes[i + 7] === 0x0A) {
          if (i + 24 < end) {
            var pw = readU32BE(bytes, i + 16);
            var ph = readU32BE(bytes, i + 20);
            var pngEnd = -1;
            var j;
            var limit = Math.min(end - 12, i + 131072);
            for (j = i + 24; j <= limit; j++) {
              if (bytes[j] === 0x49 && bytes[j + 1] === 0x45 && bytes[j + 2] === 0x4E && bytes[j + 3] === 0x44 &&
                  bytes[j + 4] === 0xAE && bytes[j + 5] === 0x42 && bytes[j + 6] === 0x60 && bytes[j + 7] === 0x82) {
                pngEnd = j + 8;
                break;
              }
            }
            if (pngEnd > i && pw >= 12 && pw <= 256 && ph >= 12 && ph <= 256) {
              var score = 10;
              if (hasIconHintBefore(bytes, i)) score += 100;
              if (pw === ph) score += 30;
              if (pw >= 16 && pw <= 96 && ph >= 16 && ph <= 96) score += 40;
              candidates.push({
                score: score,
                mime: "image/png",
                start: i,
                end: pngEnd
              });
              i = pngEnd - 1;
            }
          }
        }
        // GIF87a / GIF89a
        else if (bytes[i] === 0x47 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0x46 && bytes[i + 3] === 0x38 &&
                 (bytes[i + 4] === 0x37 || bytes[i + 4] === 0x39) && bytes[i + 5] === 0x61) {
          var gw = readU16LE(bytes, i + 6);
          var gh = readU16LE(bytes, i + 8);
          if (gw >= 16 && gw <= 128 && gh >= 16 && gh <= 128) {
            var gLimit = Math.min(end, i + 65536);
            var k;
            for (k = i + 14; k < gLimit; k++) {
              if (bytes[k] === 0x3B) {
                // Verify reasonable termination
                var gScore = 5 + (hasIconHintBefore(bytes, i) ? 90 : 0) + (gw === gh ? 25 : 0);
                candidates.push({
                  score: gScore,
                  mime: "image/gif",
                  start: i,
                  end: k + 1
                });
                break;
              }
            }
          }
        }
        // BMP "BM"
        else if (bytes[i] === 0x42 && bytes[i + 1] === 0x4D && i + 54 < end) {
          var bfSize = readU32LE(bytes, i + 2);
          var dibSize = readU32LE(bytes, i + 14);
          var bw = readU32LE(bytes, i + 18);
          var bh = readU32LE(bytes, i + 22);
          var planes = readU16LE(bytes, i + 26);
          if (dibSize >= 40 && planes === 1 && bfSize > 54 && bfSize <= 65536 &&
              i + bfSize <= end && bw >= 16 && bw <= 128 && bh >= 16 && bh <= 128) {
            var bScore = 8 + (hasIconHintBefore(bytes, i) ? 90 : 0) + (bw === bh ? 25 : 0);
            candidates.push({
              score: bScore,
              mime: "image/bmp",
              start: i,
              end: i + bfSize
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

    if (candidates.length === 0) return "";

    candidates.sort(function (a, b) { return b.score - a.score; });
    var best = candidates[0];
    return "data:" + best.mime + ";base64," + bytesToBase64(bytes, best.start, best.end);
  }

  function makeFallbackIcon(appName) {
    var canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 48;
    var ctx = canvas.getContext("2d");

    var hash = 0;
    var i;
    for (i = 0; i < appName.length; i++) {
      hash = ((hash << 5) - hash + appName.charCodeAt(i)) | 0;
    }
    var palettes = [
      ["#3a86ff", "#1a4d9e"],
      ["#2ec4b6", "#136f63"],
      ["#ff9f1c", "#b55d00"],
      ["#8338ec", "#47198f"],
      ["#e63946", "#8c1621"]
    ];
    var pal = palettes[Math.abs(hash) % palettes.length];
    var grad = ctx.createLinearGradient(0, 0, 0, 48);
    grad.addColorStop(0, pal[0]);
    grad.addColorStop(1, pal[1]);

    ctx.fillStyle = grad;
    ctx.fillRect(2, 2, 44, 44);
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 2;
    ctx.strokeRect(3, 3, 42, 42);

    var clean = appName.replace(/[^A-Za-z0-9]/g, "");
    var letters = (clean.length >= 2 ? clean.substring(0, 2) : appName.substring(0, 2) || "VX").toUpperCase();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 18px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(letters, 24, 25);

    try {
      return canvas.toDataURL("image/png");
    } catch (e) {
      return "";
    }
  }

  function computeAppId(bytes, fileName) {
    var h = 2166136261;
    var step = Math.max(1, Math.floor(bytes.length / 2048));
    var i;
    for (i = 0; i < bytes.length; i += step) {
      h ^= bytes[i];
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return "vxp_" + bytes.length + "_" + h.toString(16) + "_" + (fileName || "app").replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  function cleanFileName(fileName) {
    return (fileName || "MRE Application").replace(/\.vxp$/i, "");
  }

  function inspectVxp(bytes, fileName) {
    var tags = parseVxpTags(bytes);
    var originalName = tags.name || cleanFileName(fileName);
    var icon = extractEmbeddedIcon(bytes);
    if (!icon) icon = makeFallbackIcon(originalName);

    return {
      id: computeAppId(bytes, fileName),
      fileName: fileName || (originalName + ".vxp"),
      name: originalName,
      developer: tags.developer || "",
      version: tags.version || "",
      resolution: tags.resolution || "240x320",
      description: tags.description || "",
      iconDataUrl: icon,
      size: bytes.length
    };
  }

  var dbInstance = null;

  function openDb(cb) {
    if (dbInstance) { cb(null, dbInstance); return; }
    var idb = global.indexedDB || global.mozIndexedDB || global.webkitIndexedDB;
    if (!idb) {
      cb(new Error("IndexedDB not supported"), null);
      return;
    }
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
    openDb(function (err, db) {
      if (err) { cb(err, null); return; }
      var meta = inspectVxp(uint8Bytes, fileName);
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
            if (cur) {
              list.push(cur.value);
              cur["continue"]();
            } else {
              cb(null, list);
            }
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

  global.VxpStore = {
    inspectVxp: inspectVxp,
    installFile: installFile,
    getAll: getAll,
    updateApp: updateApp,
    removeApp: removeApp
  };
})(window);
