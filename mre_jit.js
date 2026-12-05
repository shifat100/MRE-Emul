/* Pure ES5 ARM + Thumb Basic-Block JIT / Dynarec for MREmu */
(function (global) {
  var imulFast = Math.imul || function (a, b) {
    var ah = (a >>> 16) & 0xFFFF, al = a & 0xFFFF;
    var bh = (b >>> 16) & 0xFFFF, bl = b & 0xFFFF;
    return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0)) | 0;
  };

  function condExpr(cond) {
    switch (cond) {
      case 0:  return "Z===1";
      case 1:  return "Z===0";
      case 2:  return "C===1";
      case 3:  return "C===0";
      case 4:  return "N===1";
      case 5:  return "N===0";
      case 6:  return "V===1";
      case 7:  return "V===0";
      case 8:  return "(C===1&&Z===0)";
      case 9:  return "(C===0||Z===1)";
      case 10: return "N===V";
      case 11: return "N!==V";
      case 12: return "(Z===0&&N===V)";
      case 13: return "(Z===1||N!==V)";
      default: return "true";
    }
  }

  function emitMemR32(addrExp) {
    return "(((" + addrExp + ")&3)===0&&(" + addrExp + ")+3<msz?u32[(" + addrExp + ")>>>2]:mem.r32(" + addrExp + "))";
  }
  function emitMemW32(addrExp, valExp) {
    return "if(((" + addrExp + ")&3)===0&&(" + addrExp + ")+3<msz)u32[(" + addrExp + ")>>>2]=" + valExp + ";else mem.w32(" + addrExp + "," + valExp + ");";
  }
  function emitMemR16(addrExp) {
    return "(((" + addrExp + ")&1)===0&&(" + addrExp + ")+1<msz?u16[(" + addrExp + ")>>>1]:mem.r16(" + addrExp + "))";
  }
  function emitMemW16(addrExp, valExp) {
    return "if(((" + addrExp + ")&1)===0&&(" + addrExp + ")+1<msz)u16[(" + addrExp + ")>>>1]=" + valExp + ";else mem.w16(" + addrExp + "," + valExp + ");";
  }
  function emitMemR8(addrExp) {
    return "((" + addrExp + ")<msz?u8[" + addrExp + "]:0)";
  }
  function emitMemW8(addrExp, valExp) {
    return "if((" + addrExp + ")<msz)u8[" + addrExp + "]=(" + valExp + ")&255;";
  }

  function emitAddFlags(aExp, bExp, dstCode) {
    return "ua=(" + aExp + ")>>>0;ub=(" + bExp + ")>>>0;s=ua+ub;t=s>>>0;N=(t>>>31)&1;Z=t===0?1:0;C=s>=4294967296?1:0;V=((~(ua^ub)&(ua^t))>>>31)&1;" + dstCode;
  }
  function emitSubFlags(aExp, bExp, dstCode) {
    return "ua=(" + aExp + ")>>>0;ub=(" + bExp + ")>>>0;t=(ua-ub)>>>0;N=(t>>>31)&1;Z=t===0?1:0;C=ua>=ub?1:0;V=(((ua^ub)&(ua^t))>>>31)&1;" + dstCode;
  }
  function emitNZ(valExp) {
    return "t=(" + valExp + ")>>>0;N=(t>>>31)&1;Z=t===0?1:0;";
  }

  function compileThumbBlock(cpu, startPC) {
    var mem = cpu.mem, msz = mem.size;
    var lines = [];
    var pc = startPC >>> 0;
    var count = 0;
    var selfLoopCond = null;
    var fallthroughPC = pc;

    while (count < 64 && pc + 1 < msz) {
      var insn = mem.r16(pc);
      if (insn === 0xE7FE) break;
      var top5 = (insn >>> 11) & 0x1F;
      var top6 = (insn >>> 10) & 0x3F;
      var nextPC = (pc + 2) >>> 0;
      var rd, rn, rs, imm, off;

      if (top5 <= 2) {
        imm = (insn >>> 6) & 0x1F; rs = (insn >>> 3) & 7; rd = insn & 7;
        if (top5 === 0) {
          if (imm === 0) lines.push(emitNZ("r[" + rs + "]") + "r[" + rd + "]=t;");
          else lines.push("ua=r[" + rs + "]>>>0;C=(ua>>>" + (32 - imm) + ")&1;" + emitNZ("ua<<" + imm) + "r[" + rd + "]=t;");
        } else if (top5 === 1) {
          if (imm === 0) lines.push("C=(r[" + rs + "]>>>31)&1;N=0;Z=1;r[" + rd + "]=0;");
          else lines.push("ua=r[" + rs + "]>>>0;C=(ua>>>" + (imm - 1) + ")&1;" + emitNZ("ua>>>" + imm) + "r[" + rd + "]=t;");
        } else {
          if (imm === 0) lines.push("C=(r[" + rs + "]>>>31)&1;t=C?4294967295:0;N=C;Z=C^1;r[" + rd + "]=t;");
          else lines.push("ua=r[" + rs + "]|0;C=(ua>>" + (imm - 1) + ")&1;" + emitNZ("ua>>" + imm) + "r[" + rd + "]=t;");
        }
      } else if (top5 === 3) {
        var f2Op = (insn >>> 9) & 1, f2I = (insn >>> 10) & 1;
        rn = (insn >>> 6) & 7; rs = (insn >>> 3) & 7; rd = insn & 7;
        var rhs = f2I ? String(rn) : ("r[" + rn + "]");
        lines.push(f2Op ? emitSubFlags("r[" + rs + "]", rhs, "r[" + rd + "]=t;") : emitAddFlags("r[" + rs + "]", rhs, "r[" + rd + "]=t;"));
      } else if (top5 >= 4 && top5 <= 7) {
        var f3Op = (insn >>> 11) & 3; rd = (insn >>> 8) & 7; imm = insn & 0xFF;
        if (f3Op === 0) lines.push("r[" + rd + "]=" + imm + ";N=0;Z=" + (imm === 0 ? 1 : 0) + ";");
        else if (f3Op === 1) lines.push(emitSubFlags("r[" + rd + "]", imm, ""));
        else if (f3Op === 2) lines.push(emitAddFlags("r[" + rd + "]", imm, "r[" + rd + "]=t;"));
        else lines.push(emitSubFlags("r[" + rd + "]", imm, "r[" + rd + "]=t;"));
      } else if (top6 === 16) {
        var aluOp = (insn >>> 6) & 0xF; rs = (insn >>> 3) & 7; rd = insn & 7;
        var ra = "r[" + rd + "]", rb = "r[" + rs + "]";
        if (aluOp === 0) lines.push(emitNZ(ra + "&" + rb) + ra + "=t;");
        else if (aluOp === 1) lines.push(emitNZ(ra + "^" + rb) + ra + "=t;");
        else if (aluOp === 8) lines.push(emitNZ(ra + "&" + rb));
        else if (aluOp === 9) lines.push(emitSubFlags("0", rb, ra + "=t;"));
        else if (aluOp === 10) lines.push(emitSubFlags(ra, rb, ""));
        else if (aluOp === 11) lines.push(emitAddFlags(ra, rb, ""));
        else if (aluOp === 12) lines.push(emitNZ(ra + "|" + rb) + ra + "=t;");
        else if (aluOp === 13) lines.push(emitNZ("imul(" + ra + "|0," + rb + "|0)") + ra + "=t;");
        else if (aluOp === 14) lines.push(emitNZ(ra + "&(~" + rb + ")") + ra + "=t;");
        else if (aluOp === 15) lines.push(emitNZ("~" + rb) + ra + "=t;");
        else {
          lines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepThumb(" + pc + "," + insn + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;");
        }
      } else if (top6 === 17) {
        var f5Op = (insn >>> 8) & 3, h1 = (insn >>> 7) & 1, h2 = (insn >>> 6) & 1;
        rs = ((insn >>> 3) & 7) | (h2 << 3); rd = (insn & 7) | (h1 << 3);
        var srcE = (rs === 15) ? String((pc + 4) >>> 0) : ("r[" + rs + "]");
        if (f5Op === 3) {
lines.push("t=" + srcE + ";");
if (h1) lines.push("r[14]=" + ((nextPC | 1) >>> 0) + ";");
lines.push("cpu.writePC(t,true);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
          
          if (h1) lines.push("r[14]=" + ((nextPC | 1) >>> 0) + ";");
          lines.push("cpu.writePC(" + srcE + ",true);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
          count++; fallthroughPC = null; break;
        } else if (f5Op === 0) {
          var dstE = (rd === 15) ? String((pc + 4) >>> 0) : ("r[" + rd + "]");
          if (rd === 15) {
            lines.push("cpu.writePC((" + dstE + "+" + srcE + ")>>>0,false);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
            count++; fallthroughPC = null; break;
          }
          lines.push("r[" + rd + "]=(" + dstE + "+" + srcE + ")>>>0;");
        } else if (f5Op === 1) {
          var cmpA = (rd === 15) ? String((pc + 4) >>> 0) : ("r[" + rd + "]");
          lines.push(emitSubFlags(cmpA, srcE, ""));
        } else {
          if (rd === 15) {
            lines.push("cpu.writePC(" + srcE + ",false);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
            count++; fallthroughPC = null; break;
          }
          lines.push("r[" + rd + "]=" + srcE + ";");
        }
      } else if (top5 === 9) {
        var cAddr = (((pc + 4) & ~3) + ((insn & 0xFF) << 2)) >>> 0;
        lines.push("r[" + ((insn >>> 8) & 7) + "]=" + emitMemR32(cAddr) + ";");
      } else if (top5 === 10 || top5 === 11) {
        var addrE = "(r[" + ((insn >>> 3) & 7) + "]+r[" + ((insn >>> 6) & 7) + "])>>>0";
        rd = insn & 7;
        lines.push("a=" + addrE + ";");
        if (((insn >>> 9) & 1) === 0) {
          var f7L = (insn >>> 11) & 1, f7B = (insn >>> 10) & 1;
          if (f7L) lines.push("r[" + rd + "]=" + (f7B ? emitMemR8("a") : emitMemR32("a")) + ";");
          else lines.push(f7B ? emitMemW8("a", "r[" + rd + "]") : emitMemW32("a", "r[" + rd + "]"));
        } else {
          var f8HS = (insn >>> 10) & 3;
          if (f8HS === 0) lines.push(emitMemW16("a", "r[" + rd + "]"));
          else if (f8HS === 1) lines.push("r[" + rd + "]=mem.r8s(a)>>>0;");
          else if (f8HS === 2) lines.push("r[" + rd + "]=" + emitMemR16("a") + ";");
          else lines.push("r[" + rd + "]=mem.r16s(a)>>>0;");
        }
      } else if (top5 >= 12 && top5 <= 15) {
        var f9B = (insn >>> 12) & 1, f9L = (insn >>> 11) & 1;
        imm = (insn >>> 6) & 0x1F; rd = insn & 7;
        var off9 = f9B ? imm : (imm << 2);
        lines.push("a=(r[" + ((insn >>> 3) & 7) + "]+" + off9 + ")>>>0;");
        if (f9L) lines.push("r[" + rd + "]=" + (f9B ? emitMemR8("a") : emitMemR32("a")) + ";");
        else lines.push(f9B ? emitMemW8("a", "r[" + rd + "]") : emitMemW32("a", "r[" + rd + "]"));
      } else if (top5 === 16 || top5 === 17) {
        lines.push("a=(r[" + ((insn >>> 3) & 7) + "]+" + (((insn >>> 6) & 0x1F) << 1) + ")>>>0;");
        rd = insn & 7;
        if ((insn >>> 11) & 1) lines.push("r[" + rd + "]=" + emitMemR16("a") + ";");
        else lines.push(emitMemW16("a", "r[" + rd + "]"));
      } else if (top5 === 18 || top5 === 19) {
        lines.push("a=(r[13]+" + ((insn & 0xFF) << 2) + ")>>>0;");
        rd = (insn >>> 8) & 7;
        if ((insn >>> 11) & 1) lines.push("r[" + rd + "]=" + emitMemR32("a") + ";");
        else lines.push(emitMemW32("a", "r[" + rd + "]"));
      } else if (top5 === 20 || top5 === 21) {
        imm = (insn & 0xFF) << 2;
        if ((insn >>> 11) & 1) lines.push("r[" + ((insn >>> 8) & 7) + "]=(r[13]+" + imm + ")>>>0;");
        else lines.push("r[" + ((insn >>> 8) & 7) + "]=" + ((((pc + 4) & ~3) + imm) >>> 0) + ";");
      } else if ((top5 === 22 || top5 === 23) && ((insn >>> 8) & 0xF) === 0) {
        imm = (insn & 0x7F) << 2;
        lines.push("r[13]=(r[13]" + (((insn >>> 7) & 1) ? "-" : "+") + imm + ")>>>0;");
      } else if ((top5 === 22 || top5 === 23) && (insn & 0x0600) === 0x0400) {
        var f14L = (insn >>> 11) & 1, f14R = (insn >>> 8) & 1, rl = insn & 0xFF, bi;
        lines.push("a=r[13]>>>0;");
        if (!f14L) {
          if (f14R) lines.push("a=(a-4)>>>0;" + emitMemW32("a", "r[14]"));
          for (bi = 7; bi >= 0; bi--) if ((rl >>> bi) & 1) lines.push("a=(a-4)>>>0;" + emitMemW32("a", "r[" + bi + "]"));
          lines.push("r[13]=a;");
        } else {
          for (bi = 0; bi < 8; bi++) if ((rl >>> bi) & 1) lines.push("r[" + bi + "]=" + emitMemR32("a") + ";a=(a+4)>>>0;");
          if (f14R) {
            lines.push("t=" + emitMemR32("a") + ";r[13]=(a+4)>>>0;cpu.writePC(t,true);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
            count++; fallthroughPC = null; break;
          }
          lines.push("r[13]=a;");
        }
      } else if (top5 === 24 || top5 === 25) {
        var f15L = (insn >>> 11) & 1, f15Rb = (insn >>> 8) & 7, rl15 = insn & 0xFF, bi2;
        lines.push("a=r[" + f15Rb + "]>>>0;");
        for (bi2 = 0; bi2 < 8; bi2++) if ((rl15 >>> bi2) & 1) {
          if (f15L) lines.push("r[" + bi2 + "]=" + emitMemR32("a") + ";a=(a+4)>>>0;");
          else lines.push(emitMemW32("a", "r[" + bi2 + "]") + "a=(a+4)>>>0;");
        }
        if (!(f15L && ((rl15 >>> f15Rb) & 1))) lines.push("r[" + f15Rb + "]=a;");
      } else if (top5 === 26 || top5 === 27) {
        var cond = (insn >>> 8) & 0xF;
        if (cond === 0xF) {
          lines.push("r[15]=" + nextPC + ";cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
          count++; fallthroughPC = null; break;
        }
        var tgt16 = (pc + 4 + (((insn & 0xFF) << 24) >> 23)) >>> 0;
        count++;
        if (tgt16 === startPC) {
          selfLoopCond = condExpr(cond);
          fallthroughPC = nextPC;
          break;
        }
        lines.push("if(" + condExpr(cond) + "){r[15]=" + tgt16 + ";}else{r[15]=" + nextPC + ";}cycles+=" + count + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
        fallthroughPC = null; break;
      } else if (top5 === 28) {
        var tgt18 = (pc + 4 + (((insn & 0x7FF) << 21) >> 20)) >>> 0;
        count++;
        if (tgt18 === startPC) {
          selfLoopCond = "true";
          fallthroughPC = startPC;
          break;
        }
        lines.push("r[15]=" + tgt18 + ";cycles+=" + count + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
        fallthroughPC = null; break;
      } else if (top5 === 30) {
        off = ((insn & 0x7FF) << 21) >> 9;
        lines.push("r[14]=" + ((pc + 4 + off) >>> 0) + ";");
      } else if (top5 === 31 || top5 === 29) {
        var shOff = (insn & 0x7FF) << 1;
        lines.push("t=(r[14]+" + shOff + ")>>>0;r[14]=" + ((nextPC | 1) >>> 0) + ";");
        if (top5 === 29) lines.push("cpu.flagT=0;r[15]=(t&~3)>>>0;");
        else lines.push("r[15]=(t&~1)>>>0;");
        lines.push("cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
        count++; fallthroughPC = null; break;
      } else {
        lines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepThumb(" + pc + "," + insn + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;");
      }

      pc = nextPC;
      count++;
      fallthroughPC = pc;
    }

    var body = "var N=cpu.flagN,Z=cpu.flagZ,C=cpu.flagC,V=cpu.flagV,ua,ub,s,t,a;\n";
    if (selfLoopCond) {
      body += "do{\n" + lines.join("\n") + "\ncycles+=" + count + ";\n";
      if (selfLoopCond === "true") {
        body += "if(cycles<endC)continue;r[15]=" + startPC + ";break;\n";
      } else {
        body += "if(" + selfLoopCond + "){if(cycles<endC)continue;r[15]=" + startPC + ";break;}\nr[15]=" + fallthroughPC + ";break;\n";
      }
      body += "}while(true);\n";
    } else {
      body += lines.join("\n") + "\n";
      if (fallthroughPC !== null) {
        body += "r[15]=" + fallthroughPC + ";cycles+=" + count + ";\n";
      }
    }
    body += "cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;";
    var fn = new Function("cpu", "r", "u8", "u16", "u32", "msz", "mem", "cycles", "endC", "imul", body);
    cpu.jitThumb[startPC] = fn;
    return fn;
  }

  function compileArmBlock(cpu, startPC) {
    var mem = cpu.mem, msz = mem.size;
    var lines = [];
    var pc = startPC >>> 0;
    var count = 0;
    var selfLoopCond = null;
    var fallthroughPC = pc;

    while (count < 64 && pc + 3 < msz) {
      var op = mem.r32(pc);
      if (op === 0xEAFFFFFE) break;
      var cond = (op >>> 28) & 0xF;
      var nextPC = (pc + 4) >>> 0;

      if (cond === 0xF) {
        if (((op >>> 25) & 7) === 5) {
          var blxTgt = ((pc + 8 + ((op << 8) >> 6) + (((op >>> 24) & 1) << 1)) & ~1) >>> 0;
          lines.push("r[14]=" + nextPC + ";cpu.flagT=1;r[15]=" + blxTgt + ";cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;");
          count++; fallthroughPC = null; break;
        }
        pc = nextPC; count++; fallthroughPC = pc; continue;
      }

      var cStr = (cond === 14) ? null : condExpr(cond);
      var bits27_25 = (op >>> 25) & 7;

      /* Branch / BL */
      if (bits27_25 === 5) {
        var link = (op >>> 24) & 1;
        var tgt = (pc + 8 + ((op << 8) >> 6)) >>> 0;
        if (!link && tgt === startPC && !cStr) {
          count++; selfLoopCond = "true"; fallthroughPC = startPC; break;
        }
        if (!link && tgt === startPC && cStr) {
          count++; selfLoopCond = cStr; fallthroughPC = nextPC; break;
        }
        var bCode = (link ? ("r[14]=" + nextPC + ";") : "") + "r[15]=" + tgt + ";cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;";
        if (cStr) {
          lines.push("if(" + cStr + "){" + bCode + "}");
          pc = nextPC; count++; fallthroughPC = pc; continue;
        } else {
          lines.push(bCode);
          count++; fallthroughPC = null; break;
        }
      }

      /* BX / BLX Rm */
      if ((op & 0x0FFFFFD0) === 0x012FFF10) {
        var bxCode = "t=" + bTarget + ";" + (bLink ? ("r[14]=" + nextPC + ";") : "") + "cpu.writePC(t,true);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;";
        var bRm = op & 0xF, bLink = (op & 0x20) !== 0;
        var bTarget = (bRm === 15) ? String((pc + 8) >>> 0) : ("r[" + bRm + "]");
        var bxCode = (bLink ? ("r[14]=" + nextPC + ";") : "") + "cpu.writePC(" + bTarget + ",true);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;";
        if (cStr) { lines.push("if(" + cStr + "){" + bxCode + "}"); pc = nextPC; count++; fallthroughPC = pc; continue; }
        lines.push(bxCode); count++; fallthroughPC = null; break;
      }

      var insnLines = [];
      var wrotePCUncond = false;
      var mayWritePCCond = false;

      if ((op & 0x0FC000F0) === 0x00000090) {
        /* MUL / MLA */
        var acc = (op >>> 21) & 1, sM = (op >>> 20) & 1, rdM = (op >>> 16) & 0xF, rnM = (op >>> 12) & 0xF, rsM = (op >>> 8) & 0xF, rmM = op & 0xF;
        var mExp = "imul(r[" + rmM + "]|0,r[" + rsM + "]|0)";
        if (acc) mExp = "(" + mExp + "+(r[" + rnM + "]|0))";
        if (sM) insnLines.push(emitNZ(mExp) + "r[" + rdM + "]=t;");
        else insnLines.push("r[" + rdM + "]=(" + mExp + ")>>>0;");
      } else if ((op & 0x0F8000F0) === 0x00800090 && ((op >>> 21) & 1) === 0 && ((op >>> 20) & 1) === 0) {
        /* Fast UMULL / SMULL (S=0, acc=0) */
        var signedL = (op >>> 22) & 1, rdHi = (op >>> 16) & 0xF, rdLo = (op >>> 12) & 0xF, rsL = (op >>> 8) & 0xF, rmL = op & 0xF;
        if (signedL) {
          insnLines.push("{var ma=r[" + rmL + "]|0,mb=r[" + rsL + "]|0,neg=(ma<0)!==(mb<0),ua2=ma<0?((-ma)>>>0):(ma>>>0),ub2=mb<0?((-mb)>>>0):(mb>>>0),a0=ua2&65535,a1=ua2>>>16,b0=ub2&65535,b1=ub2>>>16,p00=a0*b0,p01=a0*b1,p10=a1*b0,p11=a1*b1,mid=(p00>>>16)+(p01&65535)+(p10&65535),lo=((p00&65535)|((mid&65535)<<16))>>>0,hi=(p11+(p01>>>16)+(p10>>>16)+(mid>>>16))>>>0;if(neg&&(lo!==0||hi!==0)){lo=((~lo)+1)>>>0;hi=((~hi)+(lo===0?1:0))>>>0;}r[" + rdLo + "]=lo;r[" + rdHi + "]=hi;}");
        } else {
          insnLines.push("{var ua2=r[" + rmL + "]>>>0,ub2=r[" + rsL + "]>>>0,a0=ua2&65535,a1=ua2>>>16,b0=ub2&65535,b1=ub2>>>16,p00=a0*b0,p01=a0*b1,p10=a1*b0,p11=a1*b1,mid=(p00>>>16)+(p01&65535)+(p10&65535);r[" + rdLo + "]=((p00&65535)|((mid&65535)<<16))>>>0;r[" + rdHi + "]=(p11+(p01>>>16)+(p10>>>16)+(mid>>>16))>>>0;}");
        }
      } else if ((op & 0x0E1000D0) === 0x000000D0) {
        /* LDRD/STRD fallback */
        insnLines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepArm(" + pc + "," + op + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;");
      } else if (bits27_25 === 0 && (op & 0x90) === 0x90 && (op & 0x60) !== 0) {
        /* Halfword / Signed byte */
        var hP = (op >>> 24) & 1, hU = (op >>> 23) & 1, hI = (op >>> 22) & 1, hW = (op >>> 21) & 1, hL = (op >>> 20) & 1;
        var hRn = (op >>> 16) & 0xF, hRd = (op >>> 12) & 0xF, hSH = (op >>> 5) & 3, hRm = op & 0xF;
        if (hRd === 15) {
          insnLines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepArm(" + pc + "," + op + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;cycles+=" + (count + 1) + ";return cycles;");
          if (!cStr) wrotePCUncond = true; else mayWritePCCond = true;
        } else {
          var hOffE = hI ? String(((op >>> 4) & 0xF0) | hRm) : (hRm === 15 ? String((pc + 8) >>> 0) : ("r[" + hRm + "]"));
          var hBaseE = (hRn === 15) ? String((pc + 8) >>> 0) : ("r[" + hRn + "]");
          var hWbE = "(" + hBaseE + (hU ? "+" : "-") + hOffE + ")>>>0";
          insnLines.push(hP ? ("s=" + hWbE + ";a=s;") : ("a=" + hBaseE + ";s=" + hWbE + ";"));
          if (hL) {
            if (hSH === 1) insnLines.push("r[" + hRd + "]=" + emitMemR16("a") + ";");
            else if (hSH === 2) insnLines.push("r[" + hRd + "]=mem.r8s(a)>>>0;");
            else insnLines.push("r[" + hRd + "]=mem.r16s(a)>>>0;");
          } else if (hSH === 1) {
            insnLines.push(emitMemW16("a", "r[" + hRd + "]"));
          }
          if ((!hP || hW) && hRn !== 15 && !(hL && hRd === hRn)) insnLines.push("r[" + hRn + "]=s;");
        }
      } else if ((bits27_25 === 0 || bits27_25 === 1) && (op & 0x0F900010) !== 0x01000000 && (op & 0x0F900090) !== 0x01000080 && (op & 0x0F900FF0) !== 0x01000050 && (op & 0x0FFF0FF0) !== 0x016F0F10 && (op & 0x0FB00FF0) !== 0x01000090 && (op & 0x0FC000F0) !== 0x00000090 && (op & 0x0F8000F0) !== 0x00800090) {
        /* Data Processing */
        var dpI = (op >>> 25) & 1, opcode = (op >>> 21) & 0xF, dpS = (op >>> 20) & 1, dpRn = (op >>> 16) & 0xF, dpRd = (op >>> 12) & 0xF;
        if (dpRd === 15 && dpS) {
          insnLines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepArm(" + pc + "," + op + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;cycles+=" + (count + 1) + ";return cycles;");
          if (!cStr) wrotePCUncond = true; else mayWritePCCond = true;
        } else {
          var isRegSh = (!dpI) && (((op >>> 4) & 1) === 1);
          var op1E = (dpRn === 15) ? String((pc + (isRegSh ? 12 : 8)) >>> 0) : ("r[" + dpRn + "]");
          var op2E, scE = "C";
          var needCarry = dpS && (opcode <= 1 || opcode === 8 || opcode === 9 || opcode >= 12);

          if (dpI) {
            var rot = ((op >>> 8) & 0xF) * 2, imm = op & 0xFF;
            var immVal = rot === 0 ? imm : (((imm >>> rot) | (imm << (32 - rot))) >>> 0);
            op2E = String(immVal);
            if (rot !== 0) scE = String((immVal >>> 31) & 1);
          } else if (!isRegSh) {
            var dpRm = op & 0xF, stype = (op >>> 5) & 3, amt = (op >>> 7) & 0x1F;
            var rmE = (dpRm === 15) ? String((pc + 8) >>> 0) : ("r[" + dpRm + "]");
            if (amt === 0) {
              if (stype === 0) { op2E = rmE; }
              else if (stype === 1) { op2E = "0"; scE = "((" + rmE + ">>>31)&1)"; }
              else if (stype === 2) { op2E = "(((" + rmE + ">>>31)&1)?4294967295:0)"; scE = "((" + rmE + ">>>31)&1)"; }
              else { insnLines.push("ua=" + rmE + ">>>0;s=((C<<31)|(ua>>>1))>>>0;"); op2E = "s"; scE = "(ua&1)"; }
            } else {
              if (stype === 0) { op2E = "((" + rmE + "<<" + amt + ")>>>0)"; scE = "((" + rmE + ">>>" + (32 - amt) + ")&1)"; }
              else if (stype === 1) { op2E = "(" + rmE + ">>>" + amt + ")"; scE = "((" + rmE + ">>>" + (amt - 1) + ")&1)"; }
              else if (stype === 2) { op2E = "(((" + rmE + "|0)>>" + amt + ")>>>0)"; scE = "(((" + rmE + "|0)>>" + (amt - 1) + ")&1)"; }
              else { op2E = "(((" + rmE + ">>>" + amt + ")|(" + rmE + "<<" + (32 - amt) + "))>>>0)"; scE = "(((" + rmE + ">>>" + amt + ")|(" + rmE + "<<" + (32 - amt) + "))>>>31)&1"; }
            }
          } else {
            var dpRm2 = op & 0xF, stype2 = (op >>> 5) & 3, rs2 = (op >>> 8) & 0xF;
            var rmE2 = (dpRm2 === 15) ? String((pc + 12) >>> 0) : ("r[" + dpRm2 + "]");
            insnLines.push("cpu.flagC=C;{var sr=cpu.shiftVal(" + rmE2 + "," + stype2 + ",r[" + rs2 + "]&255,true);a=sr[0];" + (needCarry ? "C=sr[1];" : "") + "}");
            op2E = "a"; scE = "C";
          }

          var assign = (dpRd === 15) ? ("cpu.writePC(t,false);cycles+=" + (count + 1) + ";cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;") : ("r[" + dpRd + "]=t;");
          if (opcode === 0) { insnLines.push(dpS ? ("C=" + scE + ";" + emitNZ(op1E + "&" + op2E) + assign) : ("t=(" + op1E + "&" + op2E + ")>>>0;" + assign)); }
          else if (opcode === 1) { insnLines.push(dpS ? ("C=" + scE + ";" + emitNZ(op1E + "^" + op2E) + assign) : ("t=(" + op1E + "^" + op2E + ")>>>0;" + assign)); }
          else if (opcode === 2) { insnLines.push(dpS ? emitSubFlags(op1E, op2E, assign) : ("t=(" + op1E + "-" + op2E + ")>>>0;" + assign)); }
          else if (opcode === 3) { insnLines.push(dpS ? emitSubFlags(op2E, op1E, assign) : ("t=(" + op2E + "-" + op1E + ")>>>0;" + assign)); }
          else if (opcode === 4) { insnLines.push(dpS ? emitAddFlags(op1E, op2E, assign) : ("t=(" + op1E + "+" + op2E + ")>>>0;" + assign)); }
          else if (opcode === 5 || opcode === 6 || opcode === 7) {
            insnLines.push("cpu.flagC=C;t=" + (opcode === 5 ? ("cpu.adc32(" + op1E + "," + op2E + ",C," + dpS + ")") : (opcode === 6 ? ("cpu.sbc32(" + op1E + "," + op2E + ",C," + dpS + ")") : ("cpu.sbc32(" + op2E + "," + op1E + ",C," + dpS + ")"))) + ";" + (dpS ? "N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;" : "") + assign);
          }
          else if (opcode === 8) { insnLines.push("C=" + scE + ";" + emitNZ(op1E + "&" + op2E)); }
          else if (opcode === 9) { insnLines.push("C=" + scE + ";" + emitNZ(op1E + "^" + op2E)); }
          else if (opcode === 10) { insnLines.push(emitSubFlags(op1E, op2E, "")); }
          else if (opcode === 11) { insnLines.push(emitAddFlags(op1E, op2E, "")); }
          else if (opcode === 12) { insnLines.push(dpS ? ("C=" + scE + ";" + emitNZ(op1E + "|" + op2E) + assign) : ("t=(" + op1E + "|" + op2E + ")>>>0;" + assign)); }
          else if (opcode === 13) { insnLines.push(dpS ? ("C=" + scE + ";" + emitNZ(op2E) + assign) : ("t=(" + op2E + ")>>>0;" + assign)); }
          else if (opcode === 14) { insnLines.push(dpS ? ("C=" + scE + ";" + emitNZ(op1E + "&(~" + op2E + ")") + assign) : ("t=(" + op1E + "&(~" + op2E + "))>>>0;" + assign)); }
          else { insnLines.push(dpS ? ("C=" + scE + ";" + emitNZ("~" + op2E) + assign) : ("t=(~" + op2E + ")>>>0;" + assign)); }

          if (dpRd === 15 && opcode !== 8 && opcode !== 9 && opcode !== 10 && opcode !== 11) {
            if (!cStr) wrotePCUncond = true; else mayWritePCCond = true;
          }
        }
      } else if (bits27_25 === 2 || bits27_25 === 3) {
        /* Single Data Transfer */
        var lP = (op >>> 24) & 1, lU = (op >>> 23) & 1, lB = (op >>> 22) & 1, lW = (op >>> 21) & 1, lL = (op >>> 20) & 1;
        var lRn = (op >>> 16) & 0xF, lRd = (op >>> 12) & 0xF;
        if (lRd === 15 && lL) {
          insnLines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepArm(" + pc + "," + op + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;cycles+=" + (count + 1) + ";return cycles;");
          if (!cStr) wrotePCUncond = true; else mayWritePCCond = true;
        } else {
          var lOffE;
          if (bits27_25 === 2) lOffE = String(op & 0xFFF);
          else {
            var lRm = op & 0xF, lSt = (op >>> 5) & 3, lAmt = (op >>> 7) & 0x1F;
            var lRmE = "r[" + lRm + "]";
            if (lAmt === 0 && lSt === 0) lOffE = lRmE;
            else if (lSt === 0) lOffE = "((" + lRmE + "<<" + lAmt + ")>>>0)";
            else if (lSt === 1 && lAmt > 0) lOffE = "(" + lRmE + ">>>" + lAmt + ")";
            else if (lSt === 2 && lAmt > 0) lOffE = "(((" + lRmE + "|0)>>" + lAmt + ")>>>0)";
            else lOffE = "cpu.shiftVal(" + lRmE + "," + lSt + "," + lAmt + ",false)[0]";
          }
          var lBaseE = (lRn === 15) ? String((pc + 8) >>> 0) : ("r[" + lRn + "]");
          var lWbE = "(" + lBaseE + (lU ? "+" : "-") + lOffE + ")>>>0";
          insnLines.push(lP ? ("s=" + lWbE + ";a=s;") : ("a=" + lBaseE + ";s=" + lWbE + ";"));
          if (lL) insnLines.push("r[" + lRd + "]=" + (lB ? emitMemR8("a") : emitMemR32("a")) + ";");
          else {
            var sValE = (lRd === 15) ? String((pc + 12) >>> 0) : ("r[" + lRd + "]");
            insnLines.push(lB ? emitMemW8("a", sValE) : emitMemW32("a", sValE));
          }
          if ((!lP || lW) && lRn !== 15 && !(lL && lRd === lRn)) insnLines.push("r[" + lRn + "]=s;");
        }
      } else if (bits27_25 === 4) {
        /* LDM / STM */
        var mP = (op >>> 24) & 1, mU = (op >>> 23) & 1, mW = (op >>> 21) & 1, mL = (op >>> 20) & 1;
        var mRn = (op >>> 16) & 0xF, rlM = op & 0xFFFF, mCnt = 0, mi;
        for (mi = 0; mi < 16; mi++) if ((rlM >>> mi) & 1) mCnt++;
        var hasPC = (rlM & 0x8000) !== 0;
        if (mCnt === 0 || (mL && hasPC)) {
          insnLines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepArm(" + pc + "," + op + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;");
          if (mL && hasPC) {
            insnLines.push("cycles+=" + (count + 1) + ";return cycles;");
            if (!cStr) wrotePCUncond = true; else mayWritePCCond = true;
          }
        } else {
          var startOff = mU ? (mP ? 4 : 0) : (mP ? (-mCnt * 4) : (-mCnt * 4 + 4));
          var wbOff = mU ? (mCnt * 4) : (-mCnt * 4);
          insnLines.push("s=r[" + mRn + "]>>>0;a=(s+" + startOff + ")>>>0;");
          for (mi = 0; mi < 16; mi++) if ((rlM >>> mi) & 1) {
            if (mL) insnLines.push("r[" + mi + "]=" + emitMemR32("a") + ";a=(a+4)>>>0;");
            else insnLines.push(emitMemW32("a", mi === 15 ? String((pc + 12) >>> 0) : ("r[" + mi + "]")) + "a=(a+4)>>>0;");
          }
          if (mW && !(mL && ((rlM >>> mRn) & 1))) insnLines.push("r[" + mRn + "]=(s+" + wbOff + ")>>>0;");
        }
      } else {
        /* Fallback for rare ARM ops */
        insnLines.push("cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;cpu.stepArm(" + pc + "," + op + ");N=cpu.flagN;Z=cpu.flagZ;C=cpu.flagC;V=cpu.flagV;");
      }

      if (cStr) {
        lines.push("if(" + cStr + "){" + insnLines.join("") + "}");
      } else {
        lines.push(insnLines.join(""));
      }
      if (wrotePCUncond) { count++; fallthroughPC = null; break; }
      pc = nextPC;
      count++;
      fallthroughPC = pc;
      if (mayWritePCCond && count >= 16) break;
    }

    var body = "var N=cpu.flagN,Z=cpu.flagZ,C=cpu.flagC,V=cpu.flagV,ua,ub,s,t,a;\n";
    if (selfLoopCond) {
      body += "do{\n" + lines.join("\n") + "\ncycles+=" + count + ";\n";
      if (selfLoopCond === "true") {
        body += "if(cycles<endC)continue;r[15]=" + startPC + ";break;\n";
      } else {
        body += "if(" + selfLoopCond + "){if(cycles<endC)continue;r[15]=" + startPC + ";break;}\nr[15]=" + fallthroughPC + ";break;\n";
      }
      body += "}while(true);\n";
    } else {
      body += lines.join("\n") + "\n";
      if (fallthroughPC !== null) {
        body += "r[15]=" + fallthroughPC + ";cycles+=" + count + ";\n";
      }
    }
    body += "cpu.flagN=N;cpu.flagZ=Z;cpu.flagC=C;cpu.flagV=V;return cycles;";
    var fn = new Function("cpu", "r", "u8", "u16", "u32", "msz", "mem", "cycles", "endC", "imul", body);
    cpu.jitArm[startPC] = fn;
    return fn;
  }

  /* Hook into MreRuntime.launch to clear JIT cache */
  var prevLaunchJit = MreRuntime.prototype.launch;
  MreRuntime.prototype.launch = function (fileBytes, filename) {
    this.cpu.jitArm = {};
    this.cpu.jitThumb = {};
    prevLaunchJit.call(this, fileBytes, filename);
  };

  /* Replace runCpu with Basic-Block JIT Execution Loop */
  ArmCpu.prototype.runCpu = function (entry, args, maxCycles) {
    args = args || [];
    maxCycles = maxCycles || 50000000;
    if (!this.jitArm) { this.jitArm = {}; this.jitThumb = {}; }
    var r = this.r, mem = this.mem, u8 = mem.u8, u16 = mem.u16, u32 = mem.u32, msz = mem.size;
    var i;
    for (i = 0; i < args.length && i < 4; i++) r[i] = args[i] >>> 0;
    var extra = args.length > 4 ? (args.length - 4) : 0;
    for (i = args.length - 1; i >= 4; i--) {
      r[13] = (r[13] - 4) >>> 0;
      mem.w32(r[13], args[i] >>> 0);
    }
    r[14] = this.idleAddr >>> 0;
    this.writePC(entry >>> 0, true);

    this.runDepth = (this.runDepth || 0) + 1;
    var myDepth = this.runDepth;
    var startCycles = this.cycles;
    var endC = startCycles + maxCycles;
    var stubStart = this.stubStart, stubEnd = this.stubEnd;
    var idlePC = this.idleAddr & ~1, stubHandler = this.stubHandler;
    var jitArm = this.jitArm, jitThumb = this.jitThumb;

    while (this.runDepth >= myDepth && this.cycles < endC) {
      var pc = r[15] >>> 0;
      if (pc < 0x1000) {
        this.dumpState("CPU ERROR: Jump to low/NULL address");
        this.runDepth = myDepth - 1;
        break;
      }
      if (pc >= stubStart && pc < stubEnd) {
        if (pc === idlePC) { this.runDepth = myDepth - 1; break; }
        if (stubHandler) stubHandler(pc);
        this.writePC(r[14], true);
        continue;
      }
      if (this.flagT) {
        if (u16 && (pc & 1) === 0 && pc + 1 < msz && u16[pc >>> 1] === 0xE7FE) {
          this.dumpState("CPU halted on infinite B . loop");
          this.runDepth = myDepth - 1;
          break;
        }
        var tFn = jitThumb[pc] || compileThumbBlock(this, pc);
        this.cycles = tFn(this, r, u8, u16, u32, msz, mem, this.cycles, endC, imulFast);
      } else {
        if (u32 && (pc & 3) === 0 && pc + 3 < msz && u32[pc >>> 2] === 0xEAFFFFFE) {
          this.dumpState("CPU halted on infinite B . loop");
          this.runDepth = myDepth - 1;
          break;
        }
        var aFn = jitArm[pc] || compileArmBlock(this, pc);
        this.cycles = aFn(this, r, u8, u16, u32, msz, mem, this.cycles, endC, imulFast);
      }
    }

    if (this.runDepth >= myDepth) {
      this.runDepth = myDepth - 1;
      this.dumpState("WARN: Cycle limit (" + maxCycles + ") hit");
    }
    if (extra > 0) r[13] = (r[13] + extra * 4) >>> 0;
    return r[0] >>> 0;
  };
  /* --- Active Lifecycle Fix (VM_MSG_ACTIVE) + JIT Toggle --- */
  ArmCpu.prototype.useJit = true;

  var origRunCpuJit = ArmCpu.prototype.runCpu;
  var prevRunCpuNonJit = ArmCpu.prototype.runCpu;
  /* Save non-JIT fallback from mre_perf if available, else interpreter */
  ArmCpu.prototype.runCpu = function (entry, args, maxCycles) {
    if (this.useJit) {
      return origRunCpuJit.call(this, entry, args, maxCycles);
    }
    args = args || [];
    maxCycles = maxCycles || 50000000;
    var r = this.r, mem = this.mem, u16 = mem.u16, u32 = mem.u32, i;
    for (i = 0; i < args.length && i < 4; i++) r[i] = args[i] >>> 0;
    var extra = args.length > 4 ? (args.length - 4) : 0;
    for (i = args.length - 1; i >= 4; i--) { r[13] = (r[13] - 4) >>> 0; mem.w32(r[13], args[i] >>> 0); }
    r[14] = this.idleAddr >>> 0;
    this.writePC(entry >>> 0, true);
    this.runDepth = (this.runDepth || 0) + 1;
    var myDepth = this.runDepth, startCycles = this.cycles;
    var stubStart = this.stubStart, stubEnd = this.stubEnd, idlePC = this.idleAddr & ~1, stubHandler = this.stubHandler;
    while (this.runDepth >= myDepth && (this.cycles - startCycles) < maxCycles) {
      var pc = r[15] >>> 0;
      if (pc < 0x1000) { this.dumpState("CPU ERROR: Jump to low/NULL address"); this.runDepth = myDepth - 1; break; }
      if (pc >= stubStart && pc < stubEnd) {
        if (pc === idlePC) { this.runDepth = myDepth - 1; break; }
        if (stubHandler) stubHandler(pc);
        this.writePC(r[14], true);
        continue;
      }
      if (this.flagT) {
        var insn = (u16 && (pc & 1) === 0) ? u16[pc >>> 1] : mem.r16(pc);
        if (insn === 0xE7FE) { this.runDepth = myDepth - 1; break; }
        this.cycles++;
        this.stepThumb(pc, insn);
      } else {
        var op = (u32 && (pc & 3) === 0) ? u32[pc >>> 2] : mem.r32(pc);
        if (op === 0xEAFFFFFE) { this.runDepth = myDepth - 1; break; }
        this.cycles++;
        this.stepArm(pc, op);
      }
    }
    if (this.runDepth >= myDepth) { this.runDepth = myDepth - 1; this.dumpState("WARN: Cycle limit hit"); }
    if (extra > 0) r[13] = (r[13] + extra * 4) >>> 0;
    return r[0] >>> 0;
  };

  var prevLaunchActive = MreRuntime.prototype.launch;
  MreRuntime.prototype.launch = function (fileBytes, filename) {
    prevLaunchActive.call(this, fileBytes, filename);
    if (this.app) {
      this.runSysEvent(MRE_CONST.VM_MSG_ACTIVE, 0);
      this.runSysEvent(MRE_CONST.VM_MSG_PAINT, 0);
    }
  };
})(window);
