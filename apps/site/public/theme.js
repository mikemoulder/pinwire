// Pinwire theme: light or dark. Loaded in <head> without defer so the theme is set before the
// first paint (no flash). The visitor's choice is kept in localStorage; until they choose, the page
// follows the system setting, live. Any element with [data-theme-toggle] switches it, including
// ones React renders later (one delegated listener).
(function () {
  var KEY = "pinwire.theme";
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  var stored = function () {
    try {
      var t = localStorage.getItem(KEY);
      return t === "light" || t === "dark" ? t : null;
    } catch (e) {
      return null;
    }
  };
  var system = function () { return media && media.matches ? "dark" : "light"; };
  var label = function (t) {
    var next = t === "dark" ? "light" : "dark";
    var els = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < els.length; i++) els[i].setAttribute("aria-label", "Switch to " + next + " theme");
  };
  var apply = function (t, animate) {
    if (animate) {
      root.classList.add("theme-swap");
      setTimeout(function () { root.classList.remove("theme-swap"); }, 260);
    }
    root.setAttribute("data-theme", t);
    root.setAttribute("data-tone", t); // the design kit's dark-page rules read data-tone
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", t === "dark" ? "#050505" : "#fafafa");
    label(t);
    try { window.dispatchEvent(new CustomEvent("pinwire:theme", { detail: t })); } catch (e) {}
  };
  apply(stored() || system(), false);
  if (media && media.addEventListener)
    media.addEventListener("change", function () { if (!stored()) apply(system(), true); });
  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest("[data-theme-toggle]") : null;
    if (!b) return;
    var t = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    try { localStorage.setItem(KEY, t); } catch (err) {}
    apply(t, true);
  });
  // other tabs follow
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(stored() || system(), true); });
  document.addEventListener("DOMContentLoaded", function () { label(root.getAttribute("data-theme")); });
})();
