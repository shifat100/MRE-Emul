/* Pure ES5 VXP Tags, Resources & ELF/ADS Loader (mirrors Tags.cpp, Resources.cpp, ArmApp.cpp) */
function readU16(bytes, off) {
  return bytes[off] | (bytes[off + 1] << 8);
}
function readU32(bytes, off) {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}
function readCStr(bytes, off) {
  var out = [];
  for (var i = off; i < bytes.length && bytes[i] !== 0; i++) {
    out.push(String.fromCharCode(bytes[i]));
  }
  return out.join("");
}
function decodeUCS2Bytes(bytes) {
  var out = [];
  for (var i = 0; i + 1 < bytes.length; i += 2) {
    var c = bytes[i] | (bytes[i + 1] << 8);
    if (c === 0) break;
    out.push(String.fromCharCode(c));
  }
  return out.join("");
}
function decodeAsciiBytes(bytes) {
  var out = [];
  for (var i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) break;
    out.push(String.fromCharCode(bytes[i]));
  }
  return out.join("");
}

function VxpTags() {
  this.rawTags = {};
  this.tagsOffset = 0;
}

VxpTags.prototype.load = function (bytes) {
  this.rawTags = {};
  var fileSize = bytes.length;
  if (fileSize < 12) return false;
  this.tagsOffset = readU32(bytes, fileSize - 12);
  var pos = this.tagsOffset;
  var id = 0;
  do {
    if (pos + 8 >= fileSize) return false;
    id = readU32(bytes, pos);
    var tagSize = readU32(bytes, pos + 4);
    pos += 8;
    if (pos + tagSize >= fileSize) return false;
    this.rawTags[id] = bytes.subarray(pos, pos + tagSize);
    pos += tagSize;
  } while (id !== 0);
  return true;
};

VxpTags.prototype.readU32 = function (id) {
  var t = this.rawTags[id];
  if (t && t.length === 4) return readU32(t, 0);
  return 0;
};

VxpTags.prototype.isAds = function () {
  if (!this.rawTags[MRE_CONST.VM_CE_INFO_FILE_TYPE]) return false;
  var t = this.readU32(MRE_CONST.VM_CE_INFO_FILE_TYPE);
  return t === 0 || t === 1 || t === 5;
};

VxpTags.prototype.isVreAds = function () {
  if (!this.rawTags[MRE_CONST.VM_CE_INFO_COMPILER]) return false;
  return this.readU32(MRE_CONST.VM_CE_INFO_COMPILER) === 1;
};

VxpTags.prototype.isZipped = function () {
  return this.readU32(MRE_CONST.VM_CE_INFO_RO_RW_ZIP) !== 0;
};

VxpTags.prototype.isTagsUcs2 = function () {
  return this.readU32(MRE_CONST.VM_CE_INFO_CHARSET) !== 0;
};

VxpTags.prototype.getRam = function () {
  return this.readU32(MRE_CONST.VM_CE_INFO_MEM_REQ);
};

VxpTags.prototype.getAppName = function () {
  var ucs2 = this.isTagsUcs2();
  var t = this.rawTags[MRE_CONST.VM_CE_INFO_NAME];
  if (t) return ucs2 ? decodeUCS2Bytes(t) : decodeAsciiBytes(t);
  return "MRE App";
};

function AppResources() {
  this.fileBytes = null;
  this.vmResOffset = 0;
  this.vmResSize = 0;
  this.localOffsets = false;
  this.resMap = {};
  this.res2Map = {};
  this.res2Strings = 0;
  this.res2StringsMap = {};
  this.allocatedResMap = {};
  this.resProvider = 0;
}

AppResources.prototype.scan = function () {
  var bytes = this.fileBytes;
  var pos = this.vmResOffset;
  while (pos < this.vmResOffset + this.vmResSize) {
    if (bytes[pos] === 0) break;
    var name = readCStr(bytes, pos);
    pos += name.length + 1;
    var resOffset = readU32(bytes, pos); pos += 4;
    var resSize = readU32(bytes, pos); pos += 4;
    if (this.localOffsets) resOffset += this.vmResOffset;
    if (resOffset + resSize > bytes.length) break;
    this.resMap[name.toLowerCase()] = { offset: resOffset, size: resSize };
    if (name === "mre-2.0") {
      this.scanMre2(resOffset, resSize);
    }
  }
};

