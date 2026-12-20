// Cinder website: system tabs (opened on the visitor's system), copy buttons, the preview's
// switches, FAQ and guide links. Without it every download, command and answer is still on the page.
(function () {
  "use strict";

  function guessOS() {
    const ua = navigator.userAgent || "";
    const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
    if (/android|iphone|ipad|ipod/i.test(ua) || (/Mac/.test(plat) && navigator.maxTouchPoints > 1)) return { os: "mobile" };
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
      if (v.architecture === "arm" && guess.os !== "macos") guess.arm = true;
      if (v.architecture === "x86" && guess.os === "macos") guess.intelMac = true;
      return guess;
    }, function () { return guess; });
  }

  // ---- system tabs (WAI-ARIA tabs: arrows move, Home/End jump) ----
  function setupTabs(guess) {
    const list = document.querySelector(".os-tabs");
    if (!list) return;
    const tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
    const panels = tabs.map(function (t) { return document.getElementById(t.getAttribute("aria-controls")); });
    function select(i, focus) {
      tabs.forEach(function (t, k) {
        const on = k === i;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        panels[k].hidden = !on;
      });
      if (focus) tabs[i].focus();
      document.querySelectorAll(".dl-row").forEach(function (a) {
        a.classList.toggle("detected", a.getAttribute("data-os") === tabs[i].getAttribute("data-os"));
      });
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { select(i, false); });
      t.addEventListener("keydown", function (e) {
        let n = -1;
        if (e.key === "ArrowRight" || e.key === "ArrowDown") n = (i + 1) % tabs.length;
        else if (e.key === "ArrowLeft" || e.key === "ArrowUp") n = (i - 1 + tabs.length) % tabs.length;
        else if (e.key === "Home") n = 0;
        else if (e.key === "End") n = tabs.length - 1;
        if (n >= 0) { e.preventDefault(); select(n, true); }
      });
    });
    list.hidden = false;
    let start = tabs.findIndex(function (t) { return t.getAttribute("data-os") === guess.os; });
    select(start < 0 ? 0 : start, false);

    const note = document.getElementById("get-note");
    let msg = "";
    if (guess.os === "mobile") msg = "Cinder is for Discord's desktop app on Windows, macOS and Linux. Open this page on your computer to get it.";
    else if (guess.os === "windows" && guess.arm) msg = "There's no Cinder build for Windows on Arm yet. It is in progress.";
    else if (guess.os === "macos" && guess.intelMac) msg = "Cinder's macOS build is for Apple silicon (M1 or newer). Intel Macs are planned.";
    else if (guess.os === "linux" && guess.arm) msg = "There's no Cinder build for Linux on Arm yet. It is planned.";
    if (note && msg) { note.textContent = msg; note.hidden = false; }
  }

  // ---- copy buttons: always shown; without the clipboard API they select the command ----
  function setupCopy() {
    document.querySelectorAll(".cmd-box").forEach(function (box) {
      const btn = box.querySelector(".copy");
      const code = box.querySelector("code");
      if (!btn || !code) return;
      const label = btn.querySelector(".copy-text");
      function flash(text) {
        if (label) label.textContent = text;
        btn.classList.add("done");
        btn.setAttribute("aria-label", text === "Copied" ? "Copied" : "Copy command");
        setTimeout(function () {
          if (label) label.textContent = "Copy";
          btn.classList.remove("done");
          btn.setAttribute("aria-label", "Copy command");
        }, 1800);
      }
      function selectIt() {
        const r = document.createRange();
        r.selectNodeContents(code);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      }
      btn.addEventListener("click", function () {
        const text = code.textContent.trim();
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(function () { flash("Copied"); }, function () { selectIt(); flash("Selected"); });
        } else {
          selectIt();
          let ok = false;
          try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
          flash(ok ? "Copied" : "Selected");
        }
      });
    });
  }

  // ---- the drawings: switches and the channel pills respond like the real thing ----
  function setupPreview() {
    document.querySelectorAll(".mk-switch").forEach(function (sw) {
      sw.addEventListener("click", function () {
        sw.setAttribute("aria-checked", sw.getAttribute("aria-checked") === "true" ? "false" : "true");
      });
    });
    document.querySelectorAll('[role="radiogroup"]').forEach(function (g) {
      const radios = Array.prototype.slice.call(g.querySelectorAll('[role="radio"]'));
      function pick(i, focus) {
        radios.forEach(function (r, k) { r.setAttribute("aria-checked", k === i ? "true" : "false"); r.tabIndex = k === i ? 0 : -1; });
        if (focus) radios[i].focus();
      }
      radios.forEach(function (r, i) {
        r.addEventListener("click", function () { pick(i, false); });
        r.addEventListener("keydown", function (e) {
          let n = -1;
          if (e.key === "ArrowRight" || e.key === "ArrowDown") n = (i + 1) % radios.length;
          else if (e.key === "ArrowLeft" || e.key === "ArrowUp") n = (i - 1 + radios.length) % radios.length;
          if (n >= 0) { e.preventDefault(); pick(n, true); }
        });
      });
    });
  }

  // FAQ: a link to #question opens that answer.
  function openTarget() {
    const el = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (el && el.tagName === "DETAILS") el.open = true;
  }

  // Install guide: mark the section in view in the list of sections.
  function setupToc() {
    const links = document.querySelectorAll(".toc a");
    if (!links.length || !("IntersectionObserver" in window)) return;
    const byId = {};
    links.forEach(function (a) { byId[a.getAttribute("href").slice(1)] = a; });
    const io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        links.forEach(function (a) { a.classList.remove("active"); });
        const a = byId[en.target.id];
        if (a) a.classList.add("active");
      });
    }, { rootMargin: "-20% 0px -70% 0px" });
    Object.keys(byId).forEach(function (id) { const s = document.getElementById(id); if (s) io.observe(s); });
  }

  openTarget();
  window.addEventListener("hashchange", openTarget);
  setupCopy();
  setupPreview();
  setupToc();
  archOf(guessOS()).then(setupTabs);
})();
