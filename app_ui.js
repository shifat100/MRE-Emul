/* Pure ES5 Symbian Light UI, Full T9 Support & Runtime Loop */
(function () {
  var ua = (navigator.userAgent || "").toUpperCase();
  var isKaiOS = (ua.indexOf("KAIOS") !== -1) || (window.innerWidth <= 540);
  if (isKaiOS) {
    document.body.className += " kaios-mode";
  }

  var logEl = document.getElementById("log");
  function appendLog(msg) {
    if (isKaiOS) return;
    logEl.textContent += msg + "\n";
    logEl.scrollTop = logEl.scrollHeight;
  }

  var canvas = document.getElementById("screen");
  var runtime = new MreRuntime(canvas, appendLog);
  var vxpInput = document.getElementById("vxpFile");
  var paused = false;

  /* --- Clock & Inspector Updater --- */
  function updateSymbianHeader() {
    var d = new Date();
    var hh = d.getHours(), mm = d.getMinutes();
    var clockEl = document.getElementById("symClock");
    if (clockEl) {
      clockEl.textContent = (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
    }
    var appNameEl = document.getElementById("appNameLabel");
    var pillEl = document.getElementById("statusPill");
    var pauseBtn = document.getElementById("pauseBtn");
    var inspApp = document.getElementById("inspApp");
    var inspRam = document.getElementById("inspRam");
    var inspHandlers = document.getElementById("inspHandlers");
    var inspVfs = document.getElementById("inspVfs");

    var vfsCount = 0;
    for (var k in runtime.vfs) {
      if (runtime.vfs.hasOwnProperty(k)) vfsCount++;
    }
    if (inspVfs) inspVfs.textContent = String(vfsCount);

    if (runtime.app) {
      if (appNameEl) appNameEl.textContent = runtime.app.name || "Running App";
      if (pillEl) {
        pillEl.textContent = paused ? "Paused" : "Running";
        pillEl.className = "status-pill " + (paused ? "paused" : "running");
      }
      if (pauseBtn) {
        pauseBtn.disabled = false;
        pauseBtn.textContent = paused ? "Resume" : "Pause";
      }
      if (inspApp) inspApp.textContent = runtime.app.name + (runtime.app.isAds ? " (ADS)" : " (ELF)");
      if (inspRam) inspRam.textContent = Math.round(runtime.app.memSize / 1024) + " KB";
      if (inspHandlers) {
        var h = [];
        if (runtime.app.sysevt) h.push("sys");
        if (runtime.app.keyHandler) h.push("key");
        if (runtime.app.penHandler) h.push("pen");
        inspHandlers.textContent = h.length ? h.join(", ") : "none";
      }
    } else {
      if (appNameEl) appNameEl.textContent = "No VXP Loaded";
      if (pillEl) { pillEl.textContent = "Idle"; pillEl.className = "status-pill"; }
      if (pauseBtn) { pauseBtn.disabled = true; pauseBtn.textContent = "Pause"; }
      if (inspApp) inspApp.textContent = "—";
      if (inspRam) inspRam.textContent = "—";
      if (inspHandlers) inspHandlers.textContent = "—";
    }
  }
  setInterval(updateSymbianHeader, 1000);

  /* --- Launch VXP --- */
  function loadVxpFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      try {
        paused = false;
        document.body.className = document.body.className.replace(/\bno-app\b/g, "");
        runtime.launch(new Uint8Array(ev.target.result), file.name);
        updateSymbianHeader();
      } catch (err) {
        appendLog("ERROR: " + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  vxpInput.onchange = function (e) {
    var file = e.target.files[0];
    e.target.value = "";
    loadVxpFile(file);
  };
  document.getElementById("kaiosPrompt").onclick = function () { vxpInput.click(); };
  document.getElementById("menuLoadVxp").onclick = function () { closeAllMenus(); vxpInput.click(); };

  window.ondragover = function (e) { e.preventDefault(); };
  window.ondrop = function (e) {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files.length) loadVxpFile(e.dataTransfer.files[0]);
  };

  document.getElementById("pauseBtn").onclick = function () {
    if (!runtime.app) return;
    paused = !paused;
    updateSymbianHeader();
  };

  /* --- Assets & Tools --- */
  document.getElementById("sf2File").onchange = function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      try {
        runtime.loadSoundFont(new Uint8Array(ev.target.result));
        var st = document.getElementById("sf2Status");
        st.textContent = "Loaded"; st.className = "menu-badge ok";
      } catch (err) {
        appendLog("SF2 ERROR: " + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  document.getElementById("fontFile").onchange = function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      runtime.unifontBin = new Uint8Array(ev.target.result);
      var st = document.getElementById("fontStatus");
      st.textContent = "Loaded"; st.className = "menu-badge ok";
      appendLog("Loaded Unifont (" + runtime.unifontBin.length + " bytes)");
    };
    reader.readAsArrayBuffer(file);
  };

  document.getElementById("shotBtn").onclick = function () {
    closeAllMenus();
    var a = document.createElement("a");
    a.download = "mremu_screenshot.png";
    a.href = canvas.toDataURL("image/png");
    a.click();
  };

  document.getElementById("dumpBtn").onclick = function () {
    closeAllMenus();
    if (runtime.cpu && runtime.cpu.dumpState) runtime.cpu.dumpState("MANUAL DUMP");
  };

  document.getElementById("clearSavesBtn").onclick = function () {
    closeAllMenus();
    var keys = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf("mremu_es5_vfs_") === 0) keys.push(k);
    }
    for (var j = 0; j < keys.length; j++) localStorage.removeItem(keys[j]);
    runtime.vfs = {};
    updateSymbianHeader();
    appendLog("Cleared " + keys.length + " saved file(s).");
  };

  function clearLogFn() { logEl.textContent = ""; }
  document.getElementById("clearLogBtn").onclick = function () { closeAllMenus(); clearLogFn(); };
  document.getElementById("logClearQuickBtn").onclick = clearLogFn;

  document.getElementById("scanKeysBtn").onclick = function () {
    closeAllMenus();
    if (runtime.scanKeyHandlerConstants) runtime.scanKeyHandlerConstants();
  };

  document.getElementById("copyLogBtn").onclick = function () {
    closeAllMenus();
    var text = logEl.textContent || "";
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
    } else {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e) {}
      document.body.removeChild(ta);
    }
  };

  var jitToggle = document.getElementById("jitToggle");
  if (jitToggle) {
    if (runtime.cpu.jitSupported === false) {
      jitToggle.checked = false;
      jitToggle.disabled = true;
      jitToggle.parentNode.title = "JIT disabled by CSP (Privileged mode)";
    }
    jitToggle.onchange = function () {
      runtime.cpu.useJit = (runtime.cpu.jitSupported !== false) && jitToggle.checked;
    };
  }

  /* --- Symbian Dropdown Menu Logic --- */
  function closeAllMenus() {
    var groups = document.querySelectorAll(".menu-group.open");
    for (var i = 0; i < groups.length; i++) {
      groups[i].className = groups[i].className.replace(/\bopen\b/g, "");
    }
  }
  function isInsideMenuGroup(el) {
    while (el && el !== document) {
      if (el.className && typeof el.className === "string" && el.className.indexOf("menu-group") !== -1) {
        return true;
      }
      el = el.parentNode;
    }
    return false;
  }
  var triggers = document.querySelectorAll(".menu-trigger");
  for (var ti = 0; ti < triggers.length; ti++) {
    (function (btn) {
      btn.onclick = function (ev) {
        ev.stopPropagation();
        var grp = btn.parentNode;
        var wasOpen = grp.className.indexOf("open") !== -1;
        closeAllMenus();
        if (!wasOpen) grp.className += " open";
      };
    })(triggers[ti]);
  }
  document.addEventListener("click", function (ev) {
    if (!ev.target || !isInsideMenuGroup(ev.target)) {
      closeAllMenus();
    }
  });

  /* --- Collapsible / Resizable (Choto Boro) Sections --- */
  function toggleCollapse(boxEl, btnEl) {
    var isCol = boxEl.className.indexOf("collapsed") !== -1;
    if (isCol) {
      boxEl.className = boxEl.className.replace(/\bcollapsed\b/g, "");
      if (btnEl) btnEl.textContent = "−";
    } else {
      boxEl.className += " collapsed";
      if (btnEl) btnEl.textContent = "+";
    }
  }

  document.getElementById("titleSizeBtn").onclick = function () {
    var tb = document.getElementById("titlebar");
    if (tb.className.indexOf("compact") !== -1) tb.className = tb.className.replace(/\bcompact\b/g, "");
    else tb.className += " compact";
  };

  var toolbarBox = document.getElementById("toolbarBox");
  var toolbarToggleBtn = document.getElementById("toolbarToggleBtn");
  toolbarToggleBtn.onclick = function () { toggleCollapse(toolbarBox, toolbarToggleBtn); };

  var deviceBox = document.getElementById("deviceBox");
  var deviceToggleBtn = document.getElementById("deviceToggleBtn");
  deviceToggleBtn.onclick = function () { toggleCollapse(deviceBox, deviceToggleBtn); };

  var logBox = document.getElementById("logBox");
  var logToggleBtn = document.getElementById("logToggleBtn");
  var toggleConsoleBtn = document.getElementById("toggleConsoleBtn");
  function syncConsoleVisibility() {
    var hidden = logBox.style.display === "none";
    toggleConsoleBtn.textContent = hidden ? "Show Console" : "Hide Console";
  }
  toggleConsoleBtn.onclick = function () {
    logBox.style.display = (logBox.style.display === "none") ? "flex" : "none";
    syncConsoleVisibility();
  };
  logToggleBtn.onclick = function () { toggleCollapse(logBox, logToggleBtn); };

  document.getElementById("logWidthBtn").onclick = function () {
    if (logBox.className.indexOf("wide") !== -1) {
      logBox.className = logBox.className.replace(/\bwide\b/g, "");
      this.textContent = "Wide";
    } else {
      logBox.className += " wide";
      this.textContent = "Normal";
    }
  };

  var t9Section = document.getElementById("t9Section");
  var t9PadToggleBtn = document.getElementById("t9PadToggleBtn");
  t9PadToggleBtn.onclick = function () {
    if (t9Section.className.indexOf("collapsed") !== -1) {
      t9Section.className = t9Section.className.replace(/\bcollapsed\b/g, "");
      t9PadToggleBtn.textContent = "Hide T9";
    } else {
      t9Section.className += " collapsed";
      t9PadToggleBtn.textContent = "Show T9";
    }
  };

  /* Screen Scale (1x / 1.5x / 2x) */
  var phoneFrame = document.getElementById("phoneFrame");
  var scaleBtns = document.querySelectorAll(".scale-btn");
  for (var si = 0; si < scaleBtns.length; si++) {
    (function (btn) {
      btn.onclick = function () {
        for (var j = 0; j < scaleBtns.length; j++) {
          scaleBtns[j].className = scaleBtns[j].className.replace(/\bactive\b/g, "");
        }
        btn.className += " active";
        var sc = btn.getAttribute("data-scale");
        phoneFrame.className = "phone-frame" + (sc === "15" ? " scale-15" : (sc === "20" ? " scale-20" : ""));
      };
    })(scaleBtns[si]);
  }

  /* --- FTU (First-Time Use) Logic --- */
  var FTU_KEY = "mremu_es5_ftu_seen";
  var ftuBox = document.getElementById("ftuBox");
  var ftuMinBtn = document.getElementById("ftuMinimizeBtn");
  try {
    if (localStorage.getItem(FTU_KEY) === "1") {
      ftuBox.style.display = "none";
    }
  } catch (e) {}

  ftuMinBtn.onclick = function () { toggleCollapse(ftuBox, ftuMinBtn); };
  document.getElementById("ftuDismissBtn").onclick = function () {
    ftuBox.style.display = "none";
    try { localStorage.setItem(FTU_KEY, "1"); } catch (e) {}
  };
  document.getElementById("ftuToggleBtn").onclick = function () {
    if (ftuBox.style.display === "none") {
      ftuBox.style.display = "block";
      ftuBox.className = ftuBox.className.replace(/\bcollapsed\b/g, "");
      ftuMinBtn.textContent = "−";
    } else {
      ftuBox.style.display = "none";
    }
  };

  /* --- Built-in Symbian T9 Text Input Engine (replaces window.prompt) --- */
  var T9_DICT = (
    "a,about,after,again,all,also,am,an,and,any,are,as,at,away,back,be,because,been,before,best," +
    "better,big,book,both,boy,but,by,call,came,can,car,cat,change,chat,check,city,clean,close,code," +
    "cold,come,cool,could,cut,data,day,dear,did,do,does,done,door,down,dream,drink,drive,each,early," +
    "easy,eat,end,enjoy,enough,enter,even,ever,every,exit,eye,face,fact,fall,family,far,fast,feel," +
    "file,find,fine,fire,first,five,fly,food,for,form,found,four,free,friend,from,full,fun,game,gave," +
    "get,girl,give,go,god,going,good,got,great,green,group,grow,hand,happy,hard,has,have,he,head,hear," +
    "heart,hello,help,her,here,hey,hi,high,him,his,home,hope,hot,hour,house,how,i,idea,if,in,into,is," +
    "it,its,just,keep,key,kind,know,land,large,last,late,later,laugh,learn,leave,left,less,let,letter," +
    "life,light,like,line,link,list,little,live,load,long,look,lost,love,low,made,make,man,many,map," +
    "may,me,mean,menu,message,might,mind,mine,miss,mobile,mode,money,month,more,morning,most,move,much," +
    "music,must,my,name,near,need,never,new,news,next,nice,night,no,nokia,none,normal,not,note,nothing," +
    "now,number,of,off,often,oh,ok,okay,old,on,once,one,only,open,option,or,order,other,our,out,over," +
    "own,page,part,pass,pause,pay,people,person,phone,photo,pic,pick,picture,place,plan,play,player," +
    "please,point,port,power,press,put,quick,quiet,quit,rain,read,ready,real,red,remember,reset,right," +
    "ring,room,run,said,same,save,saw,say,school,screen,sea,search,second,see,seem,select,send,sent," +
    "set,seven,share,she,short,should,show,side,sign,simple,since,six,size,sleep,small,smile,sms,so," +
    "soft,some,someone,song,soon,sorry,sound,space,speak,speed,start,state,stay,step,still,stop,store," +
    "story,study,such,sun,super,sure,symbian,system,take,talk,tell,ten,test,text,than,thank,thanks,that," +
    "the,their,them,then,there,these,they,thing,think,this,those,though,thought,three,through,time,to," +
    "today,together,told,tomorrow,tone,too,took,top,touch,town,tree,true,try,turn,two,type,under,unit," +
    "until,up,update,upon,us,use,user,very,video,view,voice,wait,walk,want,warm,was,watch,water,way,we," +
    "week,welcome,well,went,were,what,when,where,which,while,white,who,whole,why,will,win,window,wish," +
    "with,without,woman,word,work,world,would,write,wrong,year,yes,yesterday,yet,you,young,your,zero"
  ).split(",");

  var T9_MAP = {
    2: "abc", 3: "def", 4: "ghi", 5: "jkl", 6: "mno", 7: "pqrs", 8: "tuv", 9: "wxyz",
    1: ".,?!-@:/1", 0: " "
  };
  var CHAR_TO_T9 = {};
  for (var dKey in T9_MAP) {
    if (T9_MAP.hasOwnProperty(dKey) && dKey >= "2" && dKey <= "9") {
      var chars = T9_MAP[dKey];
      for (var ci = 0; ci < chars.length; ci++) CHAR_TO_T9[chars.charAt(ci)] = dKey;
    }
  }

  var T9_WORDS_BY_SEQ = {};
  for (var wi = 0; wi < T9_DICT.length; wi++) {
    var w = T9_DICT[wi], seq = "";
    for (var wj = 0; wj < w.length; wj++) seq += (CHAR_TO_T9[w.charAt(wj)] || "");
    if (!T9_WORDS_BY_SEQ[seq]) T9_WORDS_BY_SEQ[seq] = [];
    T9_WORDS_BY_SEQ[seq].push(w);
  }

  var t9Session = null;
  var t9Modal = document.getElementById("t9Modal");
  var t9Textarea = document.getElementById("t9Textarea");
  var t9CandsEl = document.getElementById("t9Cands");
  var t9ModeBadge = document.getElementById("t9ModeBadge");
  var T9_MODES = ["T9", "abc", "Abc", "ABC", "123"];

  function t9ApplyCase(word, mode) {
    if (!word) return "";
    if (mode === "ABC") return word.toUpperCase();
    if (mode === "Abc") return word.charAt(0).toUpperCase() + word.substring(1);
    return word;
  }

  function t9Lookup(digits) {
    if (!digits) return [];
    var exact = T9_WORDS_BY_SEQ[digits] || [];
    var out = exact.slice(0);
    if (out.length < 6) {
      for (var s in T9_WORDS_BY_SEQ) {
        if (T9_WORDS_BY_SEQ.hasOwnProperty(s) && s !== digits && s.indexOf(digits) === 0) {
          var list = T9_WORDS_BY_SEQ[s];
          for (var k = 0; k < list.length && out.length < 8; k++) {
            out.push(list[k].substring(0, digits.length));
          }
        }
      }
    }
    if (out.length === 0) out.push(digits);
    return out;
  }

  function t9Render() {
    if (!t9Session) return;
    t9ModeBadge.textContent = t9Session.mode;
    var preview = t9Session.text;
    if (t9Session.mode === "T9" && t9Session.seq.length > 0) {
      var cands = t9Lookup(t9Session.seq);
      t9Session.cands = cands;
      if (t9Session.candIdx >= cands.length) t9Session.candIdx = 0;
      var curWord = t9ApplyCase(cands[t9Session.candIdx], t9Session.text.length === 0 ? "Abc" : "abc");
      preview += "[" + curWord + "]";
      t9CandsEl.innerHTML = "";
      for (var i = 0; i < cands.length; i++) {
        (function (idx, wordStr) {
          var b = document.createElement("button");
          b.className = "t9-cand" + (idx === t9Session.candIdx ? " sel" : "");
          b.textContent = wordStr;
          b.onclick = function () {
            t9Session.candIdx = idx;
            t9CommitSeq(false);
          };
          t9CandsEl.appendChild(b);
        })(i, cands[i]);
      }
    } else {
      var tapChar = "";
      if (t9Session.tapKey !== null) {
        var set = T9_MAP[t9Session.tapKey] || "";
        if (set) {
          tapChar = set.charAt(t9Session.tapIdx % set.length);
          if (t9Session.mode === "ABC" || (t9Session.mode === "Abc" && (t9Session.text.length === 0 || t9Session.text.charAt(t9Session.text.length - 1) === " "))) {
            tapChar = tapChar.toUpperCase();
          }
        }
      }
      preview += tapChar ? ("[" + tapChar + "]") : "|";
      t9CandsEl.innerHTML = "<span style='font-size:10.5px;color:#64748b;'>Mode " + t9Session.mode + " • # switch • * next/sym</span>";
    }
    t9Textarea.value = preview;
  }

  function t9CommitTap() {
    if (!t9Session || t9Session.tapKey === null) return;
    clearTimeout(t9Session.tapTimer);
    var set = T9_MAP[t9Session.tapKey] || "";
    if (set) {
      var ch = set.charAt(t9Session.tapIdx % set.length);
      if (t9Session.mode === "ABC" || (t9Session.mode === "Abc" && (t9Session.text.length === 0 || t9Session.text.charAt(t9Session.text.length - 1) === " "))) {
        ch = ch.toUpperCase();
      }
      if (t9Session.text.length < t9Session.maxSz) t9Session.text += ch;
    }
    t9Session.tapKey = null;
    t9Session.tapIdx = 0;
    t9Render();
  }

  function t9CommitSeq(addSpace) {
    if (!t9Session) return;
    if (t9Session.seq.length > 0) {
      var cands = t9Lookup(t9Session.seq);
      var word = t9ApplyCase(cands[t9Session.candIdx % cands.length], t9Session.text.length === 0 ? "Abc" : "abc");
      t9Session.text = (t9Session.text + word).substring(0, t9Session.maxSz);
      t9Session.seq = "";
      t9Session.candIdx = 0;
    }
    if (addSpace && t9Session.text.length < t9Session.maxSz) t9Session.text += " ";
    t9Render();
  }

  function t9HandleKey(code) {
    if (!t9Session) return false;
    if (code === MRE_CONST.VM_KEY_OK || code === MRE_CONST.VM_KEY_LEFT_SOFTKEY) {
      t9Close(true);
      return true;
    }
    if (code === MRE_CONST.VM_KEY_BACK || code === MRE_CONST.VM_KEY_RIGHT_SOFTKEY) {
      t9Close(false);
      return true;
    }
    if (code === MRE_CONST.VM_KEY_POUND) {
      t9CommitTap();
      t9CommitSeq(false);
      var mi = (T9_MODES.indexOf(t9Session.mode) + 1) % T9_MODES.length;
      t9Session.mode = T9_MODES[mi];
      t9Render();
      return true;
    }
    if (code === MRE_CONST.VM_KEY_CLEAR) {
      if (t9Session.tapKey !== null) {
        clearTimeout(t9Session.tapTimer);
        t9Session.tapKey = null;
      } else if (t9Session.seq.length > 0) {
        t9Session.seq = t9Session.seq.substring(0, t9Session.seq.length - 1);
        t9Session.candIdx = 0;
      } else if (t9Session.text.length > 0) {
        t9Session.text = t9Session.text.substring(0, t9Session.text.length - 1);
      }
      t9Render();
      return true;
    }
    if (code === MRE_CONST.VM_KEY_STAR) {
      if (t9Session.mode === "T9" && t9Session.seq.length > 0) {
        t9Session.candIdx = (t9Session.candIdx + 1) % Math.max(1, t9Session.cands.length);
        t9Render();
      } else {
        t9CommitTap();
        if (t9Session.text.length < t9Session.maxSz) t9Session.text += "*";
        t9Render();
      }
      return true;
    }
    if (code === MRE_CONST.VM_KEY_NUM0) {
      t9CommitTap();
      if (t9Session.mode === "123") {
        if (t9Session.text.length < t9Session.maxSz) t9Session.text += "0";
      } else {
        t9CommitSeq(true);
      }
      t9Render();
      return true;
    }
    if (code >= MRE_CONST.VM_KEY_NUM1 && code <= MRE_CONST.VM_KEY_NUM9) {
      var digit = code - MRE_CONST.VM_KEY_NUM0;
      if (t9Session.mode === "123") {
        if (t9Session.text.length < t9Session.maxSz) t9Session.text += String(digit);
        t9Render();
        return true;
      }
      if (t9Session.mode === "T9" && digit >= 2) {
        t9Session.seq += String(digit);
        t9Session.candIdx = 0;
        t9Render();
        return true;
      }
      if (t9Session.tapKey === digit) {
        t9Session.tapIdx++;
      } else {
        t9CommitTap();
        t9Session.tapKey = digit;
        t9Session.tapIdx = 0;
      }
      clearTimeout(t9Session.tapTimer);
      t9Session.tapTimer = setTimeout(t9CommitTap, 750);
      t9Render();
      return true;
    }
    return false;
  }

  function t9Close(accepted) {
    if (!t9Session) return;
    t9CommitTap();
    t9CommitSeq(false);
    var cb = t9Session.cb;
    var state = accepted ? 1 : 2;
    var text = accepted ? t9Session.text.substring(0, t9Session.maxSz) : "";
    t9Session = null;
    t9Modal.className = "t9-modal";
    if (runtime.app && cb) {
      var strPtr = runtime.mem.sharedMalloc((text.length + 1) * 2, false, 4);
      runtime.mem.writeWStr(strPtr, text, text.length + 1);
      runtime.cpu.pushCpu();
      runtime.cpu.runCpu(cb, [state, strPtr]);
      runtime.cpu.popCpu();
      runtime.mem.sharedFree(strPtr);
    }
  }

  document.getElementById("t9OkBtn").onclick = function () { t9Close(true); };
  document.getElementById("t9CancelBtn").onclick = function () { t9Close(false); };
  document.getElementById("t9ModeCycleBtn").onclick = function () { t9HandleKey(MRE_CONST.VM_KEY_POUND); };

  MreRuntime.prototype._promptInput = function (defStr, maxSz, cb) {
    t9Session = {
      text: String(defStr || "").substring(0, maxSz || 250),
      maxSz: maxSz || 250,
      cb: cb,
      mode: "T9",
      seq: "",
      cands: [],
      candIdx: 0,
      tapKey: null,
      tapIdx: 0,
      tapTimer: null
    };
    t9Modal.className = "t9-modal open";
    t9Render();
    return 0;
  };

  /* --- Key Dispatching (Repeat, Long Press, Echo, T9 Modal) --- */
  var KEY_CODE_BY_NAME = {
    "LSK": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "RSK": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
    "UP": MRE_CONST.VM_KEY_UP,
    "DOWN": MRE_CONST.VM_KEY_DOWN,
    "LEFT": MRE_CONST.VM_KEY_LEFT,
    "RIGHT": MRE_CONST.VM_KEY_RIGHT,
    "OK": MRE_CONST.VM_KEY_OK,
    "CLR": MRE_CONST.VM_KEY_CLEAR,
    "BACK": MRE_CONST.VM_KEY_BACK
  };
  var KEY_LABELS = {};
  KEY_LABELS[MRE_CONST.VM_KEY_LEFT_SOFTKEY] = "LSK";
  KEY_LABELS[MRE_CONST.VM_KEY_RIGHT_SOFTKEY] = "RSK";
  KEY_LABELS[MRE_CONST.VM_KEY_UP] = "UP";
  KEY_LABELS[MRE_CONST.VM_KEY_DOWN] = "DOWN";
  KEY_LABELS[MRE_CONST.VM_KEY_LEFT] = "LEFT";
  KEY_LABELS[MRE_CONST.VM_KEY_RIGHT] = "RIGHT";
  KEY_LABELS[MRE_CONST.VM_KEY_OK] = "OK";
  KEY_LABELS[MRE_CONST.VM_KEY_CLEAR] = "CLR";
  KEY_LABELS[MRE_CONST.VM_KEY_BACK] = "BACK";
  KEY_LABELS[MRE_CONST.VM_KEY_STAR] = "*";
  KEY_LABELS[MRE_CONST.VM_KEY_POUND] = "#";

  var heldKeys = {};
  var longPressTimers = {};
  var symKeyEcho = document.getElementById("symKeyEcho");

  function pressMreKey(code, label) {
    if (symKeyEcho) symKeyEcho.textContent = "Key: " + (label || KEY_LABELS[code] || (code >= 48 && code <= 57 ? String.fromCharCode(code) : code));
    if (t9Session) {
      t9HandleKey(code);
      return;
    }
    if (heldKeys[code]) {
      runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_REPEAT, code);
      return;
    }
    heldKeys[code] = true;
    runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code);
    longPressTimers[code] = setTimeout(function () {
      if (heldKeys[code]) runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_LONG_PRESS, code);
    }, 550);
  }

  function releaseMreKey(code) {
    if (t9Session) return;
    if (!heldKeys[code]) return;
    delete heldKeys[code];
    clearTimeout(longPressTimers[code]);
    delete longPressTimers[code];
    runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code);
  }

  var naviBtns = document.querySelectorAll(".navi-cluster [data-key]");
  for (var ni = 0; ni < naviBtns.length; ni++) {
    (function (btn) {
      var kName = btn.getAttribute("data-key");
      var code = KEY_CODE_BY_NAME[kName];
      btn.onmousedown = function () { btn.className += " pressed"; pressMreKey(code, kName); };
      btn.onmouseup = function () { btn.className = btn.className.replace(/\bpressed\b/g, ""); releaseMreKey(code); };
      btn.onmouseleave = function () { btn.className = btn.className.replace(/\bpressed\b/g, ""); releaseMreKey(code); };
      btn.ontouchstart = function (ev) { ev.preventDefault(); btn.className += " pressed"; pressMreKey(code, kName); };
      btn.ontouchend = function (ev) { ev.preventDefault(); btn.className = btn.className.replace(/\bpressed\b/g, ""); releaseMreKey(code); };
    })(naviBtns[ni]);
  }

  var t9Keys = [
    ["1", ".,?!", MRE_CONST.VM_KEY_NUM1], ["2", "abc", MRE_CONST.VM_KEY_NUM2], ["3", "def", MRE_CONST.VM_KEY_NUM3],
    ["4", "ghi", MRE_CONST.VM_KEY_NUM4],  ["5", "jkl", MRE_CONST.VM_KEY_NUM5], ["6", "mno", MRE_CONST.VM_KEY_NUM6],
    ["7", "pqrs", MRE_CONST.VM_KEY_NUM7], ["8", "tuv", MRE_CONST.VM_KEY_NUM8], ["9", "wxyz", MRE_CONST.VM_KEY_NUM9],
    ["*", "+ ✦", MRE_CONST.VM_KEY_STAR],  ["0", "␣", MRE_CONST.VM_KEY_NUM0],  ["#", "⇧", MRE_CONST.VM_KEY_POUND]
  ];
  var pad = document.getElementById("keypad");
  for (var i = 0; i < t9Keys.length; i++) {
    (function (numTxt, subTxt, code) {
      var btn = document.createElement("button");
      btn.className = "key-btn t9-key";
      btn.innerHTML = "<span class='num'>" + numTxt + "</span><span class='sub'>" + subTxt + "</span>";
      btn.onmousedown = function () { btn.className += " pressed"; pressMreKey(code, numTxt); };
      btn.onmouseup = function () { btn.className = btn.className.replace(/\bpressed\b/g, ""); releaseMreKey(code); };
      btn.onmouseleave = function () { btn.className = btn.className.replace(/\bpressed\b/g, ""); releaseMreKey(code); };
      btn.ontouchstart = function (ev) { ev.preventDefault(); btn.className += " pressed"; pressMreKey(code, numTxt); };
      btn.ontouchend = function (ev) { ev.preventDefault(); btn.className = btn.className.replace(/\bpressed\b/g, ""); releaseMreKey(code); };
      pad.appendChild(btn);
    })(t9Keys[i][0], t9Keys[i][1], t9Keys[i][2]);
  }

  var t9AzToggle = document.getElementById("t9AzToggle");
  var namedKeys = {
    "ArrowUp": MRE_CONST.VM_KEY_UP,
    "ArrowDown": MRE_CONST.VM_KEY_DOWN,
    "ArrowLeft": MRE_CONST.VM_KEY_LEFT,
    "ArrowRight": MRE_CONST.VM_KEY_RIGHT,
    "Enter": MRE_CONST.VM_KEY_OK,
    "SoftLeft": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "SoftRight": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
    "F1": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "F2": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
    "[": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "]": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
    "/": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "Backspace": MRE_CONST.VM_KEY_CLEAR,
    "Clear": MRE_CONST.VM_KEY_CLEAR,
    "Escape": MRE_CONST.VM_KEY_BACK,
    "*": MRE_CONST.VM_KEY_STAR,
    "#": MRE_CONST.VM_KEY_POUND,
    "0": MRE_CONST.VM_KEY_NUM0, "1": MRE_CONST.VM_KEY_NUM1, "2": MRE_CONST.VM_KEY_NUM2,
    "3": MRE_CONST.VM_KEY_NUM3, "4": MRE_CONST.VM_KEY_NUM4, "5": MRE_CONST.VM_KEY_NUM5,
    "6": MRE_CONST.VM_KEY_NUM6, "7": MRE_CONST.VM_KEY_NUM7, "8": MRE_CONST.VM_KEY_NUM8,
    "9": MRE_CONST.VM_KEY_NUM9
  };
  var codeKeys = {
    38: MRE_CONST.VM_KEY_UP, 40: MRE_CONST.VM_KEY_DOWN,
    37: MRE_CONST.VM_KEY_LEFT, 39: MRE_CONST.VM_KEY_RIGHT,
    13: MRE_CONST.VM_KEY_OK, 8: MRE_CONST.VM_KEY_CLEAR,
    27: MRE_CONST.VM_KEY_BACK, 112: MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    113: MRE_CONST.VM_KEY_RIGHT_SOFTKEY, 191: MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    48: MRE_CONST.VM_KEY_NUM0, 49: MRE_CONST.VM_KEY_NUM1, 50: MRE_CONST.VM_KEY_NUM2,
    51: MRE_CONST.VM_KEY_NUM3, 52: MRE_CONST.VM_KEY_NUM4, 53: MRE_CONST.VM_KEY_NUM5,
    54: MRE_CONST.VM_KEY_NUM6, 55: MRE_CONST.VM_KEY_NUM7, 56: MRE_CONST.VM_KEY_NUM8,
    57: MRE_CONST.VM_KEY_NUM9,
    96: MRE_CONST.VM_KEY_NUM0, 97: MRE_CONST.VM_KEY_NUM1, 98: MRE_CONST.VM_KEY_NUM2,
    99: MRE_CONST.VM_KEY_NUM3, 100: MRE_CONST.VM_KEY_NUM4, 101: MRE_CONST.VM_KEY_NUM5,
    102: MRE_CONST.VM_KEY_NUM6, 103: MRE_CONST.VM_KEY_NUM7, 104: MRE_CONST.VM_KEY_NUM8,
    105: MRE_CONST.VM_KEY_NUM9, 106: MRE_CONST.VM_KEY_STAR
  };

  function resolveKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return undefined;
    if (e.key && namedKeys[e.key] !== undefined) return namedKeys[e.key];
    if (t9AzToggle && t9AzToggle.checked && e.key) {
      var lc = e.key.toLowerCase();
      if (lc === " ") return MRE_CONST.VM_KEY_NUM0;
      if (CHAR_TO_T9[lc]) return MRE_CONST.VM_KEY_NUM0 + parseInt(CHAR_TO_T9[lc], 10);
    }
    return codeKeys[e.keyCode];
  }

  window.onkeydown = function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === "o") {
      e.preventDefault();
      vxpInput.click();
      return;
    }
    if (t9Session && e.key && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var ch = e.key;
      if (ch.length === 1 && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === " ")) {
        e.preventDefault();
        t9CommitTap();
        t9CommitSeq(false);
        if (t9Session.text.length < t9Session.maxSz) t9Session.text += ch;
        t9Render();
        return;
      }
    }
    if (!runtime.app && isKaiOS && (e.key === "Enter" || e.keyCode === 13 || e.key === "SoftLeft")) {
      e.preventDefault();
      vxpInput.click();
      return;
    }
    var k = resolveKey(e);
    if (k !== undefined) {
      e.preventDefault();
      pressMreKey(k);
    }
  };

  window.onkeyup = function (e) {
    var k = resolveKey(e);
    if (k !== undefined) {
      e.preventDefault();
      releaseMreKey(k);
    }
  };

  window.addEventListener("blur", function () {
    for (var k in heldKeys) {
      if (heldKeys.hasOwnProperty(k)) releaseMreKey(parseInt(k, 10));
    }
  });

  /* --- Mouse & Touch Pen Input --- */
  var penDown = false;
  function canvasPos(clientX, clientY) {
    var r = canvas.getBoundingClientRect();
    var x = Math.floor((clientX - r.left) * MRE_CONST.SCREEN_WIDTH / r.width);
    var y = Math.floor((clientY - r.top) * MRE_CONST.SCREEN_HEIGHT / r.height);
    if (x < 0) x = 0; else if (x >= MRE_CONST.SCREEN_WIDTH) x = MRE_CONST.SCREEN_WIDTH - 1;
    if (y < 0) y = 0; else if (y >= MRE_CONST.SCREEN_HEIGHT) y = MRE_CONST.SCREEN_HEIGHT - 1;
    return [x, y];
  }
  canvas.onmousedown = function (e) {
    penDown = true;
    var p = canvasPos(e.clientX, e.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_TAP, p[0], p[1]);
  };
  canvas.onmousemove = function (e) {
    if (!penDown) return;
    var p = canvasPos(e.clientX, e.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_MOVE, p[0], p[1]);
  };
  window.addEventListener("mouseup", function (e) {
    if (!penDown) return;
    penDown = false;
    var p = canvasPos(e.clientX, e.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_RELEASE, p[0], p[1]);
  });

  canvas.addEventListener("touchstart", function (e) {
    if (!e.touches || !e.touches.length) return;
    e.preventDefault();
    penDown = true;
    var t = e.touches[0];
    var p = canvasPos(t.clientX, t.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_TAP, p[0], p[1]);
  }, false);
  canvas.addEventListener("touchmove", function (e) {
    if (!penDown || !e.touches || !e.touches.length) return;
    e.preventDefault();
    var t = e.touches[0];
    var p = canvasPos(t.clientX, t.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_MOVE, p[0], p[1]);
  }, false);
  canvas.addEventListener("touchend", function (e) {
    if (!penDown) return;
    e.preventDefault();
    penDown = false;
    var t = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0] : null;
    var p = t ? canvasPos(t.clientX, t.clientY) : [0, 0];
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_RELEASE, p[0], p[1]);
  }, false);

  /* --- Per-App FPS UI Binding --- */
  var fpsSelect = document.getElementById("fpsSelect");
  var fpsCustom = document.getElementById("fpsCustom");
  var fpsMode = document.getElementById("fpsMode");
  var fpsReadout = document.getElementById("fpsReadout");

  function applyUiFps() {
    var val = fpsSelect.value;
    var fps = 0;
    if (val === "custom") {
      fpsCustom.style.display = "inline-block";
      fps = parseInt(fpsCustom.value, 10) || 30;
    } else {
      fpsCustom.style.display = "none";
      fps = parseInt(val, 10) || 0;
    }
    runtime.setAppFps(fps, fpsMode.value, false);
  }

  fpsSelect.onchange = applyUiFps;
  fpsCustom.onchange = applyUiFps;
  fpsCustom.oninput = applyUiFps;
  fpsMode.onchange = applyUiFps;

  runtime.onFpsConfigLoaded = function (fps, mode) {
    fpsMode.value = mode || "force";
    var presets = ["0", "10", "15", "20", "25", "30", "45", "60"];
    var s = String(fps || 0);
    if (presets.indexOf(s) !== -1) {
      fpsSelect.value = s;
      fpsCustom.style.display = "none";
    } else {
      fpsSelect.value = "custom";
      fpsCustom.value = s;
      fpsCustom.style.display = "inline-block";
    }
    fpsReadout.textContent = "-- fps";
  };

  runtime.onFpsMeasure = function (actual, stats) {
    fpsReadout.textContent = actual + " fps" + (stats ? (" | " + stats) : "");
  };

  /* --- Smooth Main Loop --- */
  var raf = window.requestAnimationFrame || function (cb) { return setTimeout(cb, 16); };
  var lastTickMs = 0;
  function emuLoop() {
    var fps = runtime.targetFps || 0;
    if (!paused) {
      if (fps > 0) {
        var step = 1000 / fps;
        var now = Date.now();
        if (now - lastTickMs >= step - 2) {
          lastTickMs = now;
          runtime.tick();
        }
      } else {
        runtime.tick();
      }
    }
    if (fps > 0 && fps !== 30 && fps !== 60) {
      setTimeout(emuLoop, Math.max(4, Math.floor(1000 / fps)));
    } else {
      raf(emuLoop);
    }
  }
  emuLoop();
  updateSymbianHeader();

  appendLog("Ready (Symbian Light Mode). Load or drag & drop a .vxp file.");
})();
