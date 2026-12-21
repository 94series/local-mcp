import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  applyAvailabilityToProbe,
  evaluateEngineAvailability,
  inspectGeminiAuth,
} from "../availability.js";
import { launchDesktopAppWindow, pushViaCua, stopViaCua } from "../cua-push.js";
import { resolveEngineDispatchDefaults } from "../model-catalog.js";
import { isCuaDriverAvailable } from "../../tools/desktop-cua.js";
import {
  createBinResolver,
  findBundledAppExecutable,
  guardMacAppQuarantine,
  resolveCwdPath,
} from "./bin-resolve.js";
import {
  createCliProcessCanceller,
  createCliProcessInspector,
  createWindowProbeState,
  formatCuaDispatchResult,
  spawnAsyncCli,
} from "./cli-runner.js";
import {
  prepareFolderContextForEngine,
  resolveLocalMcpHostEndpoint,
} from "../../bots/cli-inject.js";

export function parseGeminiLine(line, state) {
  try {
    const obj = JSON.parse(line);
    if (typeof obj.response === "string") state.finalMessage = obj.response;
    if (obj.session_id) state.sessionId = String(obj.session_id);
  } catch {
    // Non-JSON line.
  }
}

export function createGeminiCliAdapter({
  config,
  findBin: findBinOverride,
  findBundled: findBundledOverride,
  spawnCli: spawnCliOverride,
  launchApp: launchAppOverride,
  openWindowWaitMs,
  sleepFn,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("gemini", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveGeminiBin = createBinResolver({
    findBinOverride,
    names: ["gemini"],
    env: effectiveEnv,
    home: effectiveHome,
  });
  const findBin = () => resolveGeminiBin().path;
  const findBundled = () =>
    typeof findBundledOverride === "function"
      ? findBundledOverride()
      : typeof findBinOverride === "function"
      ? ""
      : findBundledAppExecutable("gemini", { home: effectiveHome, env: effectiveEnv });
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const isCliReady = (bin) => Boolean(bin && inspectGeminiAuth({ home: effectiveHome, env: effectiveEnv })?.loggedIn);
  const buildLaunchFn = (desktopExe) =>
    typeof launchAppOverride === "function"
      ? launchAppOverride
      : desktopExe && (cuaClient || isCuaDriverAvailable())
      ? () => launchDesktopAppWindow({ executable: desktopExe, env: effectiveEnv })
      : undefined;

  return {
    name: "gemini",
    supportsPush: true,
    async refreshProbe(opts) {
      await winState.refresh(opts);
    },
    probe() {
      const binRes = resolveGeminiBin();
      const bin = binRes.path;
      const desktopExe = findBundled();
      const dataDir = path.join(effectiveHome, ".gemini");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const browserWindowDetected = Boolean(windowDetected && win.isBrowser);
      const desktopRunning = Boolean(windowDetected && !win.isBrowser);
      const desktopInstalled = Boolean(desktopRunning || desktopExe);
      const geminiAuth = bin ? inspectGeminiAuth({ home: effectiveHome, env: effectiveEnv }) : undefined;
      const cliReady = Boolean(bin && geminiAuth?.loggedIn);
      const transport = cliReady
        ? "gemini_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "gemini_cli"
        : "none";
      const available = Boolean(cliReady || windowDetected || bin);
      const baseProbe = {
        engine: "gemini",
        available,
        installed: Boolean(bin || desktopInstalled),
        running: desktopRunning,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning,
        desktopExecutable: desktopExe || "",
        browserWindowDetected,
        supportsPush: available,
        foregroundPush: windowDetected,
        queueSupported: false,
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        transport,
        foregroundHint: cliReady
          ? "Background resume via gemini --resume"
          : browserWindowDetected
          ? "Gemini browser tab open (CUA UI push via agent_dispatch/desktop_act; @google/gemini-cli not installed)"
          : desktopRunning
          ? "Gemini desktop window ready (CUA UI; send via agent_dispatch/agent_notify or desktop_inspect + desktop_act)"
          : desktopInstalled
          ? "Open Google Gemini desktop window for CUA UI delivery (no native CLI/CDP prompt flag)"
          : "Open Google Gemini desktop/browser for CUA UI delivery or install @google/gemini-cli",
        executable: bin || desktopExe || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail:
          transport === "cua_ui"
            ? browserWindowDetected
              ? "Gemini browser tab open (CUA UI; Gemini CLI not installed)"
              : "Gemini desktop window ready (CUA UI)"
            : bin
            ? `Gemini CLI detected (${path.basename(bin)})`
            : desktopInstalled
            ? "Google Gemini desktop installed; open window to enable CUA UI delivery"
            : "Gemini CLI not installed (open Gemini desktop/browser to use CUA UI)",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: bin ? binRes.onPath : true,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        geminiAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, model, mode = "", foreground = false, title = "", botContext = null, config: dispatchConfig = null, taskId, store }) {
      const effectiveConfig = dispatchConfig || config || null;
      const bin = findBin();
      const cliReady = isCliReady(bin);
      const desktopExe = findBundled();
      const normalizedCwd = resolveCwdPath(cwd);
      if (foreground || !cliReady) {
        await winState.refresh();
        const launchFn = buildLaunchFn(desktopExe);
        if (winState.get().detected || launchFn) {
          const cuaRes = await pushViaCua({
            engine: "gemini",
            message: prompt,
            title,
            cwd: normalizedCwd,
            newSession: true,
            cuaClient,
            launchApp: launchFn,
            openWindowWaitMs,
            sleepFn,
          });
          return formatCuaDispatchResult(cuaRes);
        }
      }
      if (!bin) {
        throw new Error(
          "Gemini desktop window is not open and Gemini CLI is not installed; open Google Gemini desktop for CUA UI delivery (or use desktop_inspect/desktop_act), or install @google/gemini-cli."
        );
      }
      await guardMacAppQuarantine({ engine: "gemini", bin, checkQuarantine, allowCuaFallback: false });
      const { model: effectiveModel } = resolveEngineDispatchDefaults("gemini", {
        model,
        homeDir: effectiveHome,
        env: effectiveEnv,
        allowNativeFallback: true,
      });
      const args = ["-p", prompt, "--output-format", "json"];
      if (effectiveModel) args.push("-m", effectiveModel);
      const cleanApproval = ["default", "auto_edit", "yolo"].includes(String(mode || "").trim())
        ? String(mode).trim()
        : "";
      if (cleanApproval === "yolo") args.push("--yolo");
      else if (cleanApproval) args.push("--approval-mode", cleanApproval);
      let cliEnv = envOverride ? effectiveEnv : undefined;
      if (botContext) {
        const targetCwd = normalizedCwd || cwd;
        const folderCtx = prepareFolderContextForEngine({
          engine: "gemini",
          cwd: targetCwd,
          instructionsText: botContext.preamble || "",
        });
        const hostEndpoint = resolveLocalMcpHostEndpoint(effectiveConfig);
        const botId = String(botContext.botId || "").trim();
        cliEnv = {
          ...(effectiveEnv || {}),
          ...folderCtx.env,
          ...(botId ? { LOCALMCP_BOT_ID: botId } : {}),
          ...(botContext.botName ? { LOCALMCP_BOT_NAME: String(botContext.botName) } : {}),
          ...(botContext.botHome ? { LOCALMCP_BOT_HOME: String(botContext.botHome) } : {}),
          ...(hostEndpoint?.url ? { LOCALMCP_HOST_MCP_URL: hostEndpoint.url } : {}),
        };
      }
      const child = runSpawnCli({
        bin,
        args,
        cwd: normalizedCwd || cwd,
        ...(cliEnv ? { env: cliEnv } : {}),
        taskId,
        store,
        parseLine: parseGeminiLine,
        wholeDocument: true,
      });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Gemini CLI task started",
        remoteStopSupported: true,
        transport: "gemini_cli",
        foregroundVisible: false,
      };
    },
    async steer({ targetId = "", message, title = "", cwd } = {}) {
      const bin = findBin();
      const cliReady = isCliReady(bin);
      if (!cliReady || !targetId) {
        await winState.refresh();
        if (winState.get().detected) {
          return await pushViaCua({ engine: "gemini", message, title, cwd, mode: "steer", cuaClient, sleepFn });
        }
      }
      return { supported: false, reason: "gemini_cli_oneshot_no_steer" };
    },
    async pushMessage({ targetId, message, cwd, model, mode = "", deliveryMode = "auto", foreground = false, title = "", taskId, store }) {
      const bin = findBin();
      const cliReady = isCliReady(bin);
      const desktopExe = findBundled();
      if (foreground || !cliReady || !targetId) {
        await winState.refresh();
        const launchFn = buildLaunchFn(desktopExe);
        if ((winState.get().detected || launchFn) && (foreground || !cliReady || !targetId)) {
          return await pushViaCua({
            engine: "gemini",
            message,
            title,
            cwd,
            mode: deliveryMode === "interrupt" ? "interrupt" : deliveryMode === "steer" ? "steer" : "send",
            cuaClient,
            launchApp: launchFn,
            openWindowWaitMs,
            sleepFn,
          });
        }
      }
      if (!bin) {
        throw new Error(
          "Gemini desktop window is not open and Gemini CLI is not installed; open Google Gemini desktop for CUA UI delivery (or use desktop_inspect/desktop_act), or install @google/gemini-cli."
        );
      }
      const guard = await guardMacAppQuarantine({
        engine: "gemini",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const args = ["--resume", targetId, "-p", message, "--output-format", "json"];
      if (model) args.push("-m", model);
      const cleanApproval = ["default", "auto_edit", "yolo"].includes(String(mode || "").trim())
        ? String(mode).trim()
        : "";
      if (cleanApproval === "yolo") args.push("--yolo");
      else if (cleanApproval) args.push("--approval-mode", cleanApproval);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseGeminiLine, wholeDocument: true });
      return {
        delivered: true,
        transport: "gemini_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    inspect: createCliProcessInspector("Gemini CLI process"),
    async cancel(task, reason = "") {
      if (task?.transport === "cua_ui") {
        return await stopViaCua({ engine: "gemini", cwd: task?.cwd || "", cuaClient });
      }
      return await createCliProcessCanceller({ remoteStopFromPid: false })(task, reason);
    },
  };
}
