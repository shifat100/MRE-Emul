(function () {
  "use strict";

  var ua = (navigator.userAgent || "").toUpperCase();
  var isKaiOS = (ua.indexOf("KAIOS") !== -1);
  var isIOS = /IPAD|IPHONE|IPOD/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var isCompact = isKaiOS || isIOS || (window.innerWidth <= 600);

  var symbianActive = isIOS || isKaiOS || isCompact;

  var logEl = document.getElementById("log");
  var canvas = document.getElementById("screen");
  var deviceCol = document.querySelector(".device-col");
  var symCanvasStage = document.getElementById("symCanvasStage");
  var vxpInput = document.getElementById("vxpFile");
  var fontInput = document.getElementById("fontFile");

  // On iOS, accept=".vxp" often grays out files in the iOS Files picker
  if (isIOS) {
    vxpInput.removeAttribute("accept");
  }

  if (isKaiOS) {
    document.body.className += " kaios-mode";
  }

  function appendLog(msg) {
    if (isKaiOS) return;
    logEl.textContent += msg + "\n";
    logEl.scrollTop = logEl.scrollHeight;
  }

  /* ================= Runtime Management ================= */
  var cachedUnifont = null;
  var emuRunning = false;
  var runtime = createRuntime();

  function createRuntime() {
    var rt = new MreRuntime(canvas, appendLog);
    if (cachedUnifont) rt.unifontBin = cachedUnifont;

    rt.onFpsConfigLoaded = function (fps, mode) {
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

    rt.onFpsMeasure = function (actual, stats) {
      fpsReadout.textContent = actual + " fps" + (stats ? (" | " + stats) : "");
    };
    return rt;
  }

  function resetRuntime() {
    emuRunning = false;
    try {
      if (runtime && typeof runtime.stop === "function") runtime.stop();
    } catch (e) {}
    var ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    runtime = createRuntime();
  }

  function launchBytes(uint8Bytes, fileName, displayName) {
    resetRuntime();
    document.body.className = document.body.className.replace(/\bno-app\b/g, "");
    runtime.launch(uint8Bytes, fileName);
    emuRunning = true;
    currentRunningName = displayName || fileName;
    if (symbianActive) {
      showSymbianRunner(currentRunningName);
    }
  }

  /* ================= Mode Switching (Desktop <-> Symbian UI) ================= */
  function syncCanvasLocation() {
    if (symbianActive) {
      if (canvas.parentNode !== symCanvasStage) {
        symCanvasStage.appendChild(canvas);
      }
      if (document.body.className.indexOf("symbian-mode") === -1) {
        document.body.className += " symbian-mode";
      }
    } else {
      if (canvas.parentNode !== deviceCol) {
        deviceCol.insertBefore(canvas, deviceCol.firstChild);
      }
      document.body.className = document.body.className.replace(/\bsymbian-mode\b/g, "");
    }
  }

  document.getElementById("toggleSymbianBtn").onclick = function () {
    symbianActive = !symbianActive;
    syncCanvasLocation();
    if (symbianActive) {
      if (emuRunning) showSymbianRunner(currentRunningName);
      else showSymbianApps();
    }
  };

  /* ================= File Loading + IndexedDB Install ================= */
  function handleSelectedVxpFile(file) {
    if (!file) return;
    if (!/\.vxp$/i.test(file.name)) {
      appendLog("Warning: Selected file does not end with .vxp (" + file.name + ")");
    }
    var reader = new FileReader();
    reader.onload = function (ev) {
      var bytes = new Uint8Array(ev.target.result);
      VxpStore.installFile(bytes, file.name, function (err, record) {
        if (err) {
          appendLog("IndexedDB save warning: " + err.message);
          launchBytes(bytes, file.name, file.name);
          return;
        }
        appendLog("Installed to IndexedDB: " + record.name + " (" + record.fileName + ")");
        refreshInstalledApps(record.id, function () {
          if (symbianActive) {
            if (!emuRunning) {
              // Stay on list or ask? Symbian installs and highlights or opens directly:
              showSymbianDialog(
                "Installed",
                "'" + escapeHtml(record.name) + "' installed successfully. Open now?",
                [
                  { label: "Open", primary: true, action: function () { openInstalledApp(record); } },
                  { label: "Later", action: function () {} }
                ]
              );
            }
          } else {
            launchBytes(bytes, record.fileName, record.name);
          }
        });
      });
    };
    reader.readAsArrayBuffer(file);
  }

  vxpInput.onchange = function (e) {
    if (e.target.files && e.target.files[0]) {
      handleSelectedVxpFile(e.target.files[0]);
      vxpInput.value = "";
    }
  };

  window.ondragover = function (e) { e.preventDefault(); };
  window.ondrop = function (e) {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files.length) {
      handleSelectedVxpFile(e.dataTransfer.files[0]);
    }
  };

  fontInput.onchange = function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      cachedUnifont = new Uint8Array(ev.target.result);
      runtime.unifontBin = cachedUnifont;
      appendLog("Loaded Unifont (" + cachedUnifont.length + " bytes)");
    };
    reader.readAsArrayBuffer(file);
  };

  /* ================= Desktop Toolbar & Keypad ================= */
  function takeScreenshot() {
    var a = document.createElement("a");
    a.download = "mremu_screenshot.png";
    a.href = canvas.toDataURL("image/png");
    a.click();
  }

  function clearAppSaves() {
    var keys = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf("mremu_es5_vfs_") === 0) keys.push(k);
    }
    for (var j = 0; j < keys.length; j++) localStorage.removeItem(keys[j]);
    runtime.vfs = {};
    appendLog("Cleared " + keys.length + " saved file(s).");
    return keys.length;
  }

  document.getElementById("shotBtn").onclick = takeScreenshot;
  document.getElementById("dumpBtn").onclick = function () {
    if (runtime.cpu && runtime.cpu.dumpState) runtime.cpu.dumpState("MANUAL DUMP");
  };
  document.getElementById("clearSavesBtn").onclick = clearAppSaves;
  document.getElementById("clearLogBtn").onclick = function () { logEl.textContent = ""; };
  document.getElementById("scanKeysBtn").onclick = function () {
    if (runtime.scanKeyHandlerConstants) runtime.scanKeyHandlerConstants();
  };
  document.getElementById("copyLogBtn").onclick = function () {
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

  var buttons = [
    ["LSK", MRE_CONST.VM_KEY_LEFT_SOFTKEY], ["UP", MRE_CONST.VM_KEY_UP], ["RSK", MRE_CONST.VM_KEY_RIGHT_SOFTKEY],
    ["LEFT", MRE_CONST.VM_KEY_LEFT], ["OK", MRE_CONST.VM_KEY_OK], ["RIGHT", MRE_CONST.VM_KEY_RIGHT],
    ["CLR", MRE_CONST.VM_KEY_CLEAR], ["DOWN", MRE_CONST.VM_KEY_DOWN], ["BACK", MRE_CONST.VM_KEY_BACK],
    ["1", MRE_CONST.VM_KEY_NUM1], ["2", MRE_CONST.VM_KEY_NUM2], ["3", MRE_CONST.VM_KEY_NUM3],
    ["4", MRE_CONST.VM_KEY_NUM4], ["5", MRE_CONST.VM_KEY_NUM5], ["6", MRE_CONST.VM_KEY_NUM6],
    ["7", MRE_CONST.VM_KEY_NUM7], ["8", MRE_CONST.VM_KEY_NUM8], ["9", MRE_CONST.VM_KEY_NUM9],
    ["*", MRE_CONST.VM_KEY_STAR], ["0", MRE_CONST.VM_KEY_NUM0], ["#", MRE_CONST.VM_KEY_POUND]
  ];
  var pad = document.getElementById("keypad");
  for (var bi = 0; bi < buttons.length; bi++) {
    (function (label, code) {
      var btn = document.createElement("button");
      btn.textContent = label;
      btn.onmousedown = function () { runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code); };
      btn.onmouseup = function () { runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code); };
      btn.ontouchstart = function (ev) { ev.preventDefault(); runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code); };
      btn.ontouchend = function (ev) { ev.preventDefault(); runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code); };
      pad.appendChild(btn);
    })(buttons[bi][0], buttons[bi][1]);
  }

  /* ================= FPS Controls ================= */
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

  /* ================= Mouse & iOS Touch Pen Input ================= */
  var penDown = false;
  function canvasPos(clientX, clientY) {
    var r = canvas.getBoundingClientRect();
    return [
      Math.floor((clientX - r.left) * MRE_CONST.SCREEN_WIDTH / r.width),
      Math.floor((clientY - r.top) * MRE_CONST.SCREEN_HEIGHT / r.height)
    ];
  }

  canvas.onmousedown = function (e) {
    if (!emuRunning) return;
    penDown = true;
    var p = canvasPos(e.clientX, e.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_TAP, p[0], p[1]);
  };
  canvas.onmousemove = function (e) {
    if (!penDown || !emuRunning) return;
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
    if (!emuRunning || !e.touches.length) return;
    e.preventDefault();
    penDown = true;
    var t = e.touches[0];
    var p = canvasPos(t.clientX, t.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_TAP, p[0], p[1]);
  }, { passive: false });

  canvas.addEventListener("touchmove", function (e) {
    if (!penDown || !emuRunning || !e.touches.length) return;
    e.preventDefault();
    var t = e.touches[0];
    var p = canvasPos(t.clientX, t.clientY);
    runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_MOVE, p[0], p[1]);
  }, { passive: false });

  canvas.addEventListener("touchend", function (e) {
    if (!penDown) return;
    e.preventDefault();
    penDown = false;
    var t = e.changedTouches[0];
    if (t) {
      var p = canvasPos(t.clientX, t.clientY);
      runtime.pushPenEvent(MRE_CONST.VM_PEN_EVENT_RELEASE, p[0], p[1]);
    }
  }, { passive: false });

  /* ================= Symbian S60 UI Controller ================= */
  var symClockEl = document.getElementById("symClock");
  var symTitleEl = document.getElementById("symTitle");
  var symAppCountEl = document.getElementById("symAppCount");
  var symAppsView = document.getElementById("symAppsView");
  var symRunnerView = document.getElementById("symRunnerView");
  var symAppListEl = document.getElementById("symAppList");
  var symEmptyStateEl = document.getElementById("symEmptyState");
  var symVpadEl = document.getElementById("symVpad");
  var symNumpadEl = document.getElementById("symNumpad");
  var symMenuBackdrop = document.getElementById("symMenuBackdrop");
  var symMenuHeader = document.getElementById("symMenuHeader");
  var symMenuItemsEl = document.getElementById("symMenuItems");
  var symDialogBackdrop = document.getElementById("symDialogBackdrop");
  var symDialogTitle = document.getElementById("symDialogTitle");
  var symDialogBody = document.getElementById("symDialogBody");
  var symDialogActions = document.getElementById("symDialogActions");
  var symLskBtn = document.getElementById("symLskBtn");
  var symCskBtn = document.getElementById("symCskBtn");
  var symRskBtn = document.getElementById("symRskBtn");

  var installedApps = [];
  var selectedIndex = 0;
  var viewMode = "list"; // "list" | "grid"
  var sortMode = "recent"; // "recent" | "name" | "played"
  var keypadMode = "full"; // "full" | "dpad" | "hidden"
  var currentScreen = "apps"; // "apps" | "runner"
  var currentRunningName = "";
  var menuStack = [];
  var activeDialog = null;

  function updateClock() {
    var d = new Date();
    var h = d.getHours();
    var m = d.getMinutes();
    symClockEl.textContent = (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
  }
  updateClock();
  setInterval(updateClock, 15000);

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }

  function applySort(list) {
    list.sort(function (a, b) {
      if (sortMode === "name") {
        return (a.name || "").toLowerCase().localeCompare((b.name || "").toLowerCase());
      }
      if (sortMode === "played") {
        return (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0);
      }
      return (b.installedAt || 0) - (a.installedAt || 0);
    });
  }

  function refreshInstalledApps(selectId, cb) {
    VxpStore.getAll(function (err, list) {
      installedApps = list || [];
      applySort(installedApps);
      if (selectId) {
        for (var i = 0; i < installedApps.length; i++) {
          if (installedApps[i].id === selectId) { selectedIndex = i; break; }
        }
      }
      if (selectedIndex >= installedApps.length) {
        selectedIndex = Math.max(0, installedApps.length - 1);
      }
      renderAppList();
      if (cb) cb();
    });
  }

  function renderAppList() {
    symAppCountEl.textContent = String(installedApps.length);
    symAppListEl.className = "sym-app-list" + (viewMode === "grid" ? " grid-mode" : "");
    symAppListEl.innerHTML = "";

    if (installedApps.length === 0) {
      symEmptyStateEl.className = "sym-empty-state visible";
      updateSoftkeys();
      return;
    }
    symEmptyStateEl.className = "sym-empty-state";

    for (var i = 0; i < installedApps.length; i++) {
      (function (idx, app) {
        var row = document.createElement("div");
        row.className = "sym-app-item" + (idx === selectedIndex ? " selected" : "");

        var img = document.createElement("img");
        img.className = "sym-app-icon";
        img.alt = app.name;
        img.src = app.iconDataUrl || "";
        row.appendChild(img);

        var meta = document.createElement("div");
        meta.className = "sym-app-meta";

        var nm = document.createElement("div");
        nm.className = "sym-app-name";
        nm.textContent = app.name || app.fileName;
        meta.appendChild(nm);

        var subParts = [];
        if (app.version) subParts.push(app.version);
        if (app.resolution) subParts.push(app.resolution);
        subParts.push(formatBytes(app.size || 0));
        if (app.developer) subParts.push(app.developer);

        var sub = document.createElement("div");
        sub.className = "sym-app-sub";
        sub.textContent = subParts.join(" \u2022 ");
        meta.appendChild(sub);

        row.appendChild(meta);

        var chev = document.createElement("span");
        chev.className = "sym-app-chevron";
        chev.innerHTML = "&#9656;";
        row.appendChild(chev);

        row.onclick = function () {
          if (selectedIndex === idx) {
            openInstalledApp(app);
          } else {
            selectedIndex = idx;
            renderAppList();
          }
        };

        symAppListEl.appendChild(row);
      })(i, installedApps[i]);
    }

    var selectedEl = symAppListEl.children[selectedIndex];
    if (selectedEl && selectedEl.scrollIntoView) {
      try { selectedEl.scrollIntoView({ block: "nearest" }); } catch (e) {}
    }
    updateSoftkeys();
  }

  function openInstalledApp(app) {
    if (!app || !app.data) return;
    VxpStore.updateApp(app.id, { lastPlayedAt: Date.now() });
    var bytes = new Uint8Array(app.data);
    launchBytes(bytes, app.fileName, app.name);
  }

  function applyKeypadVisibility() {
    if (isKaiOS || keypadMode === "hidden") {
      symVpadEl.className = "sym-vpad hidden";
    } else if (keypadMode === "dpad") {
      symVpadEl.className = "sym-vpad";
      symNumpadEl.className = "sym-numpad collapsed";
    } else {
      symVpadEl.className = "sym-vpad";
      symNumpadEl.className = "sym-numpad";
    }
  }

  function showSymbianApps() {
    currentScreen = "apps";
    symTitleEl.textContent = "Applications";
    symAppsView.className = "sym-view sym-apps-view active";
    symRunnerView.className = "sym-view sym-runner-view";
    refreshInstalledApps();
    updateSoftkeys();
  }

  function showSymbianRunner(appName) {
    currentScreen = "runner";
    symTitleEl.textContent = appName || "Running App";
    symAppsView.className = "sym-view sym-apps-view";
    symRunnerView.className = "sym-view sym-runner-view active";
    applyKeypadVisibility();
    updateSoftkeys();
  }

  /* ================= Contextual Softkeys & Cascading Menus ================= */
  function updateSoftkeys() {
    if (activeDialog) {
      symLskBtn.textContent = "Select";
      symCskBtn.textContent = "";
      symRskBtn.textContent = "Cancel";
      return;
    }
    if (menuStack.length > 0) {
      symLskBtn.textContent = "Select";
      symCskBtn.textContent = "OK";
      symRskBtn.textContent = menuStack.length > 1 ? "Back" : "Cancel";
      return;
    }
    if (currentScreen === "runner") {
      symLskBtn.textContent = "Options";
      symCskBtn.textContent = "Keypad";
      symRskBtn.textContent = "Close";
    } else {
      symLskBtn.textContent = "Options";
      symCskBtn.textContent = installedApps.length > 0 ? "Open" : "Install";
      symRskBtn.textContent = symbianActive && !isIOS && !isKaiOS ? "Desktop" : "Info";
    }
  }

  function buildAppsRootMenu() {
    var sel = installedApps[selectedIndex] || null;
    var items = [];

    if (sel) {
      items.push({
        label: "Open",
        action: function () { closeAllMenus(); openInstalledApp(sel); }
      });
    }

    items.push({
      label: "Install .vxp",
      action: function () { closeAllMenus(); vxpInput.click(); }
    });

    items.push({
      label: "Manage App",
      disabled: !sel,
      submenu: function () {
        return {
          title: "Manage App",
          items: [
            {
              label: "App Details",
              action: function () {
                closeAllMenus();
                showAppDetailsDialog(sel);
              }
            },
            {
              label: "Rename",
              action: function () {
                closeAllMenus();
                showRenameDialog(sel);
              }
            },
            {
              label: "Uninstall",
              action: function () {
                closeAllMenus();
                showUninstallDialog(sel);
              }
            }
          ]
        };
      }
    });

    items.push({
      label: "View",
      submenu: function () {
        return {
          title: "View",
          items: [
            {
              label: "List View",
              checked: viewMode === "list",
              action: function () { viewMode = "list"; closeAllMenus(); renderAppList(); }
            },
            {
              label: "Grid View",
              checked: viewMode === "grid",
              action: function () { viewMode = "grid"; closeAllMenus(); renderAppList(); }
            },
            {
              label: "Sort By",
              submenu: function () {
                return {
                  title: "Sort By",
                  items: [
                    {
                      label: "Recently Installed",
                      checked: sortMode === "recent",
                      action: function () { sortMode = "recent"; closeAllMenus(); refreshInstalledApps(sel && sel.id); }
                    },
                    {
                      label: "App Name (A-Z)",
                      checked: sortMode === "name",
                      action: function () { sortMode = "name"; closeAllMenus(); refreshInstalledApps(sel && sel.id); }
                    },
                    {
                      label: "Recently Played",
                      checked: sortMode === "played",
                      action: function () { sortMode = "played"; closeAllMenus(); refreshInstalledApps(sel && sel.id); }
                    }
                  ]
                };
              }
            }
          ]
        };
      }
    });

    items.push(buildSettingsSubmenuItem());

    items.push({
      label: "About MREmu",
      action: function () { closeAllMenus(); showAboutDialog(); }
    });

    return { title: "Options", items: items };
  }

  function buildRunnerRootMenu() {
    var items = [
      {
        label: "Resume App",
        action: function () { closeAllMenus(); }
      },
      {
        label: "Keypad & Controls",
        submenu: function () {
          return {
            title: "Keypad & Controls",
            items: [
              {
                label: "Full Keypad + D-Pad",
                checked: keypadMode === "full",
                action: function () { keypadMode = "full"; applyKeypadVisibility(); closeAllMenus(); }
              },
              {
                label: "D-Pad Only",
                checked: keypadMode === "dpad",
                action: function () { keypadMode = "dpad"; applyKeypadVisibility(); closeAllMenus(); }
              },
              {
                label: "Hide Keypad",
                checked: keypadMode === "hidden",
                action: function () { keypadMode = "hidden"; applyKeypadVisibility(); closeAllMenus(); }
              },
              {
                label: "Send SoftLeft (LSK)",
                action: function () { closeAllMenus(); pulseKey(MRE_CONST.VM_KEY_LEFT_SOFTKEY); }
              },
              {
                label: "Send SoftRight (RSK)",
                action: function () { closeAllMenus(); pulseKey(MRE_CONST.VM_KEY_RIGHT_SOFTKEY); }
              },
              {
                label: "Send Back",
                action: function () { closeAllMenus(); pulseKey(MRE_CONST.VM_KEY_BACK); }
              }
            ]
          };
        }
      },
      {
        label: "Speed / FPS",
        submenu: function () {
          var curFps = runtime.targetFps || 0;
          var curMode = fpsMode.value || "force";
          return {
            title: "Speed / FPS",
            items: [
              { label: "Auto (Native)", checked: curFps === 0, action: function () { setFpsPreset(0); closeAllMenus(); } },
              { label: "15 FPS", checked: curFps === 15, action: function () { setFpsPreset(15); closeAllMenus(); } },
              { label: "20 FPS", checked: curFps === 20, action: function () { setFpsPreset(20); closeAllMenus(); } },
              { label: "30 FPS", checked: curFps === 30, action: function () { setFpsPreset(30); closeAllMenus(); } },
              { label: "60 FPS", checked: curFps === 60, action: function () { setFpsPreset(60); closeAllMenus(); } },
              {
                label: "Timer Mode",
                submenu: function () {
                  return {
                    title: "Timer Mode",
                    items: [
                      {
                        label: "Force Timer",
                        checked: curMode === "force",
                        action: function () { fpsMode.value = "force"; applyUiFps(); closeAllMenus(); }
                      },
                      {
                        label: "Cap Only",
                        checked: curMode === "cap",
                        action: function () { fpsMode.value = "cap"; applyUiFps(); closeAllMenus(); }
                      }
                    ]
                  };
                }
              }
            ]
          };
        }
      },
      {
        label: "Tools",
        submenu: function () {
          return {
            title: "Tools",
            items: [
              {
                label: "Take Screenshot",
                action: function () { closeAllMenus(); takeScreenshot(); }
              },
              {
                label: "Load Unifont (.bin)",
                action: function () { closeAllMenus(); fontInput.click(); }
              },
              {
                label: "Scan Keys",
                action: function () {
                  closeAllMenus();
                  if (runtime.scanKeyHandlerConstants) runtime.scanKeyHandlerConstants();
                }
              },
              {
                label: "CPU Dump",
                action: function () {
                  closeAllMenus();
                  if (runtime.cpu && runtime.cpu.dumpState) runtime.cpu.dumpState("MANUAL DUMP");
                }
              }
            ]
          };
        }
      },
      buildSettingsSubmenuItem(),
      {
        label: "Close App",
        action: function () {
          closeAllMenus();
          resetRuntime();
          showSymbianApps();
        }
      }
    ];
    return { title: "App Options", items: items };
  }

  function buildSettingsSubmenuItem() {
    return {
      label: "Settings",
      submenu: function () {
        return {
          title: "Settings",
          items: [
            {
              label: "Load Unifont (.bin)",
              action: function () { closeAllMenus(); fontInput.click(); }
            },
            {
              label: "Virtual Keypad",
              submenu: function () {
                return {
                  title: "Virtual Keypad",
                  items: [
                    { label: "Full Keypad", checked: keypadMode === "full", action: function () { keypadMode = "full"; applyKeypadVisibility(); closeAllMenus(); } },
                    { label: "D-Pad Only", checked: keypadMode === "dpad", action: function () { keypadMode = "dpad"; applyKeypadVisibility(); closeAllMenus(); } },
                    { label: "Hidden", checked: keypadMode === "hidden", action: function () { keypadMode = "hidden"; applyKeypadVisibility(); closeAllMenus(); } }
                  ]
                };
              }
            },
            {
              label: "Clear App Saves",
              action: function () {
                closeAllMenus();
                var n = clearAppSaves();
                showSymbianDialog("Saves Cleared", "Cleared " + n + " saved VFS file(s).", [{ label: "OK", primary: true }]);
              }
            }
          ]
        };
      }
    };
  }

  function setFpsPreset(fps) {
    fpsSelect.value = String(fps);
    fpsCustom.style.display = "none";
    runtime.setAppFps(fps, fpsMode.value, false);
  }

  function openMenu(menuDef) {
    menuDef.activeIndex = 0;
    menuStack.push(menuDef);
    renderCurrentMenu();
  }

  function popMenu() {
    if (menuStack.length > 0) menuStack.pop();
    if (menuStack.length === 0) {
      symMenuBackdrop.className = "sym-menu-backdrop";
    } else {
      renderCurrentMenu();
    }
    updateSoftkeys();
  }

  function closeAllMenus() {
    menuStack = [];
    symMenuBackdrop.className = "sym-menu-backdrop";
    updateSoftkeys();
  }

  function renderCurrentMenu() {
    if (menuStack.length === 0) return;
    var cur = menuStack[menuStack.length - 1];
    var crumbs = [];
    for (var c = 0; c < menuStack.length; c++) crumbs.push(menuStack[c].title);
    symMenuHeader.textContent = crumbs.join(" > ");
    symMenuItemsEl.innerHTML = "";

    for (var i = 0; i < cur.items.length; i++) {
      (function (idx, item) {
        var row = document.createElement("div");
        var cls = "sym-menu-item";
        if (idx === cur.activeIndex) cls += " active";
        if (item.disabled) cls += " disabled";
        row.className = cls;

        var lbl = document.createElement("span");
        lbl.textContent = item.label;
        row.appendChild(lbl);

        var badge = document.createElement("span");
        badge.className = "sym-menu-badge";
        if (item.submenu) badge.innerHTML = "&#9656;";
        else if (item.checked) badge.innerHTML = "&#10003;";
        row.appendChild(badge);

        row.onclick = function (ev) {
          ev.stopPropagation();
          if (item.disabled) return;
          cur.activeIndex = idx;
          if (item.submenu) {
            openMenu(item.submenu());
          } else if (item.action) {
            item.action();
          }
        };

        symMenuItemsEl.appendChild(row);
      })(i, cur.items[i]);
    }

    symMenuBackdrop.className = "sym-menu-backdrop open";
    updateSoftkeys();
  }

  symMenuBackdrop.onclick = function (e) {
    if (e.target === symMenuBackdrop) closeAllMenus();
  };

  /* ================= Symbian Dialogs ================= */
  function showSymbianDialog(title, bodyHtml, actions) {
    activeDialog = { actions: actions || [] };
    symDialogTitle.textContent = title;
    symDialogBody.innerHTML = bodyHtml;
    symDialogActions.innerHTML = "";

    for (var i = 0; i < activeDialog.actions.length; i++) {
      (function (act) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = act.label;
        if (act.primary) btn.className = "primary";
        btn.onclick = function () {
          closeSymbianDialog();
          if (act.action) act.action();
        };
        symDialogActions.appendChild(btn);
      })(activeDialog.actions[i]);
    }
    symDialogBackdrop.className = "sym-dialog-backdrop open";
    updateSoftkeys();
  }

  function closeSymbianDialog() {
    activeDialog = null;
    symDialogBackdrop.className = "sym-dialog-backdrop";
    updateSoftkeys();
  }

  function showAppDetailsDialog(app) {
    if (!app) return;
    var html = "" +
      "<b>Name:</b> " + escapeHtml(app.name) + "<br>" +
      "<b>File:</b> " + escapeHtml(app.fileName) + "<br>" +
      (app.developer ? ("<b>Developer:</b> " + escapeHtml(app.developer) + "<br>") : "") +
      (app.version ? ("<b>Version:</b> " + escapeHtml(app.version) + "<br>") : "") +
      "<b>Resolution:</b> " + escapeHtml(app.resolution || "240x320") + "<br>" +
      "<b>Size:</b> " + formatBytes(app.size || 0);
    showSymbianDialog("App Details", html, [{ label: "OK", primary: true }]);
  }

  function showRenameDialog(app) {
    if (!app) return;
    var html = "Enter new display name:<input type=\"text\" id=\"symRenameInput\" value=\"" + escapeHtml(app.name) + "\">";
    showSymbianDialog("Rename App", html, [
      {
        label: "Save",
        primary: true,
        action: function () {
          var inp = document.getElementById("symRenameInput");
          var val = inp ? inp.value.replace(/^\s+|\s+$/g, "") : "";
          if (val) {
            VxpStore.updateApp(app.id, { name: val }, function () {
              refreshInstalledApps(app.id);
            });
          }
        }
      },
      { label: "Cancel" }
    ]);
  }

  function showUninstallDialog(app) {
    if (!app) return;
    showSymbianDialog(
      "Uninstall",
      "Remove <b>" + escapeHtml(app.name) + "</b> from browser storage?",
      [
        {
          label: "Delete",
          primary: true,
          action: function () {
            VxpStore.removeApp(app.id, function () {
              refreshInstalledApps();
            });
          }
        },
        { label: "Cancel" }
      ]
    );
  }

  function showAboutDialog() {
    showSymbianDialog(
      "MREmu S60",
      "MREmu ES5 Runtime<br>Installed apps are stored persistently in IndexedDB with original VXP name and icon.",
      [{ label: "OK", primary: true }]
    );
  }

  /* ================= Softkey & Virtual Keypad Events ================= */
  symLskBtn.onclick = function () {
    if (activeDialog) {
      if (activeDialog.actions[0]) {
        var fn = activeDialog.actions[0].action;
        closeSymbianDialog();
        if (fn) fn();
      }
      return;
    }
    if (menuStack.length > 0) {
      var cur = menuStack[menuStack.length - 1];
      var item = cur.items[cur.activeIndex];
      if (item && !item.disabled) {
        if (item.submenu) openMenu(item.submenu());
        else if (item.action) item.action();
      }
      return;
    }
    if (currentScreen === "runner") openMenu(buildRunnerRootMenu());
    else openMenu(buildAppsRootMenu());
  };

  symCskBtn.onclick = function () {
    if (activeDialog) return;
    if (menuStack.length > 0) {
      symLskBtn.onclick();
      return;
    }
    if (currentScreen === "runner") {
      // Cycle keypad mode quickly
      keypadMode = (keypadMode === "full") ? "dpad" : (keypadMode === "dpad" ? "hidden" : "full");
      applyKeypadVisibility();
    } else {
      if (installedApps.length > 0) openInstalledApp(installedApps[selectedIndex]);
      else vxpInput.click();
    }
  };

  symRskBtn.onclick = function () {
    if (activeDialog) {
      closeSymbianDialog();
      return;
    }
    if (menuStack.length > 0) {
      popMenu();
      return;
    }
    if (currentScreen === "runner") {
      resetRuntime();
      showSymbianApps();
    } else {
      if (!isIOS && !isKaiOS) {
        symbianActive = false;
        syncCanvasLocation();
      } else {
        showAboutDialog();
      }
    }
  };

  document.getElementById("symEmptyInstallBtn").onclick = function () {
    vxpInput.click();
  };

  var vpadKeyMap = {
    "LSK": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "RSK": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
    "UP": MRE_CONST.VM_KEY_UP,
    "DOWN": MRE_CONST.VM_KEY_DOWN,
    "LEFT": MRE_CONST.VM_KEY_LEFT,
    "RIGHT": MRE_CONST.VM_KEY_RIGHT,
    "OK": MRE_CONST.VM_KEY_OK,
    "CLR": MRE_CONST.VM_KEY_CLEAR,
    "BACK": MRE_CONST.VM_KEY_BACK,
    "1": MRE_CONST.VM_KEY_NUM1, "2": MRE_CONST.VM_KEY_NUM2, "3": MRE_CONST.VM_KEY_NUM3,
    "4": MRE_CONST.VM_KEY_NUM4, "5": MRE_CONST.VM_KEY_NUM5, "6": MRE_CONST.VM_KEY_NUM6,
    "7": MRE_CONST.VM_KEY_NUM7, "8": MRE_CONST.VM_KEY_NUM8, "9": MRE_CONST.VM_KEY_NUM9,
    "*": MRE_CONST.VM_KEY_STAR, "0": MRE_CONST.VM_KEY_NUM0, "#": MRE_CONST.VM_KEY_POUND
  };

  function pulseKey(code) {
    runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code);
    setTimeout(function () {
      runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code);
    }, 65);
  }

  var hwBtns = document.querySelectorAll("#symVpad [data-key]");
  for (var hi = 0; hi < hwBtns.length; hi++) {
    (function (btn) {
      var code = vpadKeyMap[btn.getAttribute("data-key")];
      if (code === undefined) return;
      var pressed = false;
      function down(ev) {
        ev.preventDefault();
        if (pressed) return;
        pressed = true;
        runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code);
      }
      function up(ev) {
        if (ev && ev.cancelable) ev.preventDefault();
        if (!pressed) return;
        pressed = false;
        runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code);
      }
      btn.addEventListener("touchstart", down, { passive: false });
      btn.addEventListener("touchend", up, { passive: false });
      btn.addEventListener("touchcancel", up, { passive: false });
      btn.addEventListener("mousedown", down);
      btn.addEventListener("mouseup", up);
      btn.addEventListener("mouseleave", up);
    })(hwBtns[hi]);
  }

  /* ================= Physical Keyboard Mapping ================= */
  var namedKeys = {
    "ArrowUp": MRE_CONST.VM_KEY_UP,
    "ArrowDown": MRE_CONST.VM_KEY_DOWN,
    "ArrowLeft": MRE_CONST.VM_KEY_LEFT,
    "ArrowRight": MRE_CONST.VM_KEY_RIGHT,
    "Enter": MRE_CONST.VM_KEY_OK,
    "SoftLeft": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "SoftRight": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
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
    27: MRE_CONST.VM_KEY_BACK, 191: MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    16: MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
    48: MRE_CONST.VM_KEY_NUM0, 49: MRE_CONST.VM_KEY_NUM1, 50: MRE_CONST.VM_KEY_NUM2,
    51: MRE_CONST.VM_KEY_NUM3, 52: MRE_CONST.VM_KEY_NUM4, 53: MRE_CONST.VM_KEY_NUM5,
    54: MRE_CONST.VM_KEY_NUM6, 55: MRE_CONST.VM_KEY_NUM7, 56: MRE_CONST.VM_KEY_NUM8,
    57: MRE_CONST.VM_KEY_NUM9,
    96: MRE_CONST.VM_KEY_NUM0, 97: MRE_CONST.VM_KEY_NUM1, 98: MRE_CONST.VM_KEY_NUM2,
    99: MRE_CONST.VM_KEY_NUM3, 100: MRE_CONST.VM_KEY_NUM4, 101: MRE_CONST.VM_KEY_NUM5,
    102: MRE_CONST.VM_KEY_NUM6, 103: MRE_CONST.VM_KEY_NUM7, 104: MRE_CONST.VM_KEY_NUM8,
    105: MRE_CONST.VM_KEY_NUM9, 106: MRE_CONST.VM_KEY_STAR, 111: MRE_CONST.VM_KEY_STAR
  };

  function resolveKey(e) {
    if (e.key && namedKeys[e.key] !== undefined) return namedKeys[e.key];
    return codeKeys[e.keyCode];
  }

  window.onkeydown = function (e) {
    if (activeDialog) {
      if (e.key === "Escape") { e.preventDefault(); closeSymbianDialog(); }
      return;
    }
    if (symbianActive && menuStack.length > 0) {
      var cur = menuStack[menuStack.length - 1];
      if (e.key === "ArrowUp") {
        e.preventDefault();
        cur.activeIndex = (cur.activeIndex - 1 + cur.items.length) % cur.items.length;
        renderCurrentMenu();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        cur.activeIndex = (cur.activeIndex + 1) % cur.items.length;
        renderCurrentMenu();
      } else if (e.key === "Enter" || e.key === "SoftLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        symLskBtn.onclick();
      } else if (e.key === "Escape" || e.key === "SoftRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        popMenu();
      }
      return;
    }
    if (symbianActive && currentScreen === "apps") {
      if (e.key === "SoftLeft") { e.preventDefault(); symLskBtn.onclick(); return; }
      if (e.key === "SoftRight" || e.key === "Escape") { e.preventDefault(); symRskBtn.onclick(); return; }
      if (e.key === "ArrowUp" && installedApps.length) {
        e.preventDefault();
        selectedIndex = (selectedIndex - 1 + installedApps.length) % installedApps.length;
        renderAppList();
        return;
      }
      if (e.key === "ArrowDown" && installedApps.length) {
        e.preventDefault();
        selectedIndex = (selectedIndex + 1) % installedApps.length;
        renderAppList();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        symCskBtn.onclick();
        return;
      }
    }

    if (!emuRunning) return;
    var k = resolveKey(e);
    if (k !== undefined) {
      e.preventDefault();
      runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, k);
    }
  };

  window.onkeyup = function (e) {
    if (!emuRunning) return;
    var k = resolveKey(e);
    if (k !== undefined) {
      e.preventDefault();
      runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, k);
    }
  };

  /* ================= Main Emulator Loop ================= */
  var raf = window.requestAnimationFrame || function (cb) { return setTimeout(cb, 16); };
  var lastTickMs = 0;

  function emuLoop() {
    var fps = runtime.targetFps || 0;
    if (emuRunning) {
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
    if (fps > 60) {
      setTimeout(emuLoop, Math.max(4, Math.floor(1000 / fps)));
    } else {
      raf(emuLoop);
    }
  }

  /* ================= Boot ================= */
  syncCanvasLocation();
  if (symbianActive) {
    showSymbianApps();
  } else {
    refreshInstalledApps();
  }
  emuLoop();
  appendLog("Ready. Installed VXPs are saved persistently in IndexedDB.");
})();
