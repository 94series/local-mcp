(() => {
  try {
    var raw = localStorage.getItem("lmcp_ui_theme");
    var mode = raw === "auto" || raw === "light" || raw === "dark" ? raw : "auto";
    var mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    var isDark = mode === "dark" || (mode === "auto" && Boolean(mq && mq.matches));
    var root = document.documentElement;
    root.classList.toggle("dark", isDark);
    root.dataset.themeMode = mode;
    root.style.colorScheme = isDark ? "dark" : "light";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", isDark ? "#111110" : "#f5f4f1");
    }
    if (window.mcpMobile && typeof window.mcpMobile.syncTheme === "function") {
      window.mcpMobile.syncTheme(mode, isDark, isDark ? "#111110" : "#f5f4f1");
    }
    if (window.mcpMobile && typeof window.mcpMobile.getSafeInsetsJson === "function") {
      var insetsRaw = window.mcpMobile.getSafeInsetsJson();
      if (insetsRaw) {
        var ins = JSON.parse(insetsRaw);
        if (ins && typeof ins === "object") {
          if (typeof ins.top === "number") root.style.setProperty("--safe-top", ins.top + "px");
          if (typeof ins.bottom === "number") root.style.setProperty("--safe-bottom", ins.bottom + "px");
          if (typeof ins.left === "number") root.style.setProperty("--safe-left", ins.left + "px");
          if (typeof ins.right === "number") root.style.setProperty("--safe-right", ins.right + "px");
          if (typeof ins.imeBottom === "number") root.style.setProperty("--ime-bottom", ins.imeBottom + "px");
        }
      }
    }
  } catch {}
})();
