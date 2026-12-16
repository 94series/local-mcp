import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const rendererSrcDir = path.join(rootDir, "desktop", "renderer-src");
const copyFilePath = path.join(rootDir, "src", "ui", "copy.js").replace(/\\/g, "/");

function createDesktopCopyTrimPlugin() {
  let cachedCode = null;
  return {
    name: "lmcp-desktop-copy-trim",
    async load(id) {
      const cleanId = String(id || "").split("?")[0].replace(/\\/g, "/");
      if (cleanId !== copyFilePath) return null;
      if (cachedCode) return cachedCode;
      const rawSource = fs.readFileSync(path.join(rootDir, "src", "ui", "copy.js"), "utf8");
      const mod = await import(`${pathToFileURL(path.join(rootDir, "src", "ui", "copy.js")).href}?t=${Date.now()}`);
      const desktopLocales = {};
      for (const [localeCode, localeData] of Object.entries(mod.UI_LOCALES || {})) {
        const trimmed = { ...localeData };
        delete trimmed.share;
        delete trimmed.createModal;
        delete trimmed.projectModal;
        delete trimmed.permsModal;
        delete trimmed.auth;
        delete trimmed.uiUpdate;
        delete trimmed.nav;
        delete trimmed.agentHints;
        trimmed.workbench = {
          rooms: localeData?.workbench?.rooms || {},
        };
        desktopLocales[localeCode] = trimmed;
      }
      const headMarker = "const ZH_COPY =";
      const tailMarker = "export const UI_COPY = UI_LOCALES.zh;";
      const headIdx = rawSource.indexOf(headMarker);
      const tailIdx = rawSource.indexOf(tailMarker);
      if (headIdx < 0 || tailIdx < 0 || tailIdx <= headIdx) {
        return null;
      }
      cachedCode = [
        rawSource.slice(0, headIdx),
        `export const UI_LOCALES = Object.freeze(${JSON.stringify(desktopLocales)});\n\n`,
        rawSource.slice(tailIdx),
      ].join("");
      return cachedCode;
    },
  };
}

export default defineConfig({
  root: rendererSrcDir,
  base: "./",
  plugins: [createDesktopCopyTrimPlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@": rendererSrcDir,
    },
  },
  build: {
    outDir: path.join(rootDir, "desktop", "renderer-dist"),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, "/");
          if (!norm.includes("/node_modules/")) return undefined;
          if (norm.includes("/lucide-react/")) return "vendor-icons";
          if (
            norm.includes("/react/") ||
            norm.includes("/react-dom/") ||
            norm.includes("/scheduler/") ||
            norm.includes("/radix-ui/") ||
            norm.includes("/@radix-ui/")
          ) {
            return "vendor-ui";
          }
          return undefined;
        },
      },
    },
  },
});
