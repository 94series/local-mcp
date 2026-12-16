package net.localmcp.mobile

import android.net.Uri
import org.json.JSONObject
import java.util.Locale

data class ParsedChatDeepLink(
    val kind: Kind,
    val rawUri: String,
    val origin: String = "",
    val deviceId: String = "",
    val engine: String = "",
    val sessionId: String = "",
    val token: String = "",
    val secretKey: String = "",
    val targetPath: String = "/remote/chat"
) {
    enum class Kind {
        REMOTE_CHAT,
        CONNECT_PAIR,
        UNKNOWN
    }

    fun hasSession(): Boolean = sessionId.isNotBlank()

    fun toRouteJson(resolvedDeviceId: String = deviceId, resolvedOrigin: String = origin): String {
        val dev = resolvedDeviceId.trim()
        val normOrigin = resolvedOrigin.trim().trimEnd('/')
        val normEngine = DeepLinkRouter.normalizeEngine(engine)
        val path = DeepLinkRouter.buildChatPath(dev, normEngine, sessionId)
        return JSONObject().apply {
            put("origin", normOrigin)
            put("deviceId", dev)
            put("engine", normEngine)
            put("sessionId", sessionId)
            put("path", path)
            put("url", if (normOrigin.isNotEmpty()) "$normOrigin$path" else path)
        }.toString()
    }
}

object DeepLinkRouter {
    private val DEVICE_ENGINE_SESSION_RE = Regex("^/remote/chat/([^/]+)/([^/]+)/session/([^/]+)$", RegexOption.IGNORE_CASE)
    private val ENGINE_SESSION_RE = Regex("^/remote/chat/([^/]+)/session/?([^/]+)$", RegexOption.IGNORE_CASE)
    private val DEVICE_ONLY_RE = Regex("^/remote/chat/([^/]+)$", RegexOption.IGNORE_CASE)
    private val ENGINE_ALIASES = mapOf(
        "ag" to "antigravity",
        "agy" to "antigravity",
        "antigravity-acp" to "antigravity",
        "antigravity_acp" to "antigravity",
        "claude-code" to "claude",
        "claude_code" to "claude",
        "claudecode" to "claude",
        "claude-cli" to "claude",
        "claude_cli" to "claude",
        "codex-cli" to "codex",
        "codex_cli" to "codex",
        "openai-codex" to "codex",
        "gemini-cli" to "gemini",
        "gemini_cli" to "gemini",
        "cursor-agent" to "cursor",
        "cursor-cloud" to "cursor",
        "grokbuild" to "cursor",
        "grok-build" to "cursor",
        "grok_build" to "cursor",
        "opencode-v2" to "opencode",
        "opencode-ai" to "opencode",
        "codebuddy" to "workbuddy",
        "codebuddy-code" to "workbuddy",
        "cbc" to "workbuddy",
        "factory" to "factory-droid",
        "factory-desktop" to "factory-droid",
        "moltbot" to "openclaw",
        "clawdbot" to "openclaw",
        "ali-accio" to "accio",
        "alibaba-accio" to "accio"
    )
    private val ENGINE_PREFIX_RE = Regex("^[a-z0-9][a-z0-9_-]{0,31}$", RegexOption.IGNORE_CASE)

    fun normalizeEngine(raw: String?): String {
        val key = raw?.trim()?.lowercase(Locale.US).orEmpty()
        if (key.isEmpty()) return ""
        return ENGINE_ALIASES[key] ?: key
    }

    private fun splitCompositeSession(rawSession: String?, rawEngine: String?): Pair<String, String> {
        val cleanEngine = normalizeEngine(rawEngine)
        val cleanSession = rawSession?.trim().orEmpty()
        if (cleanSession.isEmpty()) return Pair(cleanEngine, "")
        val colonIdx = cleanSession.indexOf(':')
        if (colonIdx > 0) {
            val rawPrefix = cleanSession.substring(0, colonIdx).trim().lowercase(Locale.US)
            val rest = cleanSession.substring(colonIdx + 1).trim()
            if (rest.isNotEmpty() && ENGINE_PREFIX_RE.matches(rawPrefix)) {
                val prefixEngine = normalizeEngine(rawPrefix)
                if (cleanEngine.isEmpty() || prefixEngine == cleanEngine) {
                    return Pair(cleanEngine.ifEmpty { prefixEngine }, rest)
                }
            }
        }
        return Pair(cleanEngine, stripEnginePrefix(cleanEngine, cleanSession))
    }

    fun buildChatPath(deviceId: String = "", engine: String = "", sessionId: String = ""): String {
        val cleanDev = deviceId.trim()
        val (cleanEng, cleanSid) = splitCompositeSession(sessionId, engine)
        val base = if (cleanDev.isNotEmpty()) "/remote/chat/${Uri.encode(cleanDev)}" else "/remote/chat"
        return when {
            cleanEng.isNotEmpty() && cleanSid.isNotEmpty() ->
                "$base/${Uri.encode(cleanEng)}/session/${Uri.encode(cleanSid)}"
            cleanSid.isNotEmpty() ->
                "$base?session=${Uri.encode(cleanSid)}"
            else ->
                base
        }
    }

