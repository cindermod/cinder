// Plugins page: search, status chips and the tag filter over the cards already in the page.
(function () {
  "use strict";
  const q = document.getElementById("q");
  const chips = Array.prototype.slice.call(document.querySelectorAll("#status .chip"));
  const tag = document.getElementById("tag");
  const list = document.getElementById("plugins");
  const count = document.getElementById("count");
  const empty = document.getElementById("empty");
  if (!q || !list) return;
  const cards = Array.prototype.map.call(list.children, function (li) {
    return { el: li, text: li.textContent.toLowerCase(), status: li.dataset.status, tags: (li.dataset.tags || "").split("|") };
  });
  const total = cards.length;

  // Long notes show three lines; "More" opens the rest.
  list.querySelectorAll(".pnote").forEach(function (n, i) {
    if (n.scrollHeight <= n.clientHeight + 2) return;
    n.id = n.id || "pnote-" + i;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pmore";
    b.textContent = "More";
    b.setAttribute("aria-expanded", "false");
    b.setAttribute("aria-controls", n.id);
    b.addEventListener("click", function () {
      const open = n.classList.toggle("open");
      b.textContent = open ? "Less" : "More";
      b.setAttribute("aria-expanded", open ? "true" : "false");
    });
    n.insertAdjacentElement("afterend", b);
  });
  let status = "";

  function setStatus(s) {
    status = s;
    chips.forEach(function (c) { c.setAttribute("aria-pressed", c.dataset.status === s ? "true" : "false"); });
  }

  function apply() {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const t = tag.value;
    let shown = 0;
    cards.forEach(function (c) {
      const ok = (!status || c.status === status) && (!t || c.tags.indexOf(t) >= 0) &&
        words.every(function (w) { return c.text.indexOf(w) >= 0; });
      c.el.hidden = !ok;
      if (ok) shown++;
    });
    count.textContent = shown === total ? total + " plugins" : shown + " of " + total + " plugins";
    empty.hidden = shown !== 0;
    const params = new URLSearchParams();
    if (q.value) params.set("q", q.value);
    if (status) params.set("status", status);
    if (t) params.set("tag", t);
    const qs = params.toString();
    history.replaceState(null, "", qs ? "?" + qs : location.pathname);
  }

  const start = new URLSearchParams(location.search);
  q.value = start.get("q") || "";
  if (start.get("status") && chips.some(function (c) { return c.dataset.status === start.get("status"); })) setStatus(start.get("status"));
  if (start.get("tag")) tag.value = start.get("tag");
  q.addEventListener("input", apply);
  tag.addEventListener("change", apply);
  chips.forEach(function (c) { c.addEventListener("click", function () { setStatus(c.dataset.status); apply(); }); });
  q.form.addEventListener("submit", function (e) { e.preventDefault(); });
  document.getElementById("reset").addEventListener("click", function () {
    q.value = ""; tag.value = ""; setStatus("");
    apply();
    q.focus();
  });
  document.addEventListener("keydown", function (e) {
    const a = document.activeElement;
    if (e.key === "/" && a !== q && !/input|select|textarea/i.test(a.tagName) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      q.focus();
    }
  });
  if (q.value || status || tag.value) apply();
})();
