package net.localmcp.mobile

import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale

enum class NavigationAction {
    DEEP_LINK,
    BRAND_HOME,
    ALLOW_IN_WEBVIEW,
    DOWNLOAD_IN_APP,
    BLOCK_INSECURE,
    OPEN_EXTERNAL,
}

object WebViewMediaPolicy {
    private val PEER_MEDIA_PATH_RE = Regex(
        "^/api/peers/[^/]+/ui/(?:workspace/file-raw|workspace/download|attachments/file)$",
        RegexOption.IGNORE_CASE
    )
    private val FILE_SHARE_DL_RE = Regex("^/api/file-share/[^/]+/download$", RegexOption.IGNORE_CASE)
    private val RFC5987_FILENAME_RE = Regex(
        """filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)""",
        RegexOption.IGNORE_CASE
    )
    private val QUOTED_FILENAME_RE = Regex(
        """filename\s*=\s*"([^"]+)"""",
        RegexOption.IGNORE_CASE
    )
    private val UNQUOTED_FILENAME_RE = Regex(
        """filename\s*=\s*([^;\s]+)""",
        RegexOption.IGNORE_CASE
    )

    private val EXT_TO_MIME = mapOf(
        ".mp4" to "video/mp4",
        ".m4v" to "video/mp4",
        ".webm" to "video/webm",
        ".mov" to "video/quicktime",
        ".ogv" to "video/ogg",
        ".mkv" to "video/x-matroska",
        ".avi" to "video/x-msvideo",
        ".wmv" to "video/x-ms-wmv",
        ".flv" to "video/x-flv",
        ".3gp" to "video/3gpp",
        ".mp3" to "audio/mpeg",
        ".m4a" to "audio/mp4",
        ".wav" to "audio/wav",
        ".ogg" to "audio/ogg",
        ".oga" to "audio/ogg",
        ".opus" to "audio/opus",
        ".flac" to "audio/flac",
        ".aac" to "audio/aac",
        ".png" to "image/png",
        ".jpg" to "image/jpeg",
        ".jpeg" to "image/jpeg",
        ".webp" to "image/webp",
        ".gif" to "image/gif",
        ".svg" to "image/svg+xml",
        ".bmp" to "image/bmp",
        ".pdf" to "application/pdf",
        ".zip" to "application/zip",
        ".tar" to "application/x-tar",
        ".gz" to "application/gzip",
        ".json" to "application/json",
        ".txt" to "text/plain",
        ".csv" to "text/csv",
        ".html" to "text/html",
        ".apk" to "application/vnd.android.package-archive",
    )

    private val MIME_TO_DEFAULT_EXT = mapOf(
        "video/mp4" to ".mp4",
        "video/webm" to ".webm",
        "video/quicktime" to ".mov",
        "video/ogg" to ".ogv",
        "video/x-matroska" to ".mkv",
        "video/x-msvideo" to ".avi",
        "video/3gpp" to ".3gp",
        "audio/mpeg" to ".mp3",
        "audio/mp4" to ".m4a",
        "audio/wav" to ".wav",
        "audio/ogg" to ".ogg",
        "audio/opus" to ".opus",
        "audio/flac" to ".flac",
        "audio/aac" to ".aac",
        "image/png" to ".png",
        "image/jpeg" to ".jpg",
        "image/webp" to ".webp",
        "image/gif" to ".gif",
        "application/pdf" to ".pdf",
        "application/zip" to ".zip",
        "application/vnd.android.package-archive" to ".apk",
    )

