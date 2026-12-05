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

      function loadVxpFile(file) {
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function (ev) {
          try {
            document.body.className = document.body.className.replace(/\bno-app\b/g, "");
            runtime.launch(new Uint8Array(ev.target.result), file.name);
          } catch (err) {
            appendLog("ERROR: " + err.message);
          }
        };
        reader.readAsArrayBuffer(file);
      }
var jitToggle = document.getElementById("jitToggle");
if (jitToggle) {
  jitToggle.onchange = function () {
    runtime.cpu.useJit = jitToggle.checked;
  };
}
      vxpInput.onchange = function (e) { loadVxpFile(e.target.files[0]); };

      document.getElementById("kaiosPrompt").onclick = function () { vxpInput.click(); };

      window.ondragover = function (e) { e.preventDefault(); };
      window.ondrop = function (e) {
        e.preventDefault();
        if (e.dataTransfer && e.dataTransfer.files.length) loadVxpFile(e.dataTransfer.files[0]);
      };
document.getElementById("sf2File").onchange = function (e) {
  var file = e.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function (ev) {
    try {
      runtime.loadSoundFont(new Uint8Array(ev.target.result));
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
          appendLog("Loaded Unifont (" + runtime.unifontBin.length + " bytes)");
        };
        reader.readAsArrayBuffer(file);
      };

      document.getElementById("shotBtn").onclick = function () {
        var a = document.createElement("a");
        a.download = "mremu_screenshot.png";
        a.href = canvas.toDataURL("image/png");
        a.click();
      };

      document.getElementById("dumpBtn").onclick = function () {
        if (runtime.cpu && runtime.cpu.dumpState) runtime.cpu.dumpState("MANUAL DUMP");
      };

      document.getElementById("clearSavesBtn").onclick = function () {
        var keys = [];
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf("mremu_es5_vfs_") === 0) keys.push(k);
        }
        for (var j = 0; j < keys.length; j++) localStorage.removeItem(keys[j]);
        runtime.vfs = {};
        appendLog("Cleared " + keys.length + " saved file(s).");
      };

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
      /* Desktop On-Screen Keypad */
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
      for (var i = 0; i < buttons.length; i++) {
        (function (label, code) {
          var btn = document.createElement("button");
          btn.textContent = label;
          btn.onmousedown = function () { runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code); };
          btn.onmouseup = function () { runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code); };
          btn.ontouchstart = function (ev) { ev.preventDefault(); runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, code); };
          btn.ontouchend = function (ev) { ev.preventDefault(); runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, code); };
          pad.appendChild(btn);
        })(buttons[i][0], buttons[i][1]);
      }

      /* OS-Friendly Keyboard Mapping (KaiOS physical keys + Desktop Windows/Linux/macOS) */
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
        if (!runtime.app && isKaiOS && (e.key === "Enter" || e.keyCode === 13 || e.key === "SoftLeft")) {
          e.preventDefault();
          vxpInput.click();
          return;
        }
        var k = resolveKey(e);
        if (k !== undefined) {
          e.preventDefault();
          runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_DOWN, k);
        }
      };

      window.onkeyup = function (e) {
        var k = resolveKey(e);
        if (k !== undefined) {
          e.preventDefault();
          runtime.pushKeyEvent(MRE_CONST.VM_KEY_EVENT_UP, k);
        }
      };

      /* Touch & Mouse Pen Input */
      var penDown = false;
      function canvasPos(clientX, clientY) {
        var r = canvas.getBoundingClientRect();
        return [
          Math.floor((clientX - r.left) * MRE_CONST.SCREEN_WIDTH / r.width),
          Math.floor((clientY - r.top) * MRE_CONST.SCREEN_HEIGHT / r.height)
        ];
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

      /* Per-App FPS UI Binding */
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

      var raf = window.requestAnimationFrame || function (cb) { return setTimeout(cb, 16); };
      var lastTickMs = 0;
      function emuLoop() {
        var fps = runtime.targetFps || 0;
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
        if (fps > 60) {
          setTimeout(emuLoop, Math.max(4, Math.floor(1000 / fps)));
        } else {
          raf(emuLoop);
        }
      }
      emuLoop();
      
      appendLog("Ready (Desktop Mode). Load or drag & drop a .vxp file.");
    })();
