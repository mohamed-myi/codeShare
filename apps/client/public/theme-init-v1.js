// Served with immutable caching. Bump the filename and index.html URL on every change.
(() => {
  let theme;
  try {
    theme = localStorage.getItem("codeshare:theme");
  } catch {
    // Storage may be blocked.
  }
  if (theme !== "light" && theme !== "dark") {
    theme = "dark";
    try {
      if (window.matchMedia("(prefers-color-scheme: light)").matches) theme = "light";
    } catch {
      // Use dark when the browser cannot report a preference.
    }
  }
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#ffffff" : "#09090b";
})();
