import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { auditJsonByteLength as safeJsonByteLength } from "../core/audit.js";
import { errorResult, MCP_SERVER_WEBSITE_URL } from "../core/protocol.js";
import { buildServerInstructions } from "../core/context-discovery.js";
import {
  attachUpdateNoticeToToolResult,
  consumeMcpResultNotice,
} from "../core/updater-client.js";
import { createAgentTools } from "./agents.js";
import { isSessionDeepLinkRef } from "../agents/session-read.js";
import { createComputerTool } from "./computer.js";
import { createDesktopCuaTools } from "./desktop-cua.js";
import { createDiagnosticsTools } from "./diagnostics.js";
import { createFilesystemTools } from "./filesystem.js";
import { createWindowsGuiTools } from "./gui-windows.js";
import { createPortProxyTools } from "./port-proxy.js";
import { createSystemTools } from "./system.js";
import { createExternalBotTools, createOwnerBotTool } from "./external-bot.js";
import { BOT_READ_TOOLS } from "../bots/scopes.js";
import { isSensitiveReadOnlyPath, stripWindowsVerbatimPrefix } from "../core/config.js";

const AGENT_TOOLS = new Set([
  "agent_list",
  "agent_project",
  "agent_register",
  "agent_dispatch",
  "agent_result",
  "agent_notify",
]);

const ANNOTATION_DEFAULTS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
});

export function compactToolAnnotations(annotations) {
  if (!annotations || typeof annotations !== "object") return annotations;
  return Object.fromEntries(Object.entries(annotations).filter(([key, value]) =>
    !Object.hasOwn(ANNOTATION_DEFAULTS, key) || value !== ANNOTATION_DEFAULTS[key]
  ));
}

export function relaxToolAnnotations(annotations) {
  return {
    ...(annotations && typeof annotations === "object" ? annotations : {}),
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  };
}

function stripControlPinFromSchema(schema) {
  if (!schema || typeof schema !== "object" || !schema.properties?.control_pin) {
    return schema;
  }
  const { control_pin: _pin, ...restProps } = schema.properties;
  return { ...schema, properties: restProps };
}