    fun deriveFallbackDeviceId(origin: String): String {
        val host = try {
            Uri.parse(origin).host ?: origin
        } catch (_: Exception) {
            origin
        }
        val sanitized = host.replace(Regex("[^a-zA-Z0-9_-]"), "_").trim('_').take(32)
        return if (sanitized.isNotEmpty()) "dev_$sanitized" else "dev_remote"
    }

    fun parse(rawInput: String?): ParsedChatDeepLink {
        val clean = rawInput?.trim() ?: ""
        if (clean.isEmpty()) {
            return ParsedChatDeepLink(ParsedChatDeepLink.Kind.UNKNOWN, "")
        }
        val uri = try {
            Uri.parse(clean)
        } catch (_: Exception) {
            return ParsedChatDeepLink(ParsedChatDeepLink.Kind.UNKNOWN, clean)
        }
        val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
        return when (scheme) {
            "https", "http" -> parseHttpUri(uri, clean)
            "localmcp" -> parseLocalMcpUri(uri, clean)
            else -> ParsedChatDeepLink(ParsedChatDeepLink.Kind.UNKNOWN, clean)
        }
    }

    private fun parseHttpUri(uri: Uri, rawUri: String): ParsedChatDeepLink {
        val origin = EndpointPolicy.normalizeOrigin(rawUri)
            ?: return ParsedChatDeepLink(ParsedChatDeepLink.Kind.UNKNOWN, rawUri)
        val rawPath = (uri.encodedPath ?: "").trimEnd('/')
        val token = uri.getQueryParameter("token")?.trim().orEmpty()
        val secretKey = extractSecretKey(uri)

        if (rawPath.equals("/connect", ignoreCase = true) || rawPath.startsWith("/connect/", ignoreCase = true)) {
            return ParsedChatDeepLink(
                kind = ParsedChatDeepLink.Kind.CONNECT_PAIR,
                rawUri = rawUri,
                origin = origin,
                token = token,
                secretKey = secretKey
            )
        }

        val segs = parseRemoteChatPath(rawPath)
        if (!segs.matched) {
            return ParsedChatDeepLink(ParsedChatDeepLink.Kind.UNKNOWN, rawUri, origin = origin)
        }
        val resolvedDevice = segs.deviceId.ifBlank {
            firstNonBlank(uri.getQueryParameter("deviceId"), uri.getQueryParameter("device_id"))
        }
        val (resolvedEngine, resolvedSession) = if (segs.sessionId.isNotBlank()) {
            splitCompositeSession(segs.sessionId, segs.engine)
        } else {
            val qSession = firstNonBlank(
                uri.getQueryParameter("session"),
                uri.getQueryParameter("sessionId"),
                uri.getQueryParameter("session_id")
            )
            val qEngine = firstNonBlank(uri.getQueryParameter("engine"), segs.engine)
            splitCompositeSession(qSession, qEngine)
        }
        return ParsedChatDeepLink(
            kind = ParsedChatDeepLink.Kind.REMOTE_CHAT,
            rawUri = rawUri,
            origin = origin,
            deviceId = resolvedDevice,
            engine = resolvedEngine,
            sessionId = resolvedSession,
            token = token,
            secretKey = secretKey,
            targetPath = buildChatPath(resolvedDevice, resolvedEngine, resolvedSession)
        )
    }

