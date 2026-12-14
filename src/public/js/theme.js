/*
 * Day / night theme, shared by every page (index, receive, send).
 *
 * style.css holds the day tokens in `:root` and the night ones as `--d-*`,
 * remapped under `:root[data-theme="dark"]` (and under the OS dark preference
 * when no explicit choice was made). This script only decides which theme
 * applies and wires the sun / moon button that sidebar.js puts next to the
 * settings cog.
 *
 * Decision: the visitor's last click (stored in localStorage) wins; with no
 * stored choice the system preference (prefers-color-scheme) is followed.
 * Same behaviour as psymap (this file is a copy of psymap/web/theme.js with
 * a different storage key).
 *
 * It is a classic (non-module) script loaded synchronously in <head>, so the
 * attribute is set before the first paint: a module would run after it and
 * the page would flash in the wrong theme.
 */
(function () {
  var KEY = "websend.theme";
  var root = document.documentElement;

  function stored() {
    // Storage can be disabled (private mode, strict settings): no choice.
    try {
      var v = localStorage.getItem(KEY);
      return v === "dark" || v === "light" ? v : null;
    } catch (e) {
      return null;
    }
  }

  function systemTheme() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  // <meta name="theme-color"> colors the browser bar, and the status bar of
  // the installed app (PWA). It follows the page background so the bar does
  // not stay purple over a dark page. The color is read from style.css
  // (--bg) rather than written here a second time: this script comes after
  // the stylesheet link, and the browser waits for that stylesheet before
  // running it, so the computed value is already there.
  var themeMeta = document.querySelector('meta[name="theme-color"]');

  function apply(theme) {
    root.setAttribute("data-theme", theme);
    var bg = getComputedStyle(root).getPropertyValue("--bg").trim();
    if (themeMeta && bg) themeMeta.setAttribute("content", bg);
  }

  apply(stored() || systemTheme());

  // Follow live system changes (automatic night mode) until the visitor
  // makes an explicit choice.
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () {
      if (!stored()) apply(systemTheme());
    });
  }

  // Any element with data-theme-toggle flips the theme (the button lives in
  // the page body, which does not exist yet when this script runs).
  document.addEventListener("click", function (e) {
    if (!e.target.closest || !e.target.closest("[data-theme-toggle]")) return;
    var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, next);
    } catch (err) {
      // Best effort: the choice still holds until the page is reloaded.
    }
    apply(next);
  });
})();
