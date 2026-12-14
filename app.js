(function () {
  "use strict";

  var ua = (navigator.userAgent || "").toUpperCase();
  var isKaiOS = (ua.indexOf("KAIOS") !== -1);
  var isCloudPhone = (ua.indexOf("CLOUDPHONE") !== -1) ||
    (ua.indexOf("CLOUDMOSA") !== -1) ||
    (ua.indexOf("PUFFIN") !== -1);
  var isIOS = /IPAD|IPHONE|IPOD/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var isAndroid = (ua.indexOf("ANDROID") !== -1);
  var hasTouch = ("ontouchstart" in window) || (navigator.maxTouchPoints > 0);
  var isTouchDevice = !isKaiOS && !isCloudPhone && (isIOS || isAndroid) && hasTouch;
  var isCompact = isKaiOS || isCloudPhone || isTouchDevice || (window.innerWidth <= 600);
  var isKeypadPhone = isKaiOS || isCloudPhone || (!isTouchDevice && isCompact);

  var symbianActive = isCompact;

  var logEl = document.getElementById("log");
  var canvas = document.getElementById("screen");
  var deviceCol = document.querySelector(".device-col");
  var symCanvasStage = document.getElementById("symCanvasStage");
  var vxpInput = document.getElementById("vxpFile");
  var fontInput = document.getElementById("fontFile");
  var vfsUploadInput = document.getElementById("vfsUploadInput");

  if (isIOS) {
    vxpInput.removeAttribute("accept");
  }

  if (isKaiOS) document.body.className += " kaios-mode";
  if (isTouchDevice) document.body.className += " touch-device";
  if (isKeypadPhone || !isTouchDevice) document.body.className += " keypad-device";

  function addBodyClass(cls) {
    if ((" " + document.body.className + " ").indexOf(" " + cls + " ") === -1) {
      document.body.className = (document.body.className + " " + cls).replace(/^\s+|\s+$/g, "");
    }
  }

  function removeBodyClass(cls) {
    var re = new RegExp("(^|\\s)" + cls + "(?=\\s|$)", "g");
    document.body.className = document.body.className.replace(re, " ").replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
  }

  function appendLog(msg) {
    if (isKaiOS) return;
    logEl.textContent += msg + "\n";
    logEl.scrollTop = logEl.scrollHeight;
  }

  /* ================= URL Query Parameter Helper (ES5) ================= */
  function getQueryParam(name) {
    var search = window.location.search || "";
    if (!search || search.length < 2) return null;
    var qs = search.charAt(0) === "?" ? search.substring(1) : search;
    var parts = qs.split("&");
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      var eq = parts[i].indexOf("=");
      var rawKey = eq === -1 ? parts[i] : parts[i].substring(0, eq);
      var rawVal = eq === -1 ? "" : parts[i].substring(eq + 1);
      var k = rawKey;
      var v = rawVal;
      try { k = decodeURIComponent(rawKey.replace(/\+/g, " ")); } catch (e1) {}
      if (k === name) {
        try { v = decodeURIComponent(rawVal.replace(/\+/g, " ")); } catch (e2) {}
        return v;
      }
    }
    return null;
  }

  function extractFileNameFromUrl(urlStr) {
    var clean = String(urlStr || "").split("#")[0].split("?")[0];
    var slash = clean.lastIndexOf("/");
    var bslash = clean.lastIndexOf("\\");
    var cut = Math.max(slash, bslash);
    var name = cut !== -1 ? clean.substring(cut + 1) : clean;
    return name || "app.vxp";
  }

  /* ================= History Back Guard (Cloud Phone RSK + Android/iOS Back) ================= */
  var historyGuardActive = false;
  var lastGameBackMs = 0;

  function ensureHistoryGuard() {
    if (historyGuardActive) return;
    if (window.history && window.history.pushState) {
      try {
        window.history.pushState({ mremuGuard: true }, "");
        historyGuardActive = true;
      } catch (e) {}
    }
  }

  /* ================= Runtime & Auto-Exit Detection ================= */
  var cachedUnifont = null;
  var emuRunning = false;
  var seenAppTruthy = false;
  var seenRunningTruthy = false;
  var exitHandled = false;
  var runtime = createRuntime();

  function handleAppSelfExit() {
    if (!emuRunning || exitHandled) return;
    exitHandled = true;
    resetRuntime();
    if (symbianActive) {
      showSymbianApps();
    } else {
      addBodyClass("no-app");
    }
  }

  function runtimeLogBridge(msg) {
    appendLog(msg);
    if (emuRunning && (seenAppTruthy || seenRunningTruthy) && typeof msg === "string") {
      if (/\bvm_exit_app\b|app\s*exited|program\s*exited/i.test(msg)) {
        setTimeout(function () {
          if (emuRunning && (!runtime.app || runtime.running === false || runtime.exited === true)) {
            handleAppSelfExit();
          }
        }, 80);
      }
    }
  }

  function wrapExitHooks(rt) {
    if (!rt) return;
    rt.onExit = handleAppSelfExit;
    rt.onAppExit = handleAppSelfExit;
    rt.onStop = handleAppSelfExit;

    var methodNames = ["exitApp", "vm_exit_app", "terminateApp", "quit"];
    for (var i = 0; i < methodNames.length; i++) {
      (function (mName) {
        if (typeof rt[mName] === "function") {
          var orig = rt[mName];
          rt[mName] = function () {
            var res = orig.apply(this, arguments);
            setTimeout(handleAppSelfExit, 20);
            return res;
          };
        }
      })(methodNames[i]);
    }
  }

  function createRuntime() {
    var rt = new MreRuntime(canvas, runtimeLogBridge);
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

    wrapExitHooks(rt);
    return rt;
  }

  function flushOpenRuntimeFiles() {
    try {
      if (runtime && runtime.app && runtime.app.files && typeof runtime._persistFile === "function") {
        for (var fd in runtime.app.files) {
          if (Object.prototype.hasOwnProperty.call(runtime.app.files, fd)) {
            var f = runtime.app.files[fd];
            if (f && f.key) runtime._persistFile(f.key);
          }
        }
      }
    } catch (e) {}
  }

  function resetRuntime() {
    flushOpenRuntimeFiles();
    emuRunning = false;
    seenAppTruthy = false;
    seenRunningTruthy = false;
    removeBodyClass("app-running");
    try {
      if (runtime && typeof runtime.stop === "function") runtime.stop();
    } catch (e) {}
    var ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    runtime = createRuntime();
    if (window.VfsDrive && typeof VfsDrive.syncToRuntime === "function") {
      VfsDrive.syncToRuntime(runtime);
    }
  }

  function launchBytes(uint8Bytes, fileName) {
    VfsDrive.ensureReady(runtime, function () {
      resetRuntime();
      exitHandled = false;
      removeBodyClass("no-app");
      try {
        runtime.launch(uint8Bytes, fileName);
      } catch (err) {
        var msg = "Failed to launch " + fileName + ": " + (err && err.message ? err.message : err);
        appendLog(msg);
        if (symbianActive) {
          showSymbianApps();
          showSymbianDialog("Launch Error", escapeHtml(msg), [{ label: "OK", primary: true }]);
        } else {
          addBodyClass("no-app");
        }
        return;
      }
      emuRunning = true;
      seenAppTruthy = !!runtime.app;
      seenRunningTruthy = (runtime.running === true);
      if (symbianActive) {
        showSymbianRunner();
        ensureHistoryGuard();
      }
    });
  }

  function loadVxpFromUrl(vxpUrl) {
    vxpUrl = String(vxpUrl || "").replace(/^\s+|\s+$/g, "");
    if (!vxpUrl) return;
    var fileName = extractFileNameFromUrl(vxpUrl);
    appendLog("Loading .vxp from URL: " + vxpUrl);

    try {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", vxpUrl, true);
      xhr.responseType = "arraybuffer";

      xhr.onload = function () {
        var okStatus = (xhr.status >= 200 && xhr.status < 300) || (xhr.status === 0 && xhr.response);
        if (!okStatus || !xhr.response || xhr.response.byteLength < 10) {
          var errMsg = "Failed to load VXP (" + vxpUrl + "), status=" + xhr.status;
          appendLog(errMsg);
          if (symbianActive) {
            showSymbianDialog("URL Load Error", escapeHtml(errMsg), [{ label: "OK", primary: true }]);
          }
          return;
        }
        var bytes = new Uint8Array(xhr.response);
        VxpStore.installFile(bytes, fileName, function (err, record) {
          if (err) {
            appendLog("IndexedDB save warning: " + err.message);
            launchBytes(bytes, fileName);
            return;
          }
          appendLog("Installed from URL to IndexedDB: " + record.name + " (" + record.fileName + ")");
          refreshInstalledApps(record.id, function () {
            launchBytes(bytes, record.fileName);
          });
        });
      };

      xhr.onerror = function () {
        var errMsg = "Network/CORS error while loading: " + vxpUrl;
        appendLog(errMsg);
        if (symbianActive) {
          showSymbianDialog("URL Load Error", escapeHtml(errMsg), [{ label: "OK", primary: true }]);
        }
      };

      xhr.send(null);
    } catch (ex) {
      var msg = "Error requesting VXP URL (" + vxpUrl + "): " + (ex && ex.message ? ex.message : ex);
      appendLog(msg);
      if (symbianActive) {
        showSymbianDialog("URL Load Error", escapeHtml(msg), [{ label: "OK", primary: true }]);
      }
    }
  }
function loadUnifontFromUrl(fontUrl, cb) {
    fontUrl = String(fontUrl || "").replace(/^\s+|\s+$/g, "");
    if (!fontUrl) {
      if (cb) cb(false);
      return;
    }

    try {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", fontUrl, true);
      xhr.responseType = "arraybuffer";

      xhr.onload = function () {
        var okStatus = (xhr.status >= 200 && xhr.status < 300) || (xhr.status === 0 && xhr.response);
        if (!okStatus || !xhr.response || xhr.response.byteLength < 16) {
          appendLog("Unifont not loaded from " + fontUrl + " (status=" + xhr.status + "), using built-in font.");
          if (cb) cb(false);
          return;
        }
        cachedUnifont = new Uint8Array(xhr.response);
        runtime.unifontBin = cachedUnifont;
        appendLog("Auto-loaded Unifont from " + fontUrl + " (" + cachedUnifont.length + " bytes)");
        if (emuRunning && runtime.app) {
          runtime.runSysEvent(MRE_CONST.VM_MSG_PAINT, 0);
        }
        if (cb) cb(true);
      };

      xhr.onerror = function () {
        appendLog("Failed to auto-load Unifont from " + fontUrl + ", using built-in font.");
        if (cb) cb(false);
      };

      xhr.send(null);
    } catch (ex) {
      appendLog("Error loading Unifont (" + fontUrl + "): " + (ex && ex.message ? ex.message : ex));
      if (cb) cb(false);
    }
  }
  function checkRuntimeExited() {
    if (!emuRunning) return;
    if (runtime.app) seenAppTruthy = true;
    if (runtime.running === true) seenRunningTruthy = true;

    if (runtime.exited === true || runtime.isExited === true || runtime.stopped === true) {
      handleAppSelfExit();
      return;
    }
    if (seenAppTruthy && !runtime.app) {
      handleAppSelfExit();
      return;
    }
    if (seenRunningTruthy && runtime.running === false) {
      handleAppSelfExit();
    }
  }

  window.addEventListener("popstate", function () {
    historyGuardActive = false;
    if (!symbianActive) return;

    if (activeDialog) {
      var cancelAct = activeDialog.actions[activeDialog.actions.length - 1];
      closeSymbianDialog();
      if (cancelAct && cancelAct.action && activeDialog && activeDialog.actions.length > 1) {
        cancelAct.action();
      }
      if (menuStack.length > 0 || currentScreen === "files" || currentScreen === "runner") {
        ensureHistoryGuard();
      }
      return;
    }

    if (menuStack.length > 0) {
      popMenu();
      if (menuStack.length > 0 || currentScreen === "files" || currentScreen === "runner") {
        ensureHistoryGuard();
      }
      return;
    }

    if (currentScreen === "files") {
      if (vfsFolderParts.length > 0) {
        vfsFolderParts.pop();
        vfsSelectedIndex = 0;
        renderSymFiles();
        ensureHistoryGuard();
      } else {
        showSymbianApps();
      }
      return;
    }

    if (emuRunning && currentScreen === "runner") {
      if (isKeypadPhone) {
        var now = Date.now();
        if (now - lastGameBackMs < 650) {
          lastGameBackMs = 0;
          resetRuntime();
          showSymbianApps();
        } else {
          lastGameBackMs = now;
          pulseKey(MRE_CONST.VM_KEY_RIGHT_SOFTKEY);
          ensureHistoryGuard();
        }
      } else {
        resetRuntime();
        showSymbianApps();
      }
    }
  });

  /* ================= Mode Switching ================= */
  function syncCanvasLocation() {
    if (symbianActive) {
      if (canvas.parentNode !== symCanvasStage) {
        symCanvasStage.insertBefore(canvas, symCanvasStage.firstChild);
      }
      addBodyClass("symbian-mode");
    } else {
      if (canvas.parentNode !== deviceCol) {
        deviceCol.insertBefore(canvas, deviceCol.firstChild);
      }
      removeBodyClass("symbian-mode");
      removeBodyClass("app-running");
    }
  }

  document.getElementById("toggleSymbianBtn").onclick = function () {
    symbianActive = !symbianActive;
    syncCanvasLocation();
    if (symbianActive) {
      if (emuRunning) showSymbianRunner();
      else showSymbianApps();
    }
  };

  /* ================= File Loading + Full Icon Preload Before Popup ================= */
  function waitForListIconsAndThen(cb) {
    var imgs = symAppListEl.querySelectorAll("img.sym-app-icon");
    var pending = 0;
    var doneCalled = false;
    function finish() {
      if (doneCalled) return;
      doneCalled = true;
      setTimeout(cb, 30);
    }
    for (var i = 0; i < imgs.length; i++) {
      if (!imgs[i].complete) {
        pending++;
        imgs[i].onload = imgs[i].onerror = function () {
          pending--;
          if (pending <= 0) finish();
        };
      }
    }
    if (pending === 0) finish();
    else setTimeout(finish, 400);
  }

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
          launchBytes(bytes, file.name);
          return;
        }
        appendLog("Installed to IndexedDB: " + record.name + " (" + record.fileName + ")");
        refreshInstalledApps(record.id, function () {
          if (symbianActive && !emuRunning) {
            waitForListIconsAndThen(function () {
              var bodyHtml =
                '<div class="sym-dialog-head">' +
                '<img class="sym-dialog-icon" src="' + escapeHtml(record.iconDataUrl) + '" alt="">' +
                '<div><b>' + escapeHtml(record.name) + '</b><br><span style="font-size:11px;color:#9cb4cc">' +
                escapeHtml(record.resolution || "240x320") + ' &bull; ' + formatBytes(record.size || 0) + '</span></div>' +
                '</div>' +
                'Installed successfully. Open now?';
              showSymbianDialog(
                "Installed",
                bodyHtml,
                [
                  { label: "Open", primary: true, action: function () { openInstalledApp(record); } },
                  { label: "Later", action: function () {} }
                ]
              );
            });
          } else if (!symbianActive) {
            launchBytes(bytes, record.fileName);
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

  /* ================= Virtual Drive Upload (D: / E: in IndexedDB) ================= */
  var vfsDrive = "E";
  var vfsFolderParts = [];
  var vfsEntries = [];
  var vfsSelectedIndex = 0;

  function triggerVfsUpload() {
    vfsUploadInput.click();
  }

  vfsUploadInput.onchange = function (e) {
    var files = e.target.files;
    if (!files || !files.length) return;
    var idx = 0;
    var errors = [];
    var savedCount = 0;

    VfsDrive.ensureReady(runtime, function () {
      function nextFile() {
        if (idx >= files.length) {
          vfsUploadInput.value = "";
          refreshVfsViews();
          if (errors.length && symbianActive) {
            showSymbianDialog("Upload Warning", escapeHtml(errors.join("\n")), [{ label: "OK", primary: true }]);
          } else {
            if (errors.length) appendLog("Upload warning: " + errors.join(" | "));
            if (savedCount > 0) {
              appendLog("Uploaded " + savedCount + " file(s) to IndexedDB (" + vfsDrive + ":\\" + vfsFolderParts.join("\\") + ")");
            }
          }
          return;
        }
        var f = files[idx++];
        var reader = new FileReader();
        reader.onload = function (ev) {
          var bytes = new Uint8Array(ev.target.result);
          VfsDrive.saveFile(vfsDrive, vfsFolderParts, f.name, bytes, runtime, function (res) {
            if (res && res.ok) savedCount++;
            else errors.push(res ? res.error : ("Failed to save " + f.name));
            nextFile();
          });
        };
        reader.onerror = function () {
          errors.push("Failed to read " + f.name);
          nextFile();
        };
        reader.readAsArrayBuffer(f);
      }
      nextFile();
    });
  };

  function downloadVfsFile(entry) {
    var bytes = VfsDrive.readFileBytes(entry.key, runtime);
    var blob = new Blob([bytes], { type: "application/octet-stream" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = entry.name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  /* ================= Desktop Toolbar, Keypad & Desktop VFS Modal ================= */
  function takeScreenshot() {
    var a = document.createElement("a");
    a.download = "mremu_screenshot.png";
    a.href = canvas.toDataURL("image/png");
    a.click();
  }

  function clearAppSaves() {
    var count = VfsDrive.clearAll(runtime, function () {
      refreshVfsViews();
    });
    appendLog("Cleared " + count + " saved VFS file(s) from IndexedDB.");
    return count;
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

  var deskVfsBackdrop = document.getElementById("deskVfsBackdrop");
  var deskVfsTitle = document.getElementById("deskVfsTitle");
  var deskDriveSelect = document.getElementById("deskDriveSelect");
  var deskVfsList = document.getElementById("deskVfsList");

  function renderDesktopVfs() {
    deskVfsTitle.textContent = "Virtual Drive (IndexedDB) - " + vfsDrive + ":\\" + vfsFolderParts.join("\\");
    deskDriveSelect.value = vfsDrive;
    vfsEntries = VfsDrive.listDirectory(vfsDrive, vfsFolderParts, runtime);
    deskVfsList.innerHTML = "";

    if (vfsEntries.length === 0) {
      deskVfsList.innerHTML = '<div style="padding:20px;text-align:center;color:#8b949e;font-size:13px;">Empty folder. Upload files to store them in IndexedDB for MRE apps on ' + vfsDrive + ':\\</div>';
      return;
    }

    for (var i = 0; i < vfsEntries.length; i++) {
      (function (entry) {
        var row = document.createElement("div");
        row.className = "desk-vfs-row";

        var nm = document.createElement("div");
        nm.className = "desk-vfs-name";
        nm.textContent = (entry.type === "folder" ? "[DIR] " : "") + entry.name;
        if (entry.type === "folder") {
          nm.style.cursor = "pointer";
          nm.style.color = "#ffd466";
          nm.onclick = function () {
            vfsFolderParts.push(entry.name);
            renderDesktopVfs();
          };
        }
        row.appendChild(nm);

        if (entry.type === "file") {
          var sz = document.createElement("span");
          sz.className = "desk-vfs-size";
          sz.textContent = formatBytes(entry.size || 0);
          row.appendChild(sz);

          var dlBtn = document.createElement("button");
          dlBtn.textContent = "Download";
          dlBtn.onclick = function () { downloadVfsFile(entry); };
          row.appendChild(dlBtn);

          var renBtn = document.createElement("button");
          renBtn.textContent = "Rename";
          renBtn.onclick = function () {
            var nn = window.prompt("Rename file:", entry.name);
            if (nn && nn !== entry.name) {
              VfsDrive.renameFile(entry.key, nn, runtime, function () {
                renderDesktopVfs();
              });
            }
          };
          row.appendChild(renBtn);
        }

        var delBtn = document.createElement("button");
        delBtn.className = "danger";
        delBtn.textContent = "Delete";
        delBtn.onclick = function () {
          if (window.confirm("Delete '" + entry.name + "'?")) {
            if (entry.type === "folder") {
              VfsDrive.deleteFolder(vfsDrive, vfsFolderParts, entry.name, runtime, function () {
                renderDesktopVfs();
              });
            } else {
              VfsDrive.deleteFile(entry.key, runtime, function () {
                renderDesktopVfs();
              });
            }
          }
        };
        row.appendChild(delBtn);

        deskVfsList.appendChild(row);
      })(vfsEntries[i]);
    }
  }

  document.getElementById("desktopVfsBtn").onclick = function () {
    deskVfsBackdrop.className = "desk-vfs-backdrop open";
    VfsDrive.ensureReady(runtime, function () {
      renderDesktopVfs();
    });
  };
  document.getElementById("deskVfsCloseBtn").onclick = function () {
    deskVfsBackdrop.className = "desk-vfs-backdrop";
  };
  deskDriveSelect.onchange = function () {
    vfsDrive = deskDriveSelect.value;
    vfsFolderParts = [];
    renderDesktopVfs();
  };
  document.getElementById("deskVfsUpBtn").onclick = function () {
    if (vfsFolderParts.length > 0) {
      vfsFolderParts.pop();
      renderDesktopVfs();
    }
  };
  document.getElementById("deskVfsUploadBtn").onclick = triggerVfsUpload;
  document.getElementById("deskVfsFolderBtn").onclick = function () {
    var fn = window.prompt("New folder name:");
    if (fn) {
      VfsDrive.addFolder(vfsDrive, vfsFolderParts, fn, function (ok) {
        if (ok) renderDesktopVfs();
      });
    }
  };

  function refreshVfsViews() {
    if (deskVfsBackdrop.className.indexOf("open") !== -1) renderDesktopVfs();
    if (symbianActive && currentScreen === "files") renderSymFiles();
  }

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

  /* ================= Mouse, Cloud Mouse & Touch Pen Input ================= */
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

  /* ================= Symbian UI Controller ================= */
  var symTitleEl = document.getElementById("symTitle");
  var symAppCountEl = document.getElementById("symAppCount");
  var symAppsView = document.getElementById("symAppsView");
  var symFilesView = document.getElementById("symFilesView");
  var symRunnerView = document.getElementById("symRunnerView");
  var symAppListEl = document.getElementById("symAppList");
  var symEmptyStateEl = document.getElementById("symEmptyState");
  var symFileListEl = document.getElementById("symFileList");
  var symFileEmptyEl = document.getElementById("symFileEmpty");
  var symDriveTabs = document.querySelectorAll("#symDriveTabs .sym-drive-tab");
  var symVpadEl = document.getElementById("symVpad");
  var symNumpadEl = document.getElementById("symNumpad");
  var symKeypadToggle = document.getElementById("symKeypadToggle");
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
  var viewMode = "list";
  var sortMode = "recent";
  var keypadMode = isTouchDevice ? "full" : "hidden";
  var currentScreen = "apps"; // "apps" | "files" | "runner"
  var menuStack = [];
  var activeDialog = null;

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
    if (currentScreen === "apps") {
      symAppCountEl.textContent = String(installedApps.length);
    }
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
        img.src = app.iconDataUrl || VxpStore.makeVectorIcon(app.name || "VXP");
        img.onerror = function () {
          img.onerror = null;
          img.src = VxpStore.makeVectorIcon(app.name || "VXP");
        };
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
          if (selectedIndex === idx) openInstalledApp(app);
          else { selectedIndex = idx; renderAppList(); }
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
    launchBytes(bytes, app.fileName);
  }

  /* ================= Symbian File Manager (D: / E: Drive) ================= */
  var driveOrder = ["E", "D", "C"];

  function switchDriveRelative(step) {
    var pos = driveOrder.indexOf(vfsDrive);
    if (pos === -1) pos = 0;
    pos = (pos + step + driveOrder.length) % driveOrder.length;
    vfsDrive = driveOrder[pos];
    vfsFolderParts = [];
    vfsSelectedIndex = 0;
    renderSymFiles();
  }

  for (var dti = 0; dti < symDriveTabs.length; dti++) {
    (function (tab) {
      tab.onclick = function () {
        vfsDrive = tab.getAttribute("data-drive");
        vfsFolderParts = [];
        vfsSelectedIndex = 0;
        renderSymFiles();
      };
    })(symDriveTabs[dti]);
  }

  function renderSymFiles() {
    for (var t = 0; t < symDriveTabs.length; t++) {
      var d = symDriveTabs[t].getAttribute("data-drive");
      symDriveTabs[t].className = "sym-drive-tab" + (d === vfsDrive ? " active" : "");
    }

    var pathText = vfsDrive + ":\\" + (vfsFolderParts.length ? vfsFolderParts.join("\\") + "\\" : "");
    symTitleEl.textContent = "Files: " + pathText;
    vfsEntries = VfsDrive.listDirectory(vfsDrive, vfsFolderParts, runtime);
    symAppCountEl.textContent = String(vfsEntries.length);

    if (vfsSelectedIndex >= vfsEntries.length) {
      vfsSelectedIndex = Math.max(0, vfsEntries.length - 1);
    }

    symFileListEl.innerHTML = "";
    if (vfsEntries.length === 0) {
      symFileEmptyEl.className = "sym-empty-state visible";
      updateSoftkeys();
      return;
    }
    symFileEmptyEl.className = "sym-empty-state";

    for (var i = 0; i < vfsEntries.length; i++) {
      (function (idx, entry) {
        var row = document.createElement("div");
        row.className = "sym-file-item" + (idx === vfsSelectedIndex ? " selected" : "");

        var badge = document.createElement("div");
        badge.className = "sym-file-badge" + (entry.type === "folder" ? " folder" : "");
        if (entry.type === "folder") {
          badge.textContent = "DIR";
        } else {
          var extMatch = /\.([a-zA-Z0-9]{1,4})$/.exec(entry.name);
          badge.textContent = extMatch ? extMatch[1].toUpperCase() : "FILE";
        }
        row.appendChild(badge);

        var meta = document.createElement("div");
        meta.className = "sym-app-meta";

        var nm = document.createElement("div");
        nm.className = "sym-app-name";
        nm.textContent = entry.name;
        meta.appendChild(nm);

        var sub = document.createElement("div");
        sub.className = "sym-app-sub";
        sub.textContent = entry.type === "folder" ? "Folder" : formatBytes(entry.size || 0);
        meta.appendChild(sub);

        row.appendChild(meta);

        row.onclick = function () {
          if (vfsSelectedIndex === idx) {
            if (entry.type === "folder") {
              vfsFolderParts.push(entry.name);
              vfsSelectedIndex = 0;
              renderSymFiles();
            } else {
              openMenu(buildFileManageSubmenu(entry));
            }
          } else {
            vfsSelectedIndex = idx;
            renderSymFiles();
          }
        };

        symFileListEl.appendChild(row);
      })(i, vfsEntries[i]);
    }

    var selFileEl = symFileListEl.children[vfsSelectedIndex];
    if (selFileEl && selFileEl.scrollIntoView) {
      try { selFileEl.scrollIntoView({ block: "nearest" }); } catch (e) {}
    }
    updateSoftkeys();
  }

  document.getElementById("symFileEmptyUploadBtn").onclick = triggerVfsUpload;

  function applyKeypadVisibility() {
    if (!isTouchDevice || keypadMode === "hidden") {
      symVpadEl.className = "sym-vpad hidden";
    } else if (keypadMode === "dpad") {
      symVpadEl.className = "sym-vpad";
      symNumpadEl.className = "sym-numpad collapsed";
    } else {
      symVpadEl.className = "sym-vpad";
      symNumpadEl.className = "sym-numpad";
    }
  }

  symKeypadToggle.onclick = function () {
    keypadMode = (keypadMode === "hidden") ? "full" : (keypadMode === "full" ? "dpad" : "hidden");
    applyKeypadVisibility();
  };

  function showSymbianApps() {
    currentScreen = "apps";
    removeBodyClass("app-running");
    symTitleEl.textContent = "Applications";
    symAppsView.className = "sym-view sym-apps-view active";
    symFilesView.className = "sym-view sym-files-view";
    symRunnerView.className = "sym-view sym-runner-view";
    refreshInstalledApps();
    updateSoftkeys();
  }

  function showSymbianFiles() {
    currentScreen = "files";
    ensureHistoryGuard();
    removeBodyClass("app-running");
    symAppsView.className = "sym-view sym-apps-view";
    symFilesView.className = "sym-view sym-files-view active";
    symRunnerView.className = "sym-view sym-runner-view";
    VfsDrive.ensureReady(runtime, function () {
      renderSymFiles();
      updateSoftkeys();
    });
  }

  function showSymbianRunner() {
    currentScreen = "runner";
    closeAllMenus();
    closeSymbianDialog();
    addBodyClass("app-running");
    symAppsView.className = "sym-view sym-apps-view";
    symFilesView.className = "sym-view sym-files-view";
    symRunnerView.className = "sym-view sym-runner-view active";
    applyKeypadVisibility();
  }

  /* ================= Contextual Softkeys & Cascading Menus ================= */
  function updateSoftkeys() {
    if (activeDialog) {
      symLskBtn.textContent = activeDialog.actions[0] ? activeDialog.actions[0].label : "OK";
      symCskBtn.textContent = "Select";
      symRskBtn.textContent = activeDialog.actions.length > 1 ? activeDialog.actions[activeDialog.actions.length - 1].label : "Close";
      return;
    }
    if (menuStack.length > 0) {
      symLskBtn.textContent = "Select";
      symCskBtn.textContent = "OK";
      symRskBtn.textContent = menuStack.length > 1 ? "Back" : "Cancel";
      return;
    }
    if (currentScreen === "files") {
      var selEntry = vfsEntries[vfsSelectedIndex];
      symLskBtn.textContent = "Options";
      symCskBtn.textContent = (selEntry && selEntry.type === "folder") ? "Open" : (selEntry ? "Manage" : "Upload");
      symRskBtn.textContent = vfsFolderParts.length > 0 ? "Up" : "Back";
      return;
    }
    symLskBtn.textContent = "Options";
    symCskBtn.textContent = installedApps.length > 0 ? "Open" : "Install";
    symRskBtn.textContent = (!isTouchDevice && !isKaiOS && !isCloudPhone) ? "Desktop" : "About";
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
      label: "File Manager (D:/E:)",
      action: function () { closeAllMenus(); showSymbianFiles(); }
    });

    items.push({
      label: "Manage App",
      disabled: !sel,
      submenu: function () {
        return {
          title: "Manage App",
          items: [
            { label: "App Details", action: function () { closeAllMenus(); showAppDetailsDialog(sel); } },
            { label: "Rename", action: function () { closeAllMenus(); showRenameDialog(sel); } },
            { label: "Uninstall", action: function () { closeAllMenus(); showUninstallDialog(sel); } }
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
            { label: "List View", checked: viewMode === "list", action: function () { viewMode = "list"; closeAllMenus(); renderAppList(); } },
            { label: "Grid View", checked: viewMode === "grid", action: function () { viewMode = "grid"; closeAllMenus(); renderAppList(); } },
            {
              label: "Sort By",
              submenu: function () {
                return {
                  title: "Sort By",
                  items: [
                    { label: "Recently Installed", checked: sortMode === "recent", action: function () { sortMode = "recent"; closeAllMenus(); refreshInstalledApps(sel && sel.id); } },
                    { label: "App Name (A-Z)", checked: sortMode === "name", action: function () { sortMode = "name"; closeAllMenus(); refreshInstalledApps(sel && sel.id); } },
                    { label: "Recently Played", checked: sortMode === "played", action: function () { sortMode = "played"; closeAllMenus(); refreshInstalledApps(sel && sel.id); } }
                  ]
                };
              }
            }
          ]
        };
      }
    });

    items.push({
      label: "Settings",
      submenu: function () {
        var curFps = runtime.targetFps || 0;
        var curMode = fpsMode.value || "force";
        var sItems = [
          { label: "Load Unifont (.bin)", action: function () { closeAllMenus(); fontInput.click(); } },
          {
            label: "FPS Target",
            submenu: function () {
              return {
                title: "FPS Target",
                items: [
                  { label: "Auto", checked: curFps === 0, action: function () { setFpsPreset(0); closeAllMenus(); } },
                  { label: "15 FPS", checked: curFps === 15, action: function () { setFpsPreset(15); closeAllMenus(); } },
                  { label: "20 FPS", checked: curFps === 20, action: function () { setFpsPreset(20); closeAllMenus(); } },
                  { label: "30 FPS", checked: curFps === 30, action: function () { setFpsPreset(30); closeAllMenus(); } },
                  { label: "60 FPS", checked: curFps === 60, action: function () { setFpsPreset(60); closeAllMenus(); } }
                ]
              };
            }
          },
          {
            label: "Timer Mode",
            submenu: function () {
              return {
                title: "Timer Mode",
                items: [
                  { label: "Force Timer", checked: curMode === "force", action: function () { fpsMode.value = "force"; applyUiFps(); closeAllMenus(); } },
                  { label: "Cap Only", checked: curMode === "cap", action: function () { fpsMode.value = "cap"; applyUiFps(); closeAllMenus(); } }
                ]
              };
            }
          },
          {
            label: "Clear App Saves",
            action: function () {
              closeAllMenus();
              var n = clearAppSaves();
              showSymbianDialog("Saves Cleared", "Cleared " + n + " saved VFS file(s) from IndexedDB.", [{ label: "OK", primary: true }]);
            }
          }
        ];
        if (isTouchDevice) {
          sItems.splice(1, 0, {
            label: "Virtual Keypad",
            submenu: function () {
              return {
                title: "Virtual Keypad",
                items: [
                  { label: "Full Keypad", checked: keypadMode === "full", action: function () { keypadMode = "full"; closeAllMenus(); } },
                  { label: "D-Pad Only", checked: keypadMode === "dpad", action: function () { keypadMode = "dpad"; closeAllMenus(); } },
                  { label: "Off (Hidden)", checked: keypadMode === "hidden", action: function () { keypadMode = "hidden"; closeAllMenus(); } }
                ]
              };
            }
          });
        }
        return { title: "Settings", items: sItems };
      }
    });

    items.push({
      label: "About",
      action: function () { closeAllMenus(); showAboutDialog(); }
    });

    return { title: "Options", items: items };
  }

  function promptRenameVfsEntry(entry) {
    if (!entry || entry.type !== "file") return;
    showSymbianDialog(
      "Rename File",
      'Enter new file name:<input type="text" id="symVfsRenameInp" value="' + escapeHtml(entry.name) + '">',
      [
        {
          label: "Save",
          primary: true,
          action: function () {
            var inp = document.getElementById("symVfsRenameInp");
            var nn = inp ? inp.value : "";
            VfsDrive.renameFile(entry.key, nn, runtime, function (res) {
              if (res && !res.ok) showSymbianDialog("Error", escapeHtml(res.error), [{ label: "OK", primary: true }]);
              renderSymFiles();
            });
          }
        },
        { label: "Cancel" }
      ]
    );
  }

  function promptDeleteVfsEntry(entry) {
    if (!entry) return;
    if (entry.type === "folder") {
      showSymbianDialog("Delete Folder", "Delete folder <b>" + escapeHtml(entry.name) + "</b> and all files inside?", [
        {
          label: "Delete",
          primary: true,
          action: function () {
            VfsDrive.deleteFolder(vfsDrive, vfsFolderParts, entry.name, runtime, function () {
              renderSymFiles();
            });
          }
        },
        { label: "Cancel" }
      ]);
    } else {
      showSymbianDialog("Delete File", "Delete <b>" + escapeHtml(entry.name) + "</b>?", [
        {
          label: "Delete",
          primary: true,
          action: function () {
            VfsDrive.deleteFile(entry.key, runtime, function () {
              renderSymFiles();
            });
          }
        },
        { label: "Cancel" }
      ]);
    }
  }

  function buildFileManageSubmenu(entry) {
    if (!entry) return { title: "Manage", items: [] };
    if (entry.type === "folder") {
      return {
        title: entry.name,
        items: [
          {
            label: "Open Folder",
            action: function () {
              closeAllMenus();
              vfsFolderParts.push(entry.name);
              vfsSelectedIndex = 0;
              renderSymFiles();
            }
          },
          {
            label: "Delete Folder",
            action: function () { closeAllMenus(); promptDeleteVfsEntry(entry); }
          }
        ]
      };
    }

    return {
      title: entry.name,
      items: [
        {
          label: "File Info",
          action: function () {
            closeAllMenus();
            showSymbianDialog(
              "File Info",
              "<b>Path:</b> " + escapeHtml(entry.displayPath) + "<br><b>Size:</b> " + formatBytes(entry.size || 0),
              [{ label: "OK", primary: true }]
            );
          }
        },
        {
          label: "Rename",
          action: function () { closeAllMenus(); promptRenameVfsEntry(entry); }
        },
        {
          label: "Download",
          action: function () { closeAllMenus(); downloadVfsFile(entry); }
        },
        {
          label: "Delete",
          action: function () { closeAllMenus(); promptDeleteVfsEntry(entry); }
        }
      ]
    };
  }

  function buildFilesRootMenu() {
    var sel = vfsEntries[vfsSelectedIndex] || null;
    var items = [
      {
        label: "Upload File(s)",
        action: function () { closeAllMenus(); triggerVfsUpload(); }
      },
      {
        label: "Manage Selected",
        disabled: !sel,
        submenu: function () { return buildFileManageSubmenu(sel); }
      },
      {
        label: "New Folder",
        action: function () {
          closeAllMenus();
          showSymbianDialog(
            "New Folder",
            'Folder name:<input type="text" id="symVfsFolderInp" value="">',
            [
              {
                label: "Create",
                primary: true,
                action: function () {
                  var inp = document.getElementById("symVfsFolderInp");
                  if (inp) {
                    VfsDrive.addFolder(vfsDrive, vfsFolderParts, inp.value, function (ok) {
                      if (ok) renderSymFiles();
                    });
                  }
                }
              },
              { label: "Cancel" }
            ]
          );
        }
      },
      {
        label: "Switch Drive",
        submenu: function () {
          return {
            title: "Switch Drive",
            items: [
              { label: "E:\\ (Memory Card)", checked: vfsDrive === "E", action: function () { vfsDrive = "E"; vfsFolderParts = []; vfsSelectedIndex = 0; closeAllMenus(); renderSymFiles(); } },
              { label: "D:\\ (Phone Memory)", checked: vfsDrive === "D", action: function () { vfsDrive = "D"; vfsFolderParts = []; vfsSelectedIndex = 0; closeAllMenus(); renderSymFiles(); } },
              { label: "C:\\ (System)", checked: vfsDrive === "C", action: function () { vfsDrive = "C"; vfsFolderParts = []; vfsSelectedIndex = 0; closeAllMenus(); renderSymFiles(); } }
            ]
          };
        }
      },
      {
        label: "Back to Applications",
        action: function () { closeAllMenus(); showSymbianApps(); }
      }
    ];
    return { title: "File Options", items: items };
  }

  function setFpsPreset(fps) {
    fpsSelect.value = String(fps);
    fpsCustom.style.display = "none";
    runtime.setAppFps(fps, fpsMode.value, false);
  }

  function openMenu(menuDef) {
    menuDef.activeIndex = 0;
    menuStack.push(menuDef);
    ensureHistoryGuard();
    renderCurrentMenu();
  }

  function popMenu() {
    if (menuStack.length > 0) menuStack.pop();
    if (menuStack.length === 0) symMenuBackdrop.className = "sym-menu-backdrop";
    else renderCurrentMenu();
    updateSoftkeys();
  }

  function closeAllMenus() {
    menuStack = [];
    symMenuBackdrop.className = "sym-menu-backdrop";
    updateSoftkeys();
  }

  function activateMenuItem(cur, idx) {
    var item = cur.items[idx];
    if (!item || item.disabled) return;
    cur.activeIndex = idx;
    if (item.submenu) openMenu(item.submenu());
    else if (item.action) item.action();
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

        var left = document.createElement("span");
        left.className = "sym-menu-left";
        if (idx < 9) {
          var num = document.createElement("span");
          num.className = "sym-menu-num";
          num.textContent = String(idx + 1);
          left.appendChild(num);
        }
        var lbl = document.createElement("span");
        lbl.textContent = item.label;
        left.appendChild(lbl);
        row.appendChild(left);

        var badge = document.createElement("span");
        badge.className = "sym-menu-badge";
        if (item.submenu) badge.innerHTML = "&#9656;";
        else if (item.checked) badge.innerHTML = "&#10003;";
        row.appendChild(badge);

        row.onclick = function (ev) {
          ev.stopPropagation();
          activateMenuItem(cur, idx);
        };

        symMenuItemsEl.appendChild(row);
      })(i, cur.items[i]);
    }

    symMenuBackdrop.className = "sym-menu-backdrop open";
    var actEl = symMenuItemsEl.children[cur.activeIndex];
    if (actEl && actEl.scrollIntoView) {
      try { actEl.scrollIntoView({ block: "nearest" }); } catch (e) {}
    }
    updateSoftkeys();
  }

  symMenuBackdrop.onclick = function (e) {
    if (e.target === symMenuBackdrop) closeAllMenus();
  };

  /* ================= Symbian Dialogs (Full Keyboard + Touch Support) ================= */
  function renderDialogButtonFocus() {
    if (!activeDialog) return;
    var btns = symDialogActions.querySelectorAll("button");
    for (var i = 0; i < btns.length; i++) {
      if (i === activeDialog.focusIndex) addBtnClass(btns[i], "focused");
      else removeBtnClass(btns[i], "focused");
    }
  }

  function addBtnClass(el, cls) {
    if ((" " + el.className + " ").indexOf(" " + cls + " ") === -1) {
      el.className = (el.className + " " + cls).replace(/^\s+|\s+$/g, "");
    }
  }
  function removeBtnClass(el, cls) {
    var re = new RegExp("(^|\\s)" + cls + "(?=\\s|$)", "g");
    el.className = el.className.replace(re, " ").replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
  }

  function showSymbianDialog(title, bodyHtml, actions) {
    activeDialog = { actions: actions || [], focusIndex: 0 };
    ensureHistoryGuard();
    symDialogTitle.textContent = title;
    symDialogBody.innerHTML = bodyHtml;
    symDialogActions.innerHTML = "";

    for (var i = 0; i < activeDialog.actions.length; i++) {
      (function (idx, act) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = act.label;
        if (act.primary) btn.className = "primary";
        btn.onclick = function () {
          closeSymbianDialog();
          if (act.action) act.action();
        };
        symDialogActions.appendChild(btn);
      })(i, activeDialog.actions[i]);
    }
    symDialogBackdrop.className = "sym-dialog-backdrop open";
    renderDialogButtonFocus();
    updateSoftkeys();

    var textInp = symDialogBody.querySelector("input[type='text']");
    if (textInp) {
      setTimeout(function () {
        try { textInp.focus(); textInp.select(); } catch (e) {}
      }, 30);
    }
  }

  function triggerDialogAction(idx) {
    if (!activeDialog || !activeDialog.actions[idx]) {
      closeSymbianDialog();
      return;
    }
    var fn = activeDialog.actions[idx].action;
    closeSymbianDialog();
    if (fn) fn();
  }

  function closeSymbianDialog() {
    activeDialog = null;
    symDialogBackdrop.className = "sym-dialog-backdrop";
    updateSoftkeys();
  }

  function showAppDetailsDialog(app) {
    if (!app) return;
    var html =
      '<div class="sym-dialog-head">' +
      '<img class="sym-dialog-icon" src="' + escapeHtml(app.iconDataUrl) + '" alt="">' +
      '<div><b>' + escapeHtml(app.name) + '</b><br><span style="font-size:11px;color:#9cb4cc">' + escapeHtml(app.fileName) + '</span></div>' +
      '</div>' +
      (app.developer ? ("<b>Developer:</b> " + escapeHtml(app.developer) + "<br>") : "") +
      (app.version ? ("<b>Version:</b> " + escapeHtml(app.version) + "<br>") : "") +
      "<b>Resolution:</b> " + escapeHtml(app.resolution || "240x320") + "<br>" +
      "<b>Size:</b> " + formatBytes(app.size || 0);
    showSymbianDialog("App Details", html, [{ label: "OK", primary: true }]);
  }

  function showRenameDialog(app) {
    if (!app) return;
    var html = 'Enter new display name:<input type="text" id="symRenameInput" value="' + escapeHtml(app.name) + '">';
    showSymbianDialog("Rename App", html, [
      {
        label: "Save",
        primary: true,
        action: function () {
          var inp = document.getElementById("symRenameInput");
          var val = inp ? inp.value.replace(/^\s+|\s+$/g, "") : "";
          if (val) {
            VxpStore.updateApp(app.id, { name: val }, function () { refreshInstalledApps(app.id); });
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
            VxpStore.removeApp(app.id, function () { refreshInstalledApps(); });
          }
        },
        { label: "Cancel" }
      ]
    );
  }

  function showAboutDialog() {
    showSymbianDialog(
      "MREmu",
      "MREmu ES5 Runtime<br>Apps and virtual D:/E:/C: drive files are stored in IndexedDB.<br><small style='color:#9cb4cc'>Tip: Press 1-9 in Options menus, Double-Back / EndCall to exit running app.</small>",
      [{ label: "OK", primary: true }]
    );
  }

  /* ================= Softkey & Virtual Keypad Events ================= */
  symLskBtn.onclick = function () {
    if (activeDialog) {
      triggerDialogAction(0);
      return;
    }
    if (menuStack.length > 0) {
      var cur = menuStack[menuStack.length - 1];
      activateMenuItem(cur, cur.activeIndex);
      return;
    }
    if (currentScreen === "files") openMenu(buildFilesRootMenu());
    else openMenu(buildAppsRootMenu());
  };

  symCskBtn.onclick = function () {
    if (activeDialog) {
      triggerDialogAction(activeDialog.focusIndex || 0);
      return;
    }
    if (menuStack.length > 0) { symLskBtn.onclick(); return; }
    if (currentScreen === "files") {
      var selEntry = vfsEntries[vfsSelectedIndex];
      if (selEntry && selEntry.type === "folder") {
        vfsFolderParts.push(selEntry.name);
        vfsSelectedIndex = 0;
        renderSymFiles();
      } else if (selEntry && selEntry.type === "file") {
        openMenu(buildFileManageSubmenu(selEntry));
      } else {
        triggerVfsUpload();
      }
      return;
    }
    if (installedApps.length > 0) openInstalledApp(installedApps[selectedIndex]);
    else vxpInput.click();
  };

  symRskBtn.onclick = function () {
    if (activeDialog) {
      var lastIdx = activeDialog.actions.length - 1;
      triggerDialogAction(lastIdx);
      return;
    }
    if (menuStack.length > 0) { popMenu(); return; }
    if (currentScreen === "files") {
      if (vfsFolderParts.length > 0) {
        vfsFolderParts.pop();
        vfsSelectedIndex = 0;
        renderSymFiles();
      } else {
        showSymbianApps();
      }
      return;
    }
    if (!isTouchDevice && !isKaiOS && !isCloudPhone) {
      symbianActive = false;
      syncCanvasLocation();
    } else {
      showAboutDialog();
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
    if (!emuRunning) return;
    runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code);
    setTimeout(function () {
      if (emuRunning) runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code);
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

  /* ================= Physical & T9 Keyboard Mapping ================= */
  var namedKeys = {
    "ArrowUp": MRE_CONST.VM_KEY_UP,
    "ArrowDown": MRE_CONST.VM_KEY_DOWN,
    "ArrowLeft": MRE_CONST.VM_KEY_LEFT,
    "ArrowRight": MRE_CONST.VM_KEY_RIGHT,
    "Enter": MRE_CONST.VM_KEY_OK,
    "SoftLeft": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "F1": MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    "SoftRight": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
    "F2": MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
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
    27: MRE_CONST.VM_KEY_BACK,
    112: MRE_CONST.VM_KEY_LEFT_SOFTKEY, 191: MRE_CONST.VM_KEY_LEFT_SOFTKEY,
    113: MRE_CONST.VM_KEY_RIGHT_SOFTKEY, 16: MRE_CONST.VM_KEY_RIGHT_SOFTKEY,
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

  function isLskEvent(e) {
    return e.key === "SoftLeft" || e.key === "F1" || e.keyCode === 112;
  }

  function isRskEvent(e) {
    return e.key === "SoftRight" || e.key === "F2" || e.key === "BrowserBack" || e.key === "GoBack" || e.keyCode === 113;
  }

  window.onkeydown = function (e) {
    if (deskVfsBackdrop.className.indexOf("open") !== -1 && e.key === "Escape") {
      e.preventDefault();
      deskVfsBackdrop.className = "desk-vfs-backdrop";
      return;
    }

    if (symbianActive && activeDialog) {
      var textInp = symDialogBody.querySelector("input[type='text']");
      var inpFocused = textInp && document.activeElement === textInp;

      if (isLskEvent(e)) {
        e.preventDefault();
        triggerDialogAction(0);
        return;
      }
      if (isRskEvent(e) || e.key === "Escape") {
        e.preventDefault();
        triggerDialogAction(activeDialog.actions.length - 1);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        triggerDialogAction(inpFocused ? 0 : (activeDialog.focusIndex || 0));
        return;
      }
      if (inpFocused) {
        if (e.key === "ArrowDown" && activeDialog.actions.length > 0) {
          e.preventDefault();
          textInp.blur();
          renderDialogButtonFocus();
        }
        return;
      }

      if (e.key === "ArrowUp" && textInp) {
        e.preventDefault();
        textInp.focus();
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "4") {
        e.preventDefault();
        activeDialog.focusIndex = (activeDialog.focusIndex - 1 + activeDialog.actions.length) % activeDialog.actions.length;
        renderDialogButtonFocus();
        return;
      }
      if (e.key === "ArrowRight" || e.key === "6") {
        e.preventDefault();
        activeDialog.focusIndex = (activeDialog.focusIndex + 1) % activeDialog.actions.length;
        renderDialogButtonFocus();
        return;
      }
      if (e.key === "Backspace") {
        e.preventDefault();
        triggerDialogAction(activeDialog.actions.length - 1);
        return;
      }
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
      } else if (e.key === "Enter" || isLskEvent(e) || e.key === "ArrowRight") {
        e.preventDefault();
        activateMenuItem(cur, cur.activeIndex);
      } else if (e.key === "Escape" || isRskEvent(e) || e.key === "ArrowLeft" || e.key === "Backspace") {
        e.preventDefault();
        popMenu();
      } else if (/^[1-9]$/.test(e.key)) {
        var numIdx = parseInt(e.key, 10) - 1;
        if (numIdx < cur.items.length && !cur.items[numIdx].disabled) {
          e.preventDefault();
          activateMenuItem(cur, numIdx);
        }
      }
      return;
    }

    if (symbianActive && currentScreen === "apps") {
      if (isLskEvent(e)) { e.preventDefault(); symLskBtn.onclick(); return; }
      if (isRskEvent(e) || e.key === "Escape") { e.preventDefault(); symRskBtn.onclick(); return; }
      if ((e.key === "ArrowUp" || e.key === "2") && installedApps.length) {
        e.preventDefault();
        var stepUp = (viewMode === "grid") ? 3 : 1;
        selectedIndex = (selectedIndex - stepUp + installedApps.length) % installedApps.length;
        renderAppList();
        return;
      }
      if ((e.key === "ArrowDown" || e.key === "8") && installedApps.length) {
        e.preventDefault();
        var stepDn = (viewMode === "grid") ? 3 : 1;
        selectedIndex = (selectedIndex + stepDn) % installedApps.length;
        renderAppList();
        return;
      }
      if ((e.key === "ArrowLeft" || e.key === "4") && installedApps.length) {
        e.preventDefault();
        selectedIndex = (selectedIndex - 1 + installedApps.length) % installedApps.length;
        renderAppList();
        return;
      }
      if ((e.key === "ArrowRight" || e.key === "6") && installedApps.length) {
        e.preventDefault();
        selectedIndex = (selectedIndex + 1) % installedApps.length;
        renderAppList();
        return;
      }
      if (e.key === "Enter" || e.key === "5") {
        e.preventDefault();
        symCskBtn.onclick();
        return;
      }
      if (e.key === "*") {
        e.preventDefault();
        showSymbianFiles();
        return;
      }
      if (e.key === "#") {
        e.preventDefault();
        viewMode = (viewMode === "list") ? "grid" : "list";
        renderAppList();
        return;
      }
      return;
    }

    if (symbianActive && currentScreen === "files") {
      if (isLskEvent(e)) { e.preventDefault(); symLskBtn.onclick(); return; }
      if (isRskEvent(e) || e.key === "Escape" || e.key === "Backspace") { e.preventDefault(); symRskBtn.onclick(); return; }
      if ((e.key === "ArrowUp" || e.key === "2") && vfsEntries.length) {
        e.preventDefault();
        vfsSelectedIndex = (vfsSelectedIndex - 1 + vfsEntries.length) % vfsEntries.length;
        renderSymFiles();
        return;
      }
      if ((e.key === "ArrowDown" || e.key === "8") && vfsEntries.length) {
        e.preventDefault();
        vfsSelectedIndex = (vfsSelectedIndex + 1) % vfsEntries.length;
        renderSymFiles();
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "4") {
        e.preventDefault();
        switchDriveRelative(-1);
        return;
      }
      if (e.key === "ArrowRight" || e.key === "6") {
        e.preventDefault();
        switchDriveRelative(1);
        return;
      }
      if (e.key === "1") { e.preventDefault(); vfsDrive = "E"; vfsFolderParts = []; vfsSelectedIndex = 0; renderSymFiles(); return; }
      if (e.key === "2") { e.preventDefault(); vfsDrive = "D"; vfsFolderParts = []; vfsSelectedIndex = 0; renderSymFiles(); return; }
      if (e.key === "3") { e.preventDefault(); vfsDrive = "C"; vfsFolderParts = []; vfsSelectedIndex = 0; renderSymFiles(); return; }
      if (e.key === "0") { e.preventDefault(); triggerVfsUpload(); return; }
      if (e.key === "#") {
        e.preventDefault();
        if (vfsEntries[vfsSelectedIndex] && vfsEntries[vfsSelectedIndex].type === "file") {
          promptRenameVfsEntry(vfsEntries[vfsSelectedIndex]);
        }
        return;
      }
      if (e.key === "*") {
        e.preventDefault();
        if (vfsEntries[vfsSelectedIndex]) promptDeleteVfsEntry(vfsEntries[vfsSelectedIndex]);
        return;
      }
      if (e.key === "Enter" || e.key === "5") {
        e.preventDefault();
        symCskBtn.onclick();
        return;
      }
      return;
    }

    if (!emuRunning) return;

    if (e.key === "EndCall" || e.key === "Home") {
      e.preventDefault();
      handleAppSelfExit();
      return;
    }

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
      checkRuntimeExited();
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
  VfsDrive.init(runtime, function (migratedCount) {
    refreshVfsViews();
    if (migratedCount > 0) {
      appendLog("Migrated " + migratedCount + " VFS file(s) from localStorage to IndexedDB.");
    }
    appendLog("Ready. Apps and D:/E:/C: VFS files are stored in IndexedDB.");
  });
  emuLoop();

  var fontPath = getQueryParam("font") || "unifont.bin";
  var urlVxp = getQueryParam("vxp");

  loadUnifontFromUrl(fontPath, function () {
    if (urlVxp) {
      loadVxpFromUrl(urlVxp);
    }
  });
})();
