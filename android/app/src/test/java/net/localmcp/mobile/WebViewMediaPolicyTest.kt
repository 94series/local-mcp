package net.localmcp.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebViewMediaPolicyTest {
    private val embeddedHost = "appassets.androidplatform.net"
    private val trustedOrigins = listOf(
        "https://box.localmcp.net",
        "http://192.168.1.50:3456",
    )

    @Test
    fun interceptsTrustedDeviceVideoAndDownloadUrlsInAppInsteadOfBrowser() {
        assertEquals(
            NavigationAction.DOWNLOAD_IN_APP,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "https://box.localmcp.net/api/ui/workspace/file-raw?path=%2Ftmp%2Fdemo.mp4&mode=raw&download=1",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.DOWNLOAD_IN_APP,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "https://box.localmcp.net/api/ui/workspace/file-raw?path=%2Ftmp%2Fdemo.mp4&mode=raw&v=123",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.DOWNLOAD_IN_APP,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "http://192.168.1.50:3456/api/ui/attachments/file?id=att_1234567890abcdef",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.DOWNLOAD_IN_APP,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "https://box.localmcp.net/api/peers/mac-1/ui/workspace/file-raw?path=%2Fdemo.mp4&download=1",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.DOWNLOAD_IN_APP,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "https://box.localmcp.net/api/file-share/tok_abc/download",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.DOWNLOAD_IN_APP,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "blob:https://appassets.androidplatform.net/550e8400-e29b-41d4-a716-446655440000",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
    }

    @Test
    fun keepsExternalLinksExternalBlocksInsecureHttpAndHandlesDeepLinks() {
        assertEquals(
            NavigationAction.DEEP_LINK,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "localmcp://open?url=https%3A%2F%2Fbox.localmcp.net",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.BRAND_HOME,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "https://appassets.androidplatform.net/",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.BLOCK_INSECURE,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "http://evil.example/video.mp4",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
        assertEquals(
            NavigationAction.OPEN_EXTERNAL,
            WebViewMediaPolicy.classifyNavigationUrl(
                rawUrl = "https://github.com/ssesweb/local-mcp",
                currentPageUrl = "https://appassets.androidplatform.net/remote/chat",
                embeddedAssetHost = embeddedHost,
                trustedDeviceOrigins = trustedOrigins
            )
        )
    }

    @Test
    fun parsesRfc5987ContentDispositionAndRepairsVideoMimeAndExtension() {
        val cd = "attachment; filename=\"___.mp4\"; filename*=UTF-8''%E6%BC%94%E7%A4%BA%E8%A7%86%E9%A2%91.mp4"
        assertEquals(
            "演示视频.mp4",
            WebViewMediaPolicy.extractFileNameFromContentDisposition(cd)
        )
        assertEquals(
            "演示视频.mp4",
            WebViewMediaPolicy.resolveDownloadFileName(
                rawUrl = "https://box.localmcp.net/api/ui/workspace/file-raw?download=1",
                contentDisposition = cd,
                rawMimeType = "application/octet-stream"
            )
        )
        assertEquals(
            "video/mp4",
            WebViewMediaPolicy.normalizeDownloadMimeType(
                rawUrl = "https://box.localmcp.net/api/ui/workspace/file-raw?path=%2Ftmp%2Fclip.mp4&download=1",
                contentDisposition = cd,
                rawMimeType = "application/octet-stream"
            )
        )
        assertEquals(
            "clip.mp4",
            WebViewMediaPolicy.resolveDownloadFileName(
                rawUrl = "https://box.localmcp.net/api/ui/workspace/file-raw?path=%2Ftmp%2Fclip.bin&download=1",
                contentDisposition = null,
                rawMimeType = "video/mp4"
            )
        )
        assertEquals(
            "video/quicktime",
            WebViewMediaPolicy.normalizeDownloadMimeType(
                rawUrl = "https://box.localmcp.net/api/ui/workspace/file-raw?path=%2Ftmp%2Fclip.mov",
                contentDisposition = null,
                rawMimeType = ""
            )
        )
        assertTrue(WebViewMediaPolicy.isMediaOrDownloadPath("/api/ui/attachments/file", "id=att_1"))
    }

    @Test
    fun attachesAuthHeadersOnlyToExactTrustedDeviceOrigin() {
        assertEquals(
            "https://box.localmcp.net",
            WebViewMediaPolicy.selectTrustedAuthOrigin(
                "https://box.localmcp.net:443/api/ui/workspace/file-raw?path=a.mp4",
                trustedOrigins
            )
        )
        assertEquals(
            "http://192.168.1.50:3456",
            WebViewMediaPolicy.selectTrustedAuthOrigin(
                "http://192.168.1.50:3456/api/ui/attachments/file?id=att_1",
                trustedOrigins
            )
        )
        assertNull(
            WebViewMediaPolicy.selectTrustedAuthOrigin(
                "https://evil.example/api/ui/workspace/file-raw?path=a.mp4",
                trustedOrigins
            )
        )
        assertNull(
            WebViewMediaPolicy.selectTrustedAuthOrigin(
                "https://box.localmcp.net:8443/api/ui/workspace/file-raw?path=a.mp4",
                trustedOrigins
            )
        )
    }
}
