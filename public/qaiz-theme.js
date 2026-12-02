(() => {
  "use strict";
  const root = document.documentElement;
  const key = "qaiz-theme";

  function savedTheme() {
    try { return localStorage.getItem(key); }
    catch { return null; }
  }
  function currentTheme() { return root.dataset.theme === "light" ? "light" : "dark"; }
  function refreshChrome() {
    const light = currentTheme() === "light";
    const control = document.getElementById("qaiz-theme-toggle");
    const label = light ? "ダークモードに切り替える" : "ライトモードに切り替える";
    control?.setAttribute("aria-label", label);
    control?.setAttribute("title", label);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(root).getPropertyValue("--bg").trim();
  }
  function changeTheme(theme) {
    root.dataset.theme = theme;
    refreshChrome();
    document.dispatchEvent(new Event("qaiz-theme-change"));
  }
  function restoreTheme(theme) {
    if ((theme === "dark" || theme === "light") && theme !== currentTheme()) changeTheme(theme);
  }

  const initial = savedTheme();
  if (initial === "light" || initial === "dark") root.dataset.theme = initial;
  document.addEventListener("DOMContentLoaded", () => {
    refreshChrome();
    document.getElementById("qaiz-theme-toggle")?.addEventListener("click", () => {
      const theme = currentTheme() === "light" ? "dark" : "light";
      const apply = () => {
        try { localStorage.setItem(key, theme); } catch { /* The current tab can still switch. */ }
        changeTheme(theme);
      };
      if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        document.startViewTransition(apply);
      } else apply();
    });
  });
  window.addEventListener("pageshow", () => restoreTheme(savedTheme()));
  window.addEventListener("storage", event => {
    if (event.key === key) restoreTheme(event.newValue);
  });
})();