AppResources.prototype.scanMre2 = function (offset, size) {
  var bytes = this.fileBytes;
  var pos = offset;
  while (pos < offset + size) {
    var id = readU32(bytes, pos);
    pos += 4;
    if (id === 0xFFFFFFFF) break;
    var resOffset = readU32(bytes, pos);
    pos += 4;
    var resNextOffset = readU32(bytes, pos + 4);
    var resSize = resNextOffset - resOffset;
    if (this.localOffsets) {
      resOffset += this.vmResOffset;
      resNextOffset += this.vmResOffset;
    }
    if (resOffset > resNextOffset) break;
    this.res2Map[id] = { offset: resOffset, size: resSize };
  }
};

function loadVxpApp(fileBytes, filename, mem, logFn) {
  if (fileBytes.length < 10) throw new Error("VXP too small");
  var isElf = (fileBytes[1] === 0x45 && fileBytes[2] === 0x4C && fileBytes[3] === 0x46);
  var isZlib = (fileBytes[0] === 0x78);
  if (!isElf && !isZlib) throw new Error("Unsupported VXP format (not ELF or compressed ADS)");

  var tags = new VxpTags();
  if (!tags.load(fileBytes)) throw new Error("Failed to parse VXP tags");

  var isAds = tags.isAds() || tags.isVreAds();
  var isZipped = tags.isZipped();
  var memSize = Math.max(1024 * 1024, tags.getRam() * 1024);
  var memLoc = mem.sharedMalloc(memSize, true, 0x100000);
  if (!memLoc) throw new Error("Out of shared RAM");
  mem.memset(memLoc, 0, memSize);

  var resources = new AppResources();
  resources.fileBytes = fileBytes;

  var entryPoint = 0;
  var segmentsSize = 0;
  var rwSize = 0;
  var ziSize = 0;

  if (!isZipped) {
    if (!isElf) throw new Error("Expected ELF header");
    var eEntry = readU32(fileBytes, 24);
    var ePhoff = readU32(fileBytes, 28);
    var eShoff = readU32(fileBytes, 32);
    var ePhentsize = readU16(fileBytes, 42);
    var ePhnum = readU16(fileBytes, 44);
    var eShentsize = readU16(fileBytes, 46);
    var eShnum = readU16(fileBytes, 48);
    var eShstrndx = readU16(fileBytes, 50);

    var shstrOff = readU32(fileBytes, eShoff + eShstrndx * eShentsize + 16);
    function secName(idx) {
      var noff = readU32(fileBytes, eShoff + idx * eShentsize);
      return readCStr(fileBytes, shstrOff + noff);
    }

    var i;
    if (isAds) {
      var curOff = 0x8000;
      var erRoVaddr = 0;
      for (i = 0; i < eShnum; i++) {
        var sBase = eShoff + i * eShentsize;
        var sName = secName(i);
        var sAddr = readU32(fileBytes, sBase + 12);
        var sOff = readU32(fileBytes, sBase + 16);
        var sSize = readU32(fileBytes, sBase + 20);
        if (sName === "ER_ZI" || sName === ".bss") ziSize = sSize;
        if (sName === "ER_RO" || sName === "ER_RW") {
          mem.writeBytes((memLoc + curOff) >>> 0, fileBytes, sOff, sSize);
          curOff += sSize;
          if (sName === "ER_RO") erRoVaddr = sAddr;
          if (sName === "ER_RW") rwSize = sSize;
        }
      }
      entryPoint = (memLoc + 0x8000 + (eEntry - erRoVaddr)) >>> 0;
      segmentsSize = curOff;
    } else {
      entryPoint = (memLoc + eEntry) >>> 0;
      for (i = 0; i < ePhnum; i++) {
        var pBase = ePhoff + i * ePhentsize;
        var pOff = readU32(fileBytes, pBase + 4);
        var pVaddr = readU32(fileBytes, pBase + 8);
        var pFilesz = readU32(fileBytes, pBase + 16);
        var pMemsz = readU32(fileBytes, pBase + 20);
        if (pVaddr + pMemsz > memSize) throw new Error("ELF segment exceeds RAM");
        if (pFilesz > 0) mem.writeBytes((memLoc + pVaddr) >>> 0, fileBytes, pOff, pFilesz);
        if (pVaddr + pMemsz > segmentsSize) segmentsSize = pVaddr + pMemsz;
      }
      for (i = 0; i < eShnum; i++) {
        var sb = eShoff + i * eShentsize;
        var sn = secName(i);
        var so = readU32(fileBytes, sb + 16);
        var ss = readU32(fileBytes, sb + 20);
        if (sn === ".rel.dyn" || sn === ".rel.plt") {
          for (var r = 0; r < ss; r += 8) {
            var rOff = readU32(fileBytes, so + r);
            var rInfo = readU32(fileBytes, so + r + 4);
            var rType = rInfo & 0xFF;
            var target = (memLoc + rOff) >>> 0;
            if (rType === 0x17) mem.w32(target, (mem.r32(target) + memLoc) >>> 0);
            else if (rType === 0x02 || rType === 0x16) mem.w32(target, 0);
          }
        }
      }
    }

    for (i = 0; i < eShnum; i++) {
      var sb2 = eShoff + i * eShentsize;
      if (secName(i) === ".vm_res") {
        resources.vmResOffset = readU32(fileBytes, sb2 + 16);
        resources.vmResSize = readU32(fileBytes, sb2 + 20);
      }
    }
  } else {
    if (typeof window.pako === "undefined" || !window.pako.inflate) {
      throw new Error("Compressed ADS VXP requires ES5 pako_inflate.min.js");
    }
    resources.localOffsets = true;
    var infoSize = readU32(fileBytes, tags.tagsOffset - 4);
    if (infoSize !== 36) throw new Error("Invalid compress_ads_elf_info size");
    var infoOff = tags.tagsOffset - 4 - infoSize;
    var roOff = readU32(fileBytes, infoOff);
    var roSz = readU32(fileBytes, infoOff + 4);
    var orgRoSz = readU32(fileBytes, infoOff + 8);
    var rwOff = readU32(fileBytes, infoOff + 12);
    var rwSz = readU32(fileBytes, infoOff + 16);
    var orgRwSz = readU32(fileBytes, infoOff + 20);
    ziSize = readU32(fileBytes, infoOff + 24);
    resources.vmResOffset = readU32(fileBytes, infoOff + 28);
    resources.vmResSize = readU32(fileBytes, infoOff + 32);

    var roBuf = window.pako.inflate(fileBytes.subarray(roOff, roOff + roSz));
    var rwBuf = window.pako.inflate(fileBytes.subarray(rwOff, rwOff + rwSz));
    mem.writeBytes(memLoc, roBuf, 0, roBuf.length);
    mem.writeBytes((memLoc + orgRoSz) >>> 0, rwBuf, 0, rwBuf.length);
    segmentsSize = orgRoSz + orgRwSz;
    rwSize = orgRwSz;
    entryPoint = memLoc >>> 0;
  }

  var reserved = segmentsSize;
  if (isAds) reserved += 0x80 + rwSize + ziSize + 2048;
  reserved = (reserved + 7) & ~7;

  var appMem = new MemoryManager();
  appMem.setup(memLoc, memSize, reserved);
  appMem.malloc(reserved, true);

  if (resources.vmResSize > 0) resources.scan();

  logFn("Loaded " + tags.getAppName() + " (" + filename + "), mem=" + Math.round(memSize / 1024) + "KB, ads=" + isAds);

  return {
    name: tags.getAppName(),
    path: "e:\\mre\\" + filename,
    memLocation: memLoc,
    memSize: memSize,
    segmentsSize: segmentsSize,
    entryPoint: entryPoint,
    isAds: isAds,
    rwSize: rwSize,
    ziSize: ziSize,
    tags: tags,
    resources: resources,
    appMemory: appMem,
    sysevt: 0,
    msgProc: 0,
    keyHandler: 0,
    penHandler: 0,
    layers: [],
    activeLayer: 0,
    clip: { left: 0, top: 0, right: MRE_CONST.SCREEN_WIDTH, bottom: MRE_CONST.SCREEN_HEIGHT, flag: 0 },
    globalColor565: 0xFFFF,
    files: {},
    nextFd: 1,
    findHandles: {},
    nextFind: 1,
    timers: {},
    nextTimerId: 1,
    closing: false
  };
}
