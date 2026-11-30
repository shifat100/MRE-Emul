/* Pure ES5 Memory & MemoryManager (mirrors Memory.cpp) */
function MemoryManager() {
  this.startAdr = 0;
  this.memSize = 0;
  this.freeMemorySize = 0;
  this.protectedSize = 0;
  this.regions = [];
}

MemoryManager.prototype.setup = function (startAdr, size, protectedSize) {
  this.startAdr = startAdr >>> 0;
  this.memSize = size >>> 0;
  this.protectedSize = (protectedSize || 0) >>> 0;
  this.freeMemorySize = this.memSize;
  this.regions = [];
};

MemoryManager.prototype.malloc = function (size, allowProtected, align) {
  size = size >>> 0;
  align = align || 8;
  if (!size) return 0;
  var prot = allowProtected ? 0 : this.protectedSize;
  if (size > this.freeMemorySize - prot) return 0;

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
    newAdr = (this.regions[i].adr + this.regions[i].size) >>> 0;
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

MemoryManager.prototype.realloc = function (addr, size, ram) {
  addr = addr >>> 0;
  size = size >>> 0;
  if (addr === 0) return this.malloc(size, false, 4);
  if (size === 0) {
    this.free(addr);
    return addr;
  }

  var idx = -1;
  for (var i = 0; i < this.regions.length; i++) {
    if (this.regions[i].adr === addr) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return this.malloc(size, false, 4);

  var reg = this.regions[idx];
  if (size <= reg.size) {
    this.freeMemorySize += reg.size - size;
    reg.size = size;
    return reg.adr;
  }

  var allowMax = this.memSize - (reg.adr - this.startAdr);
  if (idx + 1 < this.regions.length) {
    allowMax = this.regions[idx + 1].adr - reg.adr;
  }
  if (allowMax >= size) {
    this.freeMemorySize -= (size - reg.size);
    reg.size = size;
    return reg.adr;
  }

  var oldAdr = reg.adr;
  var oldSize = reg.size;
  var newAdr = this.malloc(size, false, 4);
  if (newAdr === 0) return 0;

  if (ram) {
    ram.u8.set(ram.u8.subarray(oldAdr, oldAdr + oldSize), newAdr);
  }
  this.free(oldAdr);
  return newAdr;
};

MemoryManager.prototype.free = function (addr) {
  addr = addr >>> 0;
  if (addr < this.startAdr + this.protectedSize) return;
  for (var i = 0; i < this.regions.length; i++) {
    if (this.regions[i].adr === addr) {
      this.freeMemorySize += this.regions[i].size;
      this.regions.splice(i, 1);
      return;
    }
  }
};

function EmuMemory(totalSize) {
  this.size = totalSize || (32 * 1024 * 1024);
  this.buffer = new ArrayBuffer(this.size);
  this.u8 = new Uint8Array(this.buffer);
  this.sharedMgr = new MemoryManager();
  /* Reserve first 0x10000 bytes as null/guard region, 10MB shared area */
  this.sharedMgr.setup(0x10000, this.size - 0x10000, 10 * 1024 * 1024);
}

EmuMemory.prototype.r8 = function (addr) {
  addr = addr >>> 0;
  if (addr >= this.size) return 0;
  return this.u8[addr];
};

EmuMemory.prototype.r8s = function (addr) {
  var v = this.r8(addr);
  return (v << 24) >> 24;
};

EmuMemory.prototype.r16 = function (addr) {
  addr = addr >>> 0;
  if (addr + 1 >= this.size) return 0;
  return this.u8[addr] | (this.u8[addr + 1] << 8);
};

EmuMemory.prototype.r16s = function (addr) {
  var v = this.r16(addr);
  return (v << 16) >> 16;
};

EmuMemory.prototype.r32 = function (addr) {
  addr = addr >>> 0;
  if (addr + 3 >= this.size) return 0;
  return (
    this.u8[addr] |
    (this.u8[addr + 1] << 8) |
    (this.u8[addr + 2] << 16) |
    (this.u8[addr + 3] << 24)
  ) >>> 0;
};

EmuMemory.prototype.r32s = function (addr) {
  return this.r32(addr) | 0;
};

EmuMemory.prototype.w8 = function (addr, val) {
  addr = addr >>> 0;
  if (addr < this.size) this.u8[addr] = val & 0xFF;
};

EmuMemory.prototype.w16 = function (addr, val) {
  addr = addr >>> 0;
  if (addr + 1 < this.size) {
    this.u8[addr] = val & 0xFF;
    this.u8[addr + 1] = (val >>> 8) & 0xFF;
  }
};

EmuMemory.prototype.w32 = function (addr, val) {
  addr = addr >>> 0;
  if (addr + 3 < this.size) {
    this.u8[addr] = val & 0xFF;
    this.u8[addr + 1] = (val >>> 8) & 0xFF;
    this.u8[addr + 2] = (val >>> 16) & 0xFF;
    this.u8[addr + 3] = (val >>> 24) & 0xFF;
  }
};

EmuMemory.prototype.memset = function (addr, val, len) {
  addr = addr >>> 0;
  len = len >>> 0;
  var end = Math.min(this.size, addr + len);
  var b = val & 0xFF;
  for (var i = addr; i < end; i++) this.u8[i] = b;
};

EmuMemory.prototype.memcpy = function (dst, src, len) {
  dst = dst >>> 0;
  src = src >>> 0;
  len = len >>> 0;
  if (dst + len <= this.size && src + len <= this.size) {
    this.u8.set(this.u8.subarray(src, src + len), dst);
  }
};

EmuMemory.prototype.writeBytes = function (addr, bytes, offset, len) {
  addr = addr >>> 0;
  offset = offset || 0;
  len = (len === undefined) ? (bytes.length - offset) : len;
  if (addr + len <= this.size) {
    this.u8.set(bytes.subarray(offset, offset + len), addr);
  }
};

EmuMemory.prototype.readCStr = function (addr, maxLen) {
  addr = addr >>> 0;
  if (!addr) return "";
  maxLen = maxLen || 4096;
  var out = [];
  for (var i = 0; i < maxLen && addr + i < this.size; i++) {
    var b = this.u8[addr + i];
    if (b === 0) break;
    out.push(String.fromCharCode(b));
  }
  return out.join("");
};

EmuMemory.prototype.writeCStr = function (addr, str, maxBytes) {
  addr = addr >>> 0;
  if (!addr) return 0;
  var limit = maxBytes ? Math.min(str.length, maxBytes - 1) : str.length;
  for (var i = 0; i < limit; i++) {
    this.w8(addr + i, str.charCodeAt(i) & 0xFF);
  }
  this.w8(addr + limit, 0);
  return limit;
};

EmuMemory.prototype.readWStr = function (addr, maxChars) {
  addr = addr >>> 0;
  if (!addr) return "";
  maxChars = maxChars || 4096;
  var out = [];
  for (var i = 0; i < maxChars && addr + i * 2 + 1 < this.size; i++) {
    var c = this.r16(addr + i * 2);
    if (c === 0) break;
    out.push(String.fromCharCode(c));
  }
  return out.join("");
};

EmuMemory.prototype.writeWStr = function (addr, str, maxChars) {
  addr = addr >>> 0;
  if (!addr) return 0;
  var limit = maxChars ? Math.min(str.length, maxChars - 1) : str.length;
  for (var i = 0; i < limit; i++) {
    this.w16(addr + i * 2, str.charCodeAt(i));
  }
  this.w16(addr + limit * 2, 0);
  return limit;
};

EmuMemory.prototype.sharedMalloc = function (size, allowProtected, align) {
  return this.sharedMgr.malloc(size, allowProtected, align);
};

EmuMemory.prototype.sharedFree = function (addr) {
  this.sharedMgr.free(addr);
};
