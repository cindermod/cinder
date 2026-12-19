// Cinder website: picks the download for this system and adds copy buttons. Everything works
// without it (all downloads and commands are plain links and text).
(function () {
  "use strict";

  const NAMES = { windows: "Windows", macos: "macOS", linux: "Linux" };

  function guessOS() {
    const ua = navigator.userAgent || "";
    const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
    if (/android|iphone|ipad|ipod/i.test(ua) || (/Mac/.test(plat) && navigator.maxTouchPoints > 1)) return { os: "mobile" };
    // The user agent first (it names the system), the platform only when the user agent doesn't.
    if (/windows/i.test(ua)) return { os: "windows" };
    if (/mac os x|macintosh/i.test(ua)) return { os: "macos" };
    if (/linux|x11|cros/i.test(ua)) return { os: "linux", arm: /aarch64|arm/i.test(plat + " " + ua) };
    if (/win/i.test(plat)) return { os: "windows" };
    if (/mac/i.test(plat)) return { os: "macos" };
    if (/linux/i.test(plat)) return { os: "linux", arm: /aarch64|arm/i.test(plat) };
    return { os: "" };
  }

  // Chromium can tell x86 from Arm; elsewhere assume the common case (x64 PCs, Apple silicon Macs).
  function archOf(guess) {
    const uad = navigator.userAgentData;
    if (!uad || !uad.getHighEntropyValues) return Promise.resolve(guess);
    const same = { windows: /win/i, macos: /mac/i, linux: /linux|chrome os/i }[guess.os];
    if (!same || !same.test(uad.platform || "")) return Promise.resolve(guess);
    return uad.getHighEntropyValues(["architecture"]).then(function (v) {
      if (v.architecture === "arm") guess.arm = true;
      if (v.architecture === "x86" && guess.os === "macos") guess.intelMac = true;
      return guess;
    }, function () { return guess; });
  }

  function setupDownload(guess) {
    const box = document.getElementById("download");
    if (!box) return;
    let data = {};
    try { data = JSON.parse(box.getAttribute("data-downloads")); } catch (e) { return; }
    const btn = document.getElementById("dl-main");
    const label = document.getElementById("dl-label");
    const note = document.getElementById("dl-note");
    const os = guess.os;
    let unsupported = "";
    if (os === "mobile") unsupported = "Cinder is for Discord's desktop app. Open this page on your computer to download it.";
    else if (os === "windows" && guess.arm) unsupported = "There's no Cinder build for Windows on Arm yet. It is planned.";
    else if (os === "macos" && guess.intelMac) unsupported = "Cinder's macOS build is for Apple silicon (M1 or newer). Intel Macs are planned.";
    else if (os === "linux" && guess.arm) unsupported = "There's no Cinder build for Linux on Arm yet. It is planned.";

    if (unsupported || !data[os]) {
      label.textContent = "See all downloads";
      btn.setAttribute("href", "#all-downloads");
      if (unsupported) { note.textContent = unsupported; note.hidden = false; }
      return;
    }
    btn.setAttribute("href", data[os].url);
    label.textContent = "Download for " + NAMES[os];
    const hint = {
      macos: "For Macs with Apple silicon (M1 or newer).",
      linux: "Easiest on Linux: the one-line installer below sets everything up from this download.",
    }[os];
    if (hint) {
      note.textContent = hint;
      note.hidden = false;
      note.classList.add("quiet");
    }
    document.querySelectorAll('.dl-alt[data-os="' + os + '"]').forEach(function (a) { a.classList.add("detected"); });
  }

  function markCommands(guess) {
    const wrap = document.getElementById("cmds");
    if (!wrap || !guess.os || guess.os === "mobile") return;
    wrap.querySelectorAll(".cmd").forEach(function (c) {
      if ((c.getAttribute("data-os") || "").split(" ").indexOf(guess.os) >= 0) {
        c.classList.add("detected");
        wrap.insertBefore(c, wrap.firstChild);
      }
    });
  }

  function setupCopy() {
    if (!navigator.clipboard) return;
    document.querySelectorAll(".cmd-box").forEach(function (box) {
      const btn = box.querySelector(".copy");
      const code = box.querySelector("code");
      if (!btn || !code) return;
      btn.hidden = false;
      btn.setAttribute("aria-label", "Copy command");
      btn.addEventListener("click", function () {
        navigator.clipboard.writeText(code.textContent.trim()).then(function () {
          btn.textContent = "Copied";
          btn.classList.add("done");
          setTimeout(function () { btn.textContent = "Copy"; btn.classList.remove("done"); }, 1800);
        });
      });
    });
  }

  // FAQ: a link to #question opens that answer.
  function openTarget() {
    const el = location.hash && document.getElementById(location.hash.slice(1));
    if (el && el.tagName === "DETAILS") el.open = true;
  }

  openTarget();
  window.addEventListener("hashchange", openTarget);
  setupCopy();
  archOf(guessOS()).then(function (g) { setupDownload(g); markCommands(g); });
})();