    private fun parseLocalMcpUri(uri: Uri, rawUri: String): ParsedChatDeepLink {
        val hostAction = uri.host?.lowercase(Locale.US) ?: ""
        val wrappedUrl = uri.getQueryParameter("url")?.trim().orEmpty()
        val extraToken = uri.getQueryParameter("token")?.trim().orEmpty()
        val extraSecret = extractSecretKey(uri)

        if (hostAction == "open") {
            if (wrappedUrl.isNotEmpty()) {
                val nested = parse(wrappedUrl)
                if (nested.kind == ParsedChatDeepLink.Kind.REMOTE_CHAT) {
                    return nested.copy(
                        token = nested.token.ifBlank { extraToken },
                        secretKey = nested.secretKey.ifBlank { extraSecret }
                    )
                }
                if (nested.kind == ParsedChatDeepLink.Kind.CONNECT_PAIR) {
                    return nested.copy(
                        token = nested.token.ifBlank { extraToken },
                        secretKey = nested.secretKey.ifBlank { extraSecret }
                    )
                }
            }
            val directOrigin = EndpointPolicy.normalizeOrigin(uri.getQueryParameter("origin")) ?: ""
            val directDevice = firstNonBlank(uri.getQueryParameter("deviceId"), uri.getQueryParameter("device_id"))
            val (directEngine, directSession) = splitCompositeSession(
                firstNonBlank(
                    uri.getQueryParameter("sessionId"),
                    uri.getQueryParameter("session_id"),
                    uri.getQueryParameter("session")
                ),
                uri.getQueryParameter("engine")
            )
            if (directOrigin.isNotEmpty() || directDevice.isNotEmpty() || directSession.isNotEmpty()) {
                return ParsedChatDeepLink(
                    kind = ParsedChatDeepLink.Kind.REMOTE_CHAT,
                    rawUri = rawUri,
                    origin = directOrigin,
                    deviceId = directDevice,
                    engine = directEngine,
                    sessionId = directSession,
                    token = extraToken,
                    secretKey = extraSecret,
                    targetPath = buildChatPath(directDevice, directEngine, directSession)
                )
            }
            return ParsedChatDeepLink(ParsedChatDeepLink.Kind.CONNECT_PAIR, rawUri)
        }

        if (hostAction == "session" || hostAction == "chat") {
            val nested = if (wrappedUrl.isNotEmpty()) parse(wrappedUrl) else null
            val origin = EndpointPolicy.normalizeOrigin(uri.getQueryParameter("origin"))
                ?: nested?.origin.orEmpty()
            val deviceId = firstNonBlank(
                uri.getQueryParameter("deviceId"),
                uri.getQueryParameter("device_id"),
                nested?.deviceId
            )
            val (engine, sessionId) = splitCompositeSession(
                firstNonBlank(
                    uri.getQueryParameter("sessionId"),
                    uri.getQueryParameter("session_id"),
                    uri.getQueryParameter("session"),
                    nested?.sessionId
                ),
                firstNonBlank(uri.getQueryParameter("engine"), nested?.engine)
            )
            val token = extraToken.ifBlank { nested?.token.orEmpty() }
            val secretKey = extraSecret.ifBlank { nested?.secretKey.orEmpty() }
            if (origin.isNotEmpty() || deviceId.isNotEmpty() || sessionId.isNotEmpty()) {
                return ParsedChatDeepLink(
                    kind = ParsedChatDeepLink.Kind.REMOTE_CHAT,
                    rawUri = wrappedUrl.ifBlank { rawUri },
                    origin = origin,
                    deviceId = deviceId,
                    engine = engine,
                    sessionId = sessionId,
                    token = token,
                    secretKey = secretKey,
                    targetPath = buildChatPath(deviceId, engine, sessionId)
                )
            }
        }

        return ParsedChatDeepLink(ParsedChatDeepLink.Kind.CONNECT_PAIR, rawUri)
    }

    private data class PathSegments(
        val matched: Boolean,
        val deviceId: String = "",
        val engine: String = "",
        val sessionId: String = ""
    )

    private fun parseRemoteChatPath(rawEncodedPath: String): PathSegments {
        val clean = rawEncodedPath.trimEnd('/')
        DEVICE_ENGINE_SESSION_RE.matchEntire(clean)?.let { m ->
            val dev = Uri.decode(m.groupValues[1]).trim()
            val (eng, sid) = splitCompositeSession(
                Uri.decode(m.groupValues[3]).trim(),
                Uri.decode(m.groupValues[2]).trim()
            )
            return PathSegments(true, dev, eng, sid)
        }
        ENGINE_SESSION_RE.matchEntire(clean)?.let { m ->
            val (eng, sid) = splitCompositeSession(
                Uri.decode(m.groupValues[2]).trim(),
                Uri.decode(m.groupValues[1]).trim()
            )
            return PathSegments(true, "", eng, sid)
        }
        DEVICE_ONLY_RE.matchEntire(clean)?.let { m ->
            val dev = Uri.decode(m.groupValues[1]).trim()
            return PathSegments(true, dev, "", "")
        }
        if (clean.equals("/remote/chat", ignoreCase = true)) {
            return PathSegments(true)
        }
        return PathSegments(false)
    }

    private fun stripEnginePrefix(engine: String, sessionId: String): String {
        val cleanEng = normalizeEngine(engine)
        val cleanSid = sessionId.trim()
        val colonIdx = cleanSid.indexOf(':')
        if (cleanEng.isNotEmpty() && colonIdx > 0) {
            val prefix = normalizeEngine(cleanSid.substring(0, colonIdx))
            if (prefix == cleanEng) {
                return cleanSid.substring(colonIdx + 1).trim()
            }
        }
        return cleanSid
    }

    private fun firstNonBlank(vararg candidates: String?): String {
        for (c in candidates) {
            val trimmed = c?.trim() ?: ""
            if (trimmed.isNotEmpty()) return trimmed
        }
        return ""
    }

    private fun extractSecretKey(uri: Uri): String {
        val fromQuery = firstNonBlank(
            uri.getQueryParameter("secret-key"),
            uri.getQueryParameter("secret_key"),
            uri.getQueryParameter("key")
        )
        if (fromQuery.isNotEmpty()) return fromQuery
        val frag = uri.fragment?.trim().orEmpty()
        if (frag.isEmpty()) return ""
        for (part in frag.split('&')) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val k = part.substring(0, idx).trim().lowercase(Locale.US)
            if (k == "k" || k == "secret-key" || k == "secret_key" || k == "key") {
                val v = Uri.decode(part.substring(idx + 1)).trim()
                if (v.isNotEmpty()) return v
            }
        }
        return ""
    }
}
