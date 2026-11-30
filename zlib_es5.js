/* Pure ES5 Zlib / Deflate Inflate for compressed ADS VXPs */
(function (global) {
  var LEN_BASE = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
  ];
  var LEN_EXTRA = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
  ];
  var DIST_BASE = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577
  ];
  var DIST_EXTRA = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
  ];
  var CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function buildTree(lengths, numSyms) {
    var blCount = [];
    var nextCode = [];
    var maxBits = 0;
    var i;
    for (i = 0; i <= 15; i++) blCount[i] = 0;
    for (i = 0; i < numSyms; i++) {
      var l = lengths[i] || 0;
      if (l > 0) {
        blCount[l]++;
        if (l > maxBits) maxBits = l;
      }
    }
    var code = 0;
    blCount[0] = 0;
    for (var bits = 1; bits <= maxBits; bits++) {
      code = (code + blCount[bits - 1]) << 1;
      nextCode[bits] = code;
    }
    var table = {};
    for (var n = 0; n < numSyms; n++) {
      var len = lengths[n] || 0;
      if (len !== 0) {
        var c = nextCode[len]++;
        table[(len << 16) | c] = n;
      }
    }
    return { table: table, maxBits: maxBits };
  }

  var fixedLitTree = null;
  var fixedDistTree = null;
  function getFixedTrees() {
    if (fixedLitTree) return;
    var ll = [], dl = [], i;
    for (i = 0; i <= 143; i++) ll[i] = 8;
    for (i = 144; i <= 255; i++) ll[i] = 9;
    for (i = 256; i <= 279; i++) ll[i] = 7;
    for (i = 280; i <= 287; i++) ll[i] = 8;
    for (i = 0; i < 32; i++) dl[i] = 5;
    fixedLitTree = buildTree(ll, 288);
    fixedDistTree = buildTree(dl, 32);
  }

  function es5ZlibInflate(src) {
    if (!src || src.length < 6) throw new Error("Invalid zlib stream");
    var cmf = src[0], flg = src[1];
    if ((cmf & 0x0F) !== 8 || ((cmf * 256 + flg) % 31) !== 0) {
      throw new Error("Unsupported zlib header");
    }
    var pos = (flg & 0x20) ? 6 : 2;
    var bitBuf = 0, bitCnt = 0;

    function needBits(n) {
      while (bitCnt < n) {
        if (pos >= src.length) throw new Error("Unexpected EOF in zlib");
        bitBuf |= (src[pos++] << bitCnt);
        bitCnt += 8;
      }
    }
    function readBits(n) {
      if (n === 0) return 0;
      needBits(n);
      var v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return v;
    }
    function decodeSym(tree) {
      var code = 0;
      for (var len = 1; len <= tree.maxBits; len++) {
        code = (code << 1) | readBits(1);
        var key = (len << 16) | code;
        if (tree.table[key] !== undefined) return tree.table[key];
      }
      throw new Error("Invalid Huffman code");
    }

    var out = new Uint8Array(Math.max(256, src.length * 3));
    var outPos = 0;
    function ensureCap(extra) {
      if (outPos + extra <= out.length) return;
      var next = new Uint8Array(Math.max(out.length * 2, outPos + extra));
      next.set(out.subarray(0, outPos));
      out = next;
    }

    var bfinal = 0;
    do {
      bfinal = readBits(1);
      var btype = readBits(2);
      if (btype === 0) {
        bitBuf = 0; bitCnt = 0;
        var len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        ensureCap(len);
        out.set(src.subarray(pos, pos + len), outPos);
        pos += len;
        outPos += len;
      } else if (btype === 1 || btype === 2) {
        var litTree, distTree;
        if (btype === 1) {
          getFixedTrees();
          litTree = fixedLitTree;
          distTree = fixedDistTree;
        } else {
          var hlit = readBits(5) + 257;
          var hdist = readBits(5) + 1;
          var hclen = readBits(4) + 4;
          var clLens = [];
          var i;
          for (i = 0; i < 19; i++) clLens[i] = 0;
          for (i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = readBits(3);
          var clTree = buildTree(clLens, 19);
          var allLens = [];
          var total = hlit + hdist;
          while (allLens.length < total) {
            var sym = decodeSym(clTree);
            if (sym < 16) {
              allLens.push(sym);
            } else {
              var rep = 0, val = 0;
              if (sym === 16) { rep = 3 + readBits(2); val = allLens[allLens.length - 1]; }
              else if (sym === 17) { rep = 3 + readBits(3); val = 0; }
              else { rep = 11 + readBits(7); val = 0; }
              while (rep-- > 0) allLens.push(val);
            }
          }
          litTree = buildTree(allLens.slice(0, hlit), hlit);
          distTree = buildTree(allLens.slice(hlit, total), hdist);
        }

        while (true) {
          var s = decodeSym(litTree);
          if (s < 256) {
            ensureCap(1);
            out[outPos++] = s;
          } else if (s === 256) {
            break;
          } else {
            var li = s - 257;
            var matchLen = LEN_BASE[li] + readBits(LEN_EXTRA[li]);
            var di = decodeSym(distTree);
            var dist = DIST_BASE[di] + readBits(DIST_EXTRA[di]);
            ensureCap(matchLen);
            for (var m = 0; m < matchLen; m++) {
              out[outPos] = out[outPos - dist];
              outPos++;
            }
          }
        }
      } else {
        throw new Error("Invalid deflate block type");
      }
    } while (!bfinal);

    return out.subarray(0, outPos);
  }

  /* Hook automatically into loader.js */
  if (typeof global.pako === "undefined") {
    global.pako = { inflate: es5ZlibInflate };
  }
})(window);