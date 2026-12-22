import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { CONTROL_SECURITY_SCHEMES, okResult, toolMeta } from "../core/protocol.js";
import { resolveLinuxDisplayEnv } from "./linux-desktop.js";

const execFileAsync = promisify(execFile);

export const COMPUTER_ACTIONS = Object.freeze([
  "windows",
  "list_apps",
  "window_state",
  "ui_tree",
  "cua_tools",
  "cua_act",
  "screenshot",
  "cursor",
  "open",
  "click",
  "right_click",
  "double_click",
  "middle_click",
  "move",
  "type",
  "key",
  "wait",
  "batch",
]);

export const READONLY_COMPUTER_ACTIONS = new Set([
  "windows",
  "list_apps",
  "window_state",
  "ui_tree",
  "cua_tools",
  "screenshot",
  "cursor",
]);

const STEP_ACTIONS = COMPUTER_ACTIONS.filter((action) => action !== "batch");

const INSPECT_ACTION_MAP = Object.freeze({
  windows: "list_windows",
  list_apps: "list_apps",
  window_state: "window_state",
  ui_tree: "window_state",
  cua_tools: "list_tools",
});

const DARWIN_ACT_MAP = Object.freeze({
  move: "move_cursor",
  click: "click",
  right_click: "right_click",
  double_click: "double_click",
  middle_click: "click",
  type: "type_text",
  key: "hotkey",
});

const CORE_TARGET_FIELDS = Object.freeze([
  "pid",
  "window_id",
  "app",
  "target",
  "dest",
  "line",
  "session_id",
  "background",
  "x",
  "y",
  "text",
  "keys",
  "key",
  "holdMs",
  "restoreClipboard",
  "tool",
  "wait_ms",
]);

const CUA_PASS_FIELDS = Object.freeze([
  "pid",
  "window_id",
  "app",
  "x",
  "y",
  "text",
  "key",
  "keys",
  "scope",
  "button",
  "element_token",
  "ui_tree_revision",
  "value",
  "query",
  "max_depth",
  "max_results",
  "since",
  "session",
  "address",
  "url",
  "selector",
  "direction",
  "amount",
  "on_screen_only",
  "include_accessibility_tree",
  "full_output",
  "display_only",
  "delivery_mode",
  "focusFirst",
  "restoreFocus",
]);

const CORE_SCHEMA_PROPERTIES = Object.freeze({
  pid: { type: "integer", minimum: 1 },
  window_id: { type: "integer", minimum: 1 },
  app: { type: "string", minLength: 1 },
  target: { type: "string", minLength: 1 },
  dest: { type: "string", enum: ["system", "workbench"] },
  line: { type: "integer" },
  session_id: { type: "string" },
  background: { type: "boolean" },
  x: { type: "integer" },
  y: { type: "integer" },
  text: { type: "string" },
  keys: { type: "array", items: { type: "string" } },
  key: { type: "string" },
  holdMs: { type: "integer" },
  restoreClipboard: { type: "boolean" },
  tool: { type: "string" },
  wait_ms: { type: "integer" },
});

function pick(source, keys) {
  const out = {};
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mergeArgs(args) {
  if (args.arguments !== undefined && !isPlainObject(args.arguments)) {
    throw new Error("arguments must be a plain object.");
  }
  const extra = args.arguments ? { ...args.arguments } : {};
  return { ...extra, ...pick(args, CORE_TARGET_FIELDS) };
}

function validateMergedArgs(merged) {
  if (merged.x !== undefined && (!Number.isInteger(merged.x) || merged.x < -32768 || merged.x > 32767)) {
    throw new Error("Invalid screen coordinates.");
  }
  if (merged.y !== undefined && (!Number.isInteger(merged.y) || merged.y < -32768 || merged.y > 32767)) {
    throw new Error("Invalid screen coordinates.");
  }
  if (merged.text !== undefined) {
    if (typeof merged.text !== "string") throw new Error("text must be a string.");
    if (Buffer.byteLength(merged.text, "utf8") > 16000) throw new Error("Text exceeds 16KB.");
  }
  if (merged.keys !== undefined) {
    if (
      !Array.isArray(merged.keys) ||
      merged.keys.length < 1 ||
      merged.keys.length > 8 ||
      merged.keys.some((k) => typeof k !== "string" || !k)
    ) {
      throw new Error("Invalid keys.");
    }
  }
  if (merged.key !== undefined && (typeof merged.key !== "string" || !merged.key)) {
    throw new Error("Invalid key.");
  }
  if (merged.wait_ms !== undefined && (!Number.isInteger(merged.wait_ms) || merged.wait_ms < 0 || merged.wait_ms > 5000)) {
    throw new Error("Invalid wait duration.");
  }
  if (merged.holdMs !== undefined && (!Number.isInteger(merged.holdMs) || merged.holdMs < 10 || merged.holdMs > 2000)) {
    throw new Error("Invalid key duration.");
  }
  if (merged.max_depth !== undefined && (!Number.isInteger(merged.max_depth) || merged.max_depth < 1 || merged.max_depth > 64)) {
    throw new Error("Invalid maximum depth.");
  }
  if (merged.max_results !== undefined && (!Number.isInteger(merged.max_results) || merged.max_results < 1 || merged.max_results > 1000)) {
    throw new Error("Invalid maximum result count.");
  }
  if (merged.dest !== undefined && merged.dest !== "system" && merged.dest !== "workbench") {
    throw new Error("Invalid dest.");
  }
  if (merged.line !== undefined && (!Number.isInteger(merged.line) || merged.line < 1)) {
    throw new Error("Invalid line.");
  }
  if (merged.session_id !== undefined && (typeof merged.session_id !== "string" || !merged.session_id.trim())) {
    throw new Error("Invalid session_id.");
  }
}

function buildTargetArgs(merged) {
  const known = pick(merged, CUA_PASS_FIELDS);
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) continue;
    if (key in known) continue;
    if (
      key === "target" ||
      key === "dest" ||
      key === "line" ||
      key === "session_id" ||
      key === "background" ||
      key === "holdMs" ||
      key === "restoreClipboard" ||
      key === "tool" ||
      key === "wait_ms"
    ) {
      continue;
    }
    known[key] = value;
  }
  return known;
}