    fun normalizeOriginStrict(rawUrl: String?): String? {
        val clean = rawUrl?.trim() ?: return null
        if (clean.isEmpty()) return null
        val uri = try {
            URI(clean)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase(Locale.US) ?: return null
        if (scheme != "http" && scheme != "https") return null
        val rawHost = uri.host?.trim()?.lowercase(Locale.US) ?: return null
        if (rawHost.isEmpty()) return null
        val host = if (rawHost.contains(':') && !rawHost.startsWith("[")) "[$rawHost]" else rawHost
        val defaultPort = if (scheme == "https") 443 else 80
        val portSuffix = if (uri.port > 0 && uri.port != defaultPort) ":${uri.port}" else ""
        return "$scheme://$host$portSuffix"
    }

    fun isPrivateHostLiteral(rawHost: String?): Boolean {
        val host = rawHost?.trim()?.lowercase(Locale.US)?.trim('[', ']') ?: return false
        if (host.isEmpty()) return false
        if (host == "localhost" || host == "::1" || host == "0:0:0:0:0:0:0:1") return true
        if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".localhost")) return true
        if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb")) {
            if (host.contains(':')) return true
        }
        val parts = host.split('.')
        if (parts.size != 4) return false
        val octets = parts.map { it.toIntOrNull() ?: return false }
        if (octets.any { it < 0 || it > 255 }) return false
        val a = octets[0]
        val b = octets[1]
        return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 169 && b == 254)
    }

    fun parseQueryParams(rawQuery: String?): Map<String, String> {
        if (rawQuery.isNullOrBlank()) return emptyMap()
        val out = LinkedHashMap<String, String>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val key = decodeUrlComponent(if (eq >= 0) pair.substring(0, eq) else pair)
            val value = if (eq >= 0) decodeUrlComponent(pair.substring(eq + 1)) else ""
            if (key.isNotEmpty() && !out.containsKey(key)) {
                out[key] = value
            }
        }
        return out
    }

    fun isMediaOrDownloadPath(path: String?, rawQuery: String?): Boolean {
        val p = path.orEmpty().lowercase(Locale.US)
        if (
            p == "/api/ui/workspace/file-raw" ||
            p == "/api/ui/workspace/download" ||
            p == "/api/ui/attachments/file" ||
            p == "/api/ui/shares/export" ||
            p == "/api/mobile/update-apk" ||
            PEER_MEDIA_PATH_RE.matches(p) ||
            FILE_SHARE_DL_RE.matches(p)
        ) {
            return true
        }
        val qp = parseQueryParams(rawQuery)
        val dlFlag = qp["download"]?.lowercase(Locale.US)
        return dlFlag == "1" || dlFlag == "true"
    }

    fun selectTrustedAuthOrigin(rawUrl: String?, trustedOrigins: Collection<String>): String? {
        val candidate = normalizeOriginStrict(rawUrl) ?: return null
        for (raw in trustedOrigins) {
            val normalized = normalizeOriginStrict(raw) ?: continue
            if (candidate.equals(normalized, ignoreCase = true)) {
                return normalized
            }
        }
        return null
    }

    fun classifyNavigationUrl(
        rawUrl: String?,
        currentPageUrl: String?,
        embeddedAssetHost: String,
        trustedDeviceOrigins: Collection<String>,
        isMainFrame: Boolean = true
    ): NavigationAction {
        val clean = rawUrl?.trim().orEmpty()
        if (clean.isEmpty()) return NavigationAction.ALLOW_IN_WEBVIEW
        val lower = clean.lowercase(Locale.US)
        if (lower.startsWith("localmcp://")) {
            return NavigationAction.DEEP_LINK
        }
        if (lower.startsWith("blob:") || lower.startsWith("data:")) {
            return NavigationAction.DOWNLOAD_IN_APP
        }
        val uri = try {
            URI(clean)
        } catch (_: Exception) {
            return NavigationAction.OPEN_EXTERNAL
        }
        val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
        val host = uri.host?.lowercase(Locale.US).orEmpty()
        if (host.equals(embeddedAssetHost, ignoreCase = true)) {
            val reqPath = uri.path.orEmpty()
            val cur = currentPageUrl.orEmpty()
            if (
                isMainFrame &&
                (reqPath.isEmpty() || reqPath == "/" || reqPath == "/index.html") &&
                cur.contains("/remote/chat")
            ) {
                return NavigationAction.BRAND_HOME
            }
            return NavigationAction.ALLOW_IN_WEBVIEW
        }
        if (scheme == "http" && !isPrivateHostLiteral(host)) {
            return NavigationAction.BLOCK_INSECURE
        }
        if (scheme != "https" && scheme != "http") {
            return NavigationAction.ALLOW_IN_WEBVIEW
        }
        val matchedOrigin = selectTrustedAuthOrigin(clean, trustedDeviceOrigins)
        if (matchedOrigin != null && isMediaOrDownloadPath(uri.path, uri.rawQuery)) {
            return NavigationAction.DOWNLOAD_IN_APP
        }
        if (isMediaOrDownloadPath(uri.path, uri.rawQuery) && !isMainFrame) {
            return NavigationAction.ALLOW_IN_WEBVIEW
        }
        return NavigationAction.OPEN_EXTERNAL
    }

    fun extractFileNameFromContentDisposition(contentDisposition: String?): String? {
        val cd = contentDisposition?.trim().orEmpty()
        if (cd.isEmpty()) return null
        RFC5987_FILENAME_RE.find(cd)?.groupValues?.getOrNull(1)?.let { encoded ->
            val decoded = decodeUrlComponent(encoded.trim().trim('"'))
            if (decoded.isNotBlank()) return decoded
        }
        QUOTED_FILENAME_RE.find(cd)?.groupValues?.getOrNull(1)?.let { quoted ->
            val decoded = decodeIfPercentEncoded(quoted.trim())
            if (decoded.isNotBlank()) return decoded
        }
        UNQUOTED_FILENAME_RE.find(cd)?.groupValues?.getOrNull(1)?.let { unquoted ->
            val decoded = decodeIfPercentEncoded(unquoted.trim().trim('"'))
            if (decoded.isNotBlank()) return decoded
        }
        return null
    }

    fun resolveDownloadFileName(
        rawUrl: String?,
        contentDisposition: String?,
        rawMimeType: String?
    ): String {
        val fromCd = extractFileNameFromContentDisposition(contentDisposition)
        val candidate = if (!fromCd.isNullOrBlank()) {
            fromCd
        } else {
            extractFileNameFromUrl(rawUrl)
        }
        val baseSanitized = sanitizeFileName(candidate ?: "localmcp-download.bin")
        val normalizedMime = normalizeDownloadMimeType(rawUrl, contentDisposition, rawMimeType, baseSanitized)
        return ensureExtensionForMime(baseSanitized, normalizedMime)
    }

    fun normalizeDownloadMimeType(
        rawUrl: String?,
        contentDisposition: String?,
        rawMimeType: String?,
        resolvedFileName: String? = null
    ): String {
        val cleanMime = rawMimeType?.substringBefore(';')?.trim()?.lowercase(Locale.US).orEmpty()
        if (cleanMime.isNotEmpty() && cleanMime != "application/octet-stream" && cleanMime != "binary/octet-stream") {
            return cleanMime
        }
        val candidateName = (
            resolvedFileName?.takeIf { it.isNotBlank() }
                ?: extractFileNameFromContentDisposition(contentDisposition)
                ?: extractFileNameFromUrl(rawUrl)
                ?: ""
        ).lowercase(Locale.US)
        val dot = candidateName.lastIndexOf('.')
        if (dot >= 0 && dot < candidateName.length - 1) {
            val ext = candidateName.substring(dot)
            EXT_TO_MIME[ext]?.let { return it }
        }
        return if (cleanMime.isNotEmpty()) cleanMime else "application/octet-stream"
    }

    fun sanitizeFileName(raw: String): String {
        val base = raw.trim().replace(Regex("[\\\\/:*?\"<>|\\r\\n\\u0000]"), "_")
        val trimmedDots = base.trim(' ', '.')
        return trimmedDots.ifBlank { "localmcp-download.bin" }.take(120)
    }

    private fun extractFileNameFromUrl(rawUrl: String?): String? {
        val clean = rawUrl?.trim().orEmpty()
        if (clean.isEmpty()) return null
        val uri = try {
            URI(clean)
        } catch (_: Exception) {
            return null
        }
        val qp = parseQueryParams(uri.rawQuery)
        val fromQuery = qp["path"] ?: qp["name"] ?: qp["filename"]
        if (!fromQuery.isNullOrBlank()) {
            val leaf = fromQuery.split('/', '\\').lastOrNull { it.isNotBlank() }
            if (!leaf.isNullOrBlank()) return leaf
        }
        val pathLeaf = uri.path?.split('/')?.lastOrNull { it.isNotBlank() }
        if (!pathLeaf.isNullOrBlank() && pathLeaf != "file-raw" && pathLeaf != "download" && pathLeaf != "file") {
            return decodeIfPercentEncoded(pathLeaf)
        }
        return null
    }

    private fun ensureExtensionForMime(fileName: String, mimeType: String): String {
        val desiredExt = MIME_TO_DEFAULT_EXT[mimeType.lowercase(Locale.US)] ?: return fileName
        val lower = fileName.lowercase(Locale.US)
        if (lower.endsWith(desiredExt)) return fileName
        val dot = fileName.lastIndexOf('.')
        if (dot <= 0) {
            return "$fileName$desiredExt".take(120)
        }
        val existingExt = lower.substring(dot)
        if (existingExt == ".bin" || existingExt == ".download") {
            return (fileName.substring(0, dot) + desiredExt).take(120)
        }
        return fileName
    }

    private fun decodeUrlComponent(raw: String): String {
        return try {
            URLDecoder.decode(raw, StandardCharsets.UTF_8.name())
        } catch (_: Exception) {
            raw
        }
    }

    private fun decodeIfPercentEncoded(raw: String): String {
        return if (raw.contains('%')) decodeUrlComponent(raw) else raw
    }
}
