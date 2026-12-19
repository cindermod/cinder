// Plugins page: search and filters over the cards already in the page.
(function () {
  "use strict";
  const q = document.getElementById("q");
  const status = document.getElementById("status");
  const tag = document.getElementById("tag");
  const list = document.getElementById("plugins");
  const count = document.getElementById("count");
  const empty = document.getElementById("empty");
  if (!q || !list) return;
  const cards = Array.prototype.map.call(list.children, function (li) {
    return { el: li, text: li.textContent.toLowerCase(), status: li.dataset.status, tags: (li.dataset.tags || "").split("|") };
  });
  const total = cards.length;

  function apply() {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const s = status.value, t = tag.value;
    let shown = 0;
    cards.forEach(function (c) {
      const ok = (!s || c.status === s) && (!t || c.tags.indexOf(t) >= 0) &&
        words.every(function (w) { return c.text.indexOf(w) >= 0; });
      c.el.hidden = !ok;
      if (ok) shown++;
    });
    count.textContent = shown === total ? total + " plugins" : shown + " of " + total + " plugins";
    empty.hidden = shown !== 0;
    const params = new URLSearchParams();
    if (q.value) params.set("q", q.value);
    if (s) params.set("status", s);
    if (t) params.set("tag", t);
    const qs = params.toString();
    history.replaceState(null, "", qs ? "?" + qs : location.pathname);
  }

  const start = new URLSearchParams(location.search);
  q.value = start.get("q") || "";
  if (start.get("status")) status.value = start.get("status");
  if (start.get("tag")) tag.value = start.get("tag");
  q.addEventListener("input", apply);
  status.addEventListener("change", apply);
  tag.addEventListener("change", apply);
  q.form.addEventListener("submit", function (e) { e.preventDefault(); });
  document.getElementById("reset").addEventListener("click", function (e) {
    e.preventDefault();
    q.value = ""; status.value = ""; tag.value = "";
    apply();
    q.focus();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "/" && document.activeElement !== q && !/input|select|textarea/i.test(document.activeElement.tagName)) {
      e.preventDefault();
      q.focus();
    }
  });
  if (q.value || status.value || tag.value) apply();
})();