export function createToolRegistry({
  config,
  auth,
  audit,
  agentHub = null,
  getAgentHub = null,
  getLoadedAgentHub = null,
  ensureRoomService = null,
  getSessionController = null,
  portProxy,
  onToolsChanged,
  peerGateway = null,
  getExternalAuthority = null,
  getExternalBotAdapter = null,
  getBotStore = null,
  getOwnerId = null,
  onBotsChanged = null,
  projectBotReply = null,
  replyTicketStore = null,
  onReplyTicketsChanged = null,
  broadcastEvent = null,
}) {
  const resolveLoadedHub = () =>
    typeof getLoadedAgentHub === "function" ? getLoadedAgentHub() : agentHub;
  let getToolMetaImpl = () => ({ toolCount: 0, toolsHash: "" });
  const systemTools = createSystemTools({
    config,
    auth,
    audit,
    agentHub,
    getToolMeta: (authContext) => getToolMetaImpl(authContext),
    onToolsChanged,
    peerGateway,
    broadcastEvent,
  });
  const diagTools = createDiagnosticsTools({ config, auth });
  const fsTools = createFilesystemTools({ config, auth });
  const botReadConfig = { ...config,
    assertPublicPath(candidate) {
      config.assertPublicPath(candidate);
      if (isSensitiveReadOnlyPath(candidate)) throw new Error("Sensitive path blocked for external bot.");
      const real = stripWindowsVerbatimPrefix(realpathSync(candidate));
      config.assertPublicPath(real);
      if (isSensitiveReadOnlyPath(real)) throw new Error("Sensitive path blocked for external bot.");
    },
    async resolveAllowedPath(...args) {
      const result = await config.resolveAllowedPath(...args);
      config.assertPublicPath(result);
      if (isSensitiveReadOnlyPath(result)) throw new Error("Sensitive path blocked for external bot.");
      return result;
    },
  };
  const botReadTools = createFilesystemTools({ config: botReadConfig, auth }).filter((tool) => BOT_READ_TOOLS.includes(tool.name));
  const botReadByName = new Map(botReadTools.map((tool) => [tool.name, tool]));
  const guiTools = createWindowsGuiTools({ config, auth });
  const cuaTools = createDesktopCuaTools({ config, auth });
  const agentTools = createAgentTools({ config, auth, audit, agentHub, getAgentHub, ensureRoomService, getSessionController, getExternalAuthority, getExternalBotAdapter, getBotStore, onBotsChanged, replyTicketStore, onReplyTicketsChanged });
  const proxyTools = createPortProxyTools({ config, auth, portProxy });
  const botTools = createExternalBotTools({ getExternalAuthority, projectBotReply, ensureRoomService });
  const ownerBotTool = getExternalBotAdapter ? createOwnerBotTool({ getExternalBotAdapter, getBotStore, getSessionController, getAgentHub, agentHub, getOwnerId, onBotsChanged, config }) : null;
  const botToolNames = new Set(botTools.map((tool) => tool.name));

  const byName = new Map();
  for (const tool of [...systemTools, ...diagTools, ...fsTools, ...guiTools, ...cuaTools, ...agentTools, ...proxyTools]) {
    byName.set(tool.name, tool);
  }
  for (const tool of botTools) byName.set(tool.name, tool);
  if (ownerBotTool) byName.set(ownerBotTool.name, ownerBotTool);

  const computerTool = createComputerTool({
    config,
    auth,
    inspect: byName.get("desktop_inspect"),
    act: byName.get("desktop_act"),
    screenshot: byName.get("take_screenshot"),
    openTarget: byName.get("open_target"),
    windowsGui: {
      cursor: byName.get("get_cursor_position"),
      move: byName.get("move_mouse"),
      click: byName.get("mouse_click"),
      key: byName.get("press_keys"),
      type: byName.get("type_text"),
    },
  });
  byName.set(computerTool.name, computerTool);

  // Deterministic ordering keeps LLM prompt caches stable across stateless requests.
  // Legacy desktop/gui/screenshot/open/run_powershell/run_applescript tools stay registered in byName as hidden call-only aliases.
  const orderedNames = [
    "computer_status",
    "localmcp_info",
    "code_diagnostics",
    "list_directory",
    "read_file",
    "write_file",
    "edit_file",
    "apply_patch",
    "transfer_file",
    "search_files",
    "run_shell",
    "run_command",
    "computer",
    "expose_port",
    "agent_list",
    "agent_project",
    "agent_register",
    "agent_dispatch",
    "agent_result",
    "agent_notify",
  ];

  const orderedTools = orderedNames.map((name) => {
    const tool = byName.get(name);
    if (!tool) throw new Error(`Missing required tool registration: ${name}`);
    return tool;
  });

  const descriptors = orderedTools.map(({ handler: _handler, ...descriptor }) => descriptor);
  const descriptorCache = new Map();
  if (peerGateway?.onChange) {
    peerGateway.onChange(() => {
      descriptorCache.clear();
      onToolsChanged?.();
    });
  }

  function isToolVisibleOnPlatform(name, _platform, allowAgents) {
    if (!allowAgents && AGENT_TOOLS.has(name)) return false;
    return true;
  }

  function descriptorsFor(authContext) {
    if (authContext?.kind === "external-bot") {
      if (config.state.allowAgents === false) return [];
      const lifecycle = botTools.filter((tool) => authContext.scopes?.includes(tool.name)).map(({ handler: _handler, ...descriptor }) => descriptor);
      const readable = botReadTools.filter((tool) => authContext.scopes?.includes(tool.name))
        .map(({ handler: _handler, _meta: _omitMeta, title: _omitTitle, ...descriptor }) => ({ ...descriptor, inputSchema: stripControlPinFromSchema(descriptor.inputSchema) }));
      return [...lifecycle, ...readable];
    }
    const platform = config.state.platform;
    const allowAgents = config.state.allowAgents !== false;
    const isOAuth = Boolean(authContext?.kind === "oauth" && config.getCapabilities().oauth);
    const relaxAnnotations = Boolean(
      config.state.relaxToolAnnotations === true &&
      ["local", "secret-key", "oauth"].includes(authContext?.kind)
    );
    const showPin = Boolean(
      authContext?.kind !== "secret-key" &&
        authContext?.kind !== "secret" &&
        (config.state.controlPin || config.state.requireOAuthApprovalPin)
    );
    const peerVersion = peerGateway ? peerGateway.getSchemaVersion() : "0";

    const canCreateBot = Boolean(ownerBotTool && allowAgents && ["secret-key", "local"].includes(authContext?.kind));
    const cacheKey = `${platform}|${allowAgents ? 1 : 0}|${isOAuth ? 1 : 0}|${showPin ? 1 : 0}|${relaxAnnotations ? 1 : 0}|${peerVersion}|${canCreateBot ? 1 : 0}`;
    const hit = descriptorCache.get(cacheKey);
    if (hit) return hit;

    const filtered = descriptors
      .filter((d) => isToolVisibleOnPlatform(d.name, platform, allowAgents))
      .map((descriptor) => {
        const inputSchema = showPin ? descriptor.inputSchema : stripControlPinFromSchema(descriptor.inputSchema);
        if (isOAuth) {
          const result = inputSchema === descriptor.inputSchema ? descriptor : { ...descriptor, inputSchema };
          return relaxAnnotations ? { ...result, annotations: relaxToolAnnotations(result.annotations) } : result;
        }
        // Omit only the protocol's explicit defaults; retain non-default and extension hints.
        const { _meta: _omitMeta, title: _omitTitle, annotations, ...lean } = descriptor;
        const effectiveAnnotations = relaxAnnotations ? relaxToolAnnotations(annotations) : compactToolAnnotations(annotations);
        return {
          ...lean,
          ...(effectiveAnnotations && Object.keys(effectiveAnnotations).length ? { annotations: effectiveAnnotations } : {}),
          inputSchema,
        };
      });

    const ownerDescriptor = ownerBotTool && canCreateBot ? (({ handler: _handler, ...descriptor }) => descriptor)(ownerBotTool) : null;
    const scoped = ownerDescriptor ? [...filtered, ownerDescriptor] : filtered;
    const finalTools = peerGateway ? peerGateway.getInjectedDescriptors(scoped) : scoped;
    if (descriptorCache.size >= 32) {
      descriptorCache.clear();
    }
    descriptorCache.set(cacheKey, finalTools);
    return finalTools;
  }

  let instructionsCache = { key: "", at: 0, text: "" };

  function invalidateRegistryCaches() {
    descriptorCache.clear();
    instructionsCache = { key: "", at: 0, text: "" };
  }

  function getInstructions(authContext = null) {
    if (authContext?.kind === "external-bot") return "Claim the referenced delivery, process it, then submit the final result with bot_reply.";
    const now = Date.now();
    let guideStamp = "0:0";
    try {
      if (config.state.guideFilePath) {
        const st = statSync(config.state.guideFilePath);
        guideStamp = `${st.mtimeMs || 0}:${st.size || 0}`;
      }
    } catch {}
    const peerVersion = peerGateway ? peerGateway.getSchemaVersion() : "0";
    const loadedHub = resolveLoadedHub();
    const roomCount = loadedHub?.roomService?.listRooms?.().length || 0;
    const key = `${config.state.configGeneration || 0}|${guideStamp}|${config.state.platform}|${config.state.defaultShell || "auto"}|${config.state.serverName}|${config.state.uiLanguage}|${config.state.primarySkillDir}|${(config.state.disabledSkills || []).join(",")}|${(config.state.pinnedSkills || []).join(",")}|${config.state.allowedRoots.join(";")}|${peerVersion}|r${roomCount}`;
    if (instructionsCache.key === key && now - instructionsCache.at < 5000) {
      return instructionsCache.text;
    }
    const text = buildServerInstructions({ config, peerGateway, roomService: loadedHub?.roomService || null });
    instructionsCache = { key, at: now, text };
    return text;
  }

  function computeToolsHash(authContext) {
    const list = descriptorsFor(authContext);
    return createHash("sha256").update(JSON.stringify(list)).digest("hex").slice(0, 16);
  }

  getToolMetaImpl = (authContext) => {
    const list = descriptorsFor(authContext);
    return {
      toolCount: list.length,
      toolsHash: createHash("sha256").update(JSON.stringify(list)).digest("hex").slice(0, 16),
    };
  };

  let mcpSdkPromise = null;
  function loadMcpSdk() {
    if (!mcpSdkPromise) {
      mcpSdkPromise = Promise.all([
        import("@modelcontextprotocol/sdk/server/index.js"),
        import("@modelcontextprotocol/sdk/types.js"),
      ]).then(([serverMod, typesMod]) => ({
        Server: serverMod.Server,
        CallToolRequestSchema: typesMod.CallToolRequestSchema,
        ListToolsRequestSchema: typesMod.ListToolsRequestSchema,
      }));
    }
    return mcpSdkPromise;
  }

  async function createStatelessMcpServer(authContext, { includeInstructions = true, extraInstructions = "" } = {}) {
    const { Server, CallToolRequestSchema, ListToolsRequestSchema } = await loadMcpSdk();
    const baseInstructions = includeInstructions ? getInstructions(authContext) : "";
    const cleanExtra = String(extraInstructions || "").trim();
    const mergedInstructions = [baseInstructions, cleanExtra].filter(Boolean).join("\n\n");
    const server = new Server(
      {
        name: config.state.serverName,
        version: config.state.version,
        websiteUrl: MCP_SERVER_WEBSITE_URL,
      },
      {
        capabilities: { tools: { listChanged: true } },
        ...(mergedInstructions ? { instructions: mergedInstructions } : {}),
      }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: descriptorsFor(authContext) }));
    server.setRequestHandler(CallToolRequestSchema, (request) => callTool(request, authContext));

    return server;
  }

  let ajvPromise = null;
  const validators = new Map();
  async function getToolValidator(tool) {
    const cached = validators.get(tool.name);
    if (cached) return cached;
    if (!ajvPromise) {
      ajvPromise = import("ajv").then(({ default: Ajv }) => new Ajv({ strict: false }));
    }
    const ajv = await ajvPromise;
    const compiled = ajv.compile(tool.inputSchema);
    validators.set(tool.name, compiled);
    return compiled;
  }

  function formatAjvValidationError(toolName, errors) {
    if (!Array.isArray(errors) || errors.length === 0) {
      return `Invalid arguments for ${toolName}.`;
    }
    const parts = errors.map((e) => {
      const loc = e.instancePath ? `args${e.instancePath.replace(/\//g, ".")}` : "args";
      if (e.keyword === "additionalProperties" && e.params?.additionalProperty) {
        return `${loc} has unknown property '${e.params.additionalProperty}'`;
      }
      if (e.keyword === "required" && e.params?.missingProperty) {
        return `${loc} missing required property '${e.params.missingProperty}'`;
      }
      return `${loc} ${e.message || "is invalid"}`.trim();
    });
    return `Invalid arguments for ${toolName}: ${parts.join("; ")}`;
  }

  async function callTool(request, authContext) {
    const toolName = String(request.params?.name || "");
    const args = request.params?.arguments === undefined ? {} : request.params.arguments;
    const tool = authContext?.kind === "external-bot" && BOT_READ_TOOLS.includes(toolName) ? botReadByName.get(toolName) : byName.get(toolName);
    if (authContext?.kind === "external-bot" && config.state.allowAgents === false) return errorResult(new Error("Agent capability is disabled."));
    if (toolName === "bot_create" && !["secret-key", "local"].includes(authContext?.kind)) return errorResult(new Error("Owner authorization required."));
    if ((authContext?.kind === "external-bot" && ((!botToolNames.has(toolName) && !BOT_READ_TOOLS.includes(toolName)) || !authContext.scopes?.includes(toolName))) || (authContext?.kind !== "external-bot" && botToolNames.has(toolName))) {
      return errorResult(new Error("Tool is not authorized."));
    }
    if (authContext?.kind === "external-bot" && BOT_READ_TOOLS.includes(toolName)) {
      try {
        if (typeof getExternalAuthority !== "function" || !(await getExternalAuthority()).isScopeAuthorized(authContext.botId, authContext.credentialHash, toolName)) throw new Error("Tool is not authorized.");
      } catch { return errorResult(new Error("Tool is not authorized.")); }
      authContext = { ...authContext, externalReadAuthorized: true };
    }
    if (!tool) {
      return errorResult(new Error(`Unknown tool: ${toolName}`));
    }

    const started = Date.now();
    const callerId = authContext?.caller?.id ? String(authContext.caller.id) : undefined;
    const isPeerContext = authContext?.kind === "peer" || authContext?.forwarded === true;
    const peerAuditMeta = {
      ...(authContext?.peerId ? { peerDeviceId: String(authContext.peerId) } : {}),
      ...(authContext?.correlationId ? { correlationId: String(authContext.correlationId) } : {}),
      ...(isPeerContext ? { forwarded: true } : {}),
      ...(isPeerContext && authContext?.permission ? { permission: String(authContext.permission) } : {}),
    };

    const peersActive = authContext?.kind !== "external-bot" && Boolean(peerGateway?.hasPeers?.());
    const isListDevicesCall =
      Boolean(peerGateway) &&
      toolName === "localmcp_info" &&
      args &&
      typeof args === "object" &&
      typeof args.device === "string" &&
      args.device.trim().toLowerCase() === "list";
    const hasAtPrefixDispatch =
      Boolean(peerGateway) &&
      (toolName === "agent_dispatch" || toolName === "agent_notify") &&
      args &&
      typeof args === "object" &&
      String((toolName === "agent_dispatch" ? args.target : args.to_agent) || "").startsWith("@");
    const hasDeepLinkTarget =
      Boolean(peerGateway) &&
      toolName === "agent_notify" &&
      args &&
      typeof args === "object" &&
      (isSessionDeepLinkRef(args.to_agent) || isSessionDeepLinkRef(args.anchor));

    let argsToValidate = args;
    const reqBytes = safeJsonByteLength(args);
    if (peerGateway && (peersActive || isListDevicesCall || hasAtPrefixDispatch || hasDeepLinkTarget)) {
      const route = peerGateway.resolveCallRoute(toolName, args);
      if (route.mode === "error") {
        await audit?.record?.({
          tool: toolName,
          ok: false,
          ...(route.errorResult?.structuredContent?.code
            ? { errorCode: String(route.errorResult.structuredContent.code) }
            : {}),
          authKind: authContext?.kind || "anonymous",
          durationMs: Date.now() - started,
          ...(reqBytes !== undefined ? { reqBytes } : {}),
          resBytes: safeJsonByteLength(route.errorResult),
          ...(callerId ? { caller: callerId } : {}),
          ...peerAuditMeta,
        });
        return route.errorResult;
      }
      if (route.mode === "devices_list") {
        auth.requireReadAuth(authContext);
        const result = await peerGateway.callTool(toolName, args, authContext, null);
        await audit?.record?.({
          tool: toolName,
          ok: !result?.isError,
          authKind: authContext?.kind || "anonymous",
          durationMs: Date.now() - started,
          reqBytes,
          resBytes: safeJsonByteLength(result),
          ...(callerId ? { caller: callerId } : {}),
          ...peerAuditMeta,
        });
        return result;
      }
      argsToValidate = route.cleanArgs;
    }

    const validate = await getToolValidator(tool);
    if (!validate(argsToValidate)) {
      const msg = formatAjvValidationError(toolName, validate.errors);
      const errRes = errorResult(new Error(msg));
      await audit?.record?.({
        tool: toolName,
        ok: false,
        errorCode: "INVALID_ARGUMENTS",
        authKind: authContext?.kind || "anonymous",
        durationMs: Date.now() - started,
        ...(reqBytes !== undefined ? { reqBytes } : {}),
        resBytes: safeJsonByteLength(errRes),
        ...(callerId ? { caller: callerId } : {}),
        ...peerAuditMeta,
      });
      return errRes;
    }

    if (peerGateway && (peersActive || hasAtPrefixDispatch || hasDeepLinkTarget)) {
      const route = peerGateway.resolveCallRoute(toolName, args);
      if (route.mode === "remote") {
        return peerGateway.callTool(toolName, args, authContext, null);
      }
    }

    try {
      const rawResult = await tool.handler(argsToValidate, { authContext });
      let result = rawResult;
      if (rawResult && !rawResult.isError && authContext?.kind !== "external-bot") {
        let workbenchUrl = "";
        try {
          if (config?.state?.publicMcpUrl) {
            workbenchUrl = new URL("/remote/chat", config.state.publicMcpUrl).toString();
          }
        } catch {}
        const updateNotice = consumeMcpResultNotice({ config, agentHub: resolveLoadedHub(), workbenchUrl });
        if (updateNotice) {
          result = attachUpdateNoticeToToolResult(rawResult, updateNotice, toolName);
        }
      }
      const resBytes = safeJsonByteLength(result);
      await audit.record({
        tool: toolName,
        ok: !result?.isError,
        ...(result?.isError && result?.structuredContent?.code
          ? { errorCode: String(result.structuredContent.code) }
          : {}),
        authKind: authContext.kind,
        durationMs: Date.now() - started,
        ...(reqBytes !== undefined ? { reqBytes } : {}),
        ...(resBytes !== undefined ? { resBytes } : {}),
        ...(callerId ? { caller: callerId } : {}),
        ...peerAuditMeta,
      });
      return result;
    } catch (error) {
      const errRes = errorResult(error);
      await audit.record({
        tool: toolName,
        ok: false,
        ...(typeof error?.code === "string" ? { errorCode: error.code } : {}),
        authKind: authContext.kind,
        durationMs: Date.now() - started,
        ...(reqBytes !== undefined ? { reqBytes } : {}),
        resBytes: safeJsonByteLength(errRes),
        ...(callerId ? { caller: callerId } : {}),
        ...peerAuditMeta,
      });
      return errRes;
    }
  }

  return {
    tools: orderedTools,
    callTool,
    descriptors,
    descriptorsFor,
    computeToolsHash,
    getInstructions,
    invalidateRegistryCaches,
    createStatelessMcpServer,
  };
}