export function createComputerTool({
  config,
  auth,
  inspect,
  act,
  screenshot,
  openTarget,
  windowsGui,
  execFn = execFileAsync,
  getLinuxEnv = resolveLinuxDisplayEnv,
  sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const invoke = (operation, args, context) => operation.handler(args, context);
  const pin = (args) => (args.control_pin === undefined ? {} : { control_pin: args.control_pin });

  async function linuxInput(action, merged) {
    const env = await getLinuxEnv();
    let argv;
    if (action === "cursor") {
      argv = ["getmouselocation", "--shell"];
    } else if (action === "move") {
      argv = ["mousemove", "--", String(merged.x), String(merged.y)];
    } else if (["click", "right_click", "double_click", "middle_click"].includes(action)) {
      const button = action === "right_click" ? "3" : action === "middle_click" ? "2" : "1";
      await execFn("xdotool", ["mousemove", "--", String(merged.x), String(merged.y)], {
        env,
        timeout: 15000,
        windowsHide: true,
      });
      argv = ["click", ...(action === "double_click" ? ["--repeat", "2", "--delay", "80"] : []), button];
    } else if (action === "type") {
      argv = ["type", "--clearmodifiers", "--delay", "12", "--", merged.text];
    } else {
      argv = ["key", "--clearmodifiers", "--", (merged.keys || [merged.key]).join("+")];
    }
    const result = await execFn("xdotool", argv, { env, timeout: 15000, windowsHide: true });
    if (action === "cursor") {
      const fields = Object.fromEntries(
        String(result.stdout || "").trim().split(/\r?\n/).map((line) => line.split("=", 2))
      );
      const x = Number(fields.X);
      const y = Number(fields.Y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error("Could not read cursor position.");
      }
      return okResult(JSON.stringify({ x, y }), { x, y });
    }
    return okResult(JSON.stringify({ ok: true, action }), { ok: true, action });
  }

  async function runOne(args, context) {
    auth.requireControlAuth(args.control_pin, context.authContext);
    const action = String(args.action || "");
    if (!STEP_ACTIONS.includes(action)) {
      throw new Error(`Unsupported computer action: ${action}`);
    }
    const merged = mergeArgs(args);
    validateMergedArgs(merged);

    if (action === "cua_tools" && merged.tool) {
      return invoke(inspect, { action: "describe", arguments: { tool: merged.tool }, ...pin(args) }, context);
    }
    const inspectAction = INSPECT_ACTION_MAP[action];
    if (inspectAction) {
      return invoke(inspect, { action: inspectAction, arguments: buildTargetArgs(merged), ...pin(args) }, context);
    }
    if (action === "cua_act") {
      if (typeof merged.tool !== "string" || !merged.tool.trim()) {
        throw new Error("tool is required for cua_act.");
      }
      return invoke(act, { tool: merged.tool, arguments: buildTargetArgs(merged), ...pin(args) }, context);
    }
    if (action === "screenshot") {
      return invoke(screenshot, { ...pick(merged, ["window_id", "app"]), ...pin(args) }, context);
    }
    if (action === "open") {
      if (typeof merged.target !== "string" || !merged.target.trim()) {
        throw new Error("target is required for open.");
      }
      return invoke(openTarget, { ...pick(merged, ["target", "dest", "line", "session_id", "title", "background"]), ...pin(args) }, context);
    }

    auth.requireCapability("ALLOW_GUI", config.state.allowGui, args.control_pin, context.authContext);

    if (action === "wait") {
      const waitMs = Number(merged.wait_ms ?? 0);
      await sleepFn(waitMs);
      return okResult("Wait completed.", { ok: true, wait_ms: waitMs });
    }
    if (["move", "click", "right_click", "double_click", "middle_click"].includes(action)) {
      if (merged.x === undefined || merged.y === undefined) {
        throw new Error("x and y are required.");
      }
    }
    if (action === "type" && typeof merged.text !== "string") {
      throw new Error("text is required.");
    }
    if (action === "key" && !merged.key && !merged.keys?.length) {
      throw new Error("key or keys is required.");
    }

    const platform = config.state.platform;
    if (platform === "win32") {
      if (action === "cursor") return invoke(windowsGui.cursor, pin(args), context);
      if (action === "move") return invoke(windowsGui.move, { ...pick(merged, ["x", "y"]), ...pin(args) }, context);
      if (["click", "right_click", "double_click", "middle_click"].includes(action)) {
        return invoke(
          windowsGui.click,
          {
            ...pick(merged, ["x", "y"]),
            button: action === "right_click" ? "right" : action === "middle_click" ? "middle" : "left",
            clicks: action === "double_click" ? 2 : 1,
            ...pin(args),
          },
          context
        );
      }
      if (action === "type") return invoke(windowsGui.type, { ...pick(merged, ["text", "restoreClipboard"]), ...pin(args) }, context);
      if (action === "key") return invoke(windowsGui.key, { keys: merged.keys || [merged.key], ...pick(merged, ["holdMs"]), ...pin(args) }, context);
    } else if (platform === "linux") {
      return linuxInput(action, merged);
    } else if (platform === "darwin") {
      if (action === "cursor") {
        const script = 'ObjC.import("CoreGraphics"); const e=$.CGEventCreate(null); const p=$.CGEventGetLocation(e); JSON.stringify({x:p.x,y:p.y})';
        const out = await execFn("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
          timeout: 5000,
          windowsHide: true,
        });
        const point = JSON.parse(String(out.stdout || "").trim());
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          throw new Error("Could not read cursor position.");
        }
        return okResult(JSON.stringify(point), point);
      }
      const tool = DARWIN_ACT_MAP[action];
      if (tool) {
        const targetArgs = buildTargetArgs(merged);
        if (action === "key") {
          delete targetArgs.key;
          targetArgs.keys = merged.keys || [merged.key];
        }
        return invoke(
          act,
          {
            tool,
            arguments: {
              ...targetArgs,
              ...(!merged.pid && !merged.window_id ? { scope: "desktop" } : {}),
              ...(action === "middle_click" ? { button: "middle" } : {}),
              delivery_mode: "foreground",
            },
            ...pin(args),
          },
          context
        );
      }
    }

    throw new Error(`Action ${action} is not supported on this platform.`);
  }

  return {
    name: "computer",
    title: "Control computer",
    description: "Inspect or control desktop apps, capture screens, open targets, or run batches.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: [...COMPUTER_ACTIONS] },
        ...CORE_SCHEMA_PROPERTIES,
        arguments: { type: "object" },
        control_pin: { type: "string" },
        steps: { type: "array", minItems: 1, maxItems: 20, items: { type: "object" } },
      },
      required: ["action"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
    _meta: toolMeta("Controlling computer", "Computer action finished", CONTROL_SECURITY_SCHEMES),
    async handler(args, context) {
      auth.requireControlAuth(args.control_pin, context.authContext);
      if (args.action !== "batch") return runOne(args, context);
      if (!Array.isArray(args.steps) || args.steps.length === 0) {
        throw new Error("steps is required for batch.");
      }
      if (args.steps.length > 20) {
        throw new Error("batch supports at most 20 steps.");
      }
      for (const [index, step] of args.steps.entries()) {
        if (!isPlainObject(step)) {
          throw new Error(`Invalid batch step at index ${index}; expected an object.`);
        }
        if ("steps" in step || "control_pin" in step) {
          throw new Error(`Invalid batch step at index ${index}; nested steps or control_pin are not allowed.`);
        }
        if (!STEP_ACTIONS.includes(step.action)) {
          throw new Error(`Invalid batch step action at index ${index}: ${String(step.action || "")}`);
        }
        if (step.action === "screenshot" && index !== args.steps.length - 1) {
          throw new Error("Invalid batch steps; screenshot is only allowed as the final step.");
        }
      }
      const results = [];
      const images = [];
      for (const [index, step] of args.steps.entries()) {
        let result;
        try {
          result = await runOne({ ...step, ...pin(args) }, context);
        } catch (error) {
          const payload = {
            ok: false,
            failed_step: index,
            executed: results.length,
            error: error instanceof Error ? error.message : String(error),
            results,
          };
          return {
            isError: true,
            content: [...images, { type: "text", text: JSON.stringify(payload) }],
            structuredContent: payload,
          };
        }
        images.push(...(result.content || []).filter((item) => item.type === "image"));
        results.push({ action: step.action, ok: !result.isError, result: result.structuredContent || null });
        if (result.isError) {
          const payload = { ok: false, failed_step: index, executed: results.length, results };
          return {
            isError: true,
            content: [
              ...images,
              ...(result.content || []).filter((item) => item.type === "text"),
              { type: "text", text: JSON.stringify(payload) },
            ],
            structuredContent: payload,
          };
        }
      }
      const payload = { ok: true, results };
      return { content: [...images, { type: "text", text: JSON.stringify(payload) }], structuredContent: payload };
    },
  };
}
