package net.localmcp.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Rect
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import android.view.ActionMode
import android.view.DragEvent
import android.view.HapticFeedbackConstants
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlin.math.ceil

class MainActivity : ComponentActivity(), MobileBridge.HostActions {
    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var deviceStore: SecureDeviceStore
    private lateinit var lanDiscovery: LanDiscoveryManager
    private lateinit var notificationHelper: NotificationHelper
    private lateinit var appUpdater: AppUpdater
    private lateinit var assetLoader: WebViewAssetLoader

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraPhotoUri: Uri? = null
    private var pendingCameraPhotoFile: File? = null
    private var pendingCameraFallbackIntent: Intent? = null
    private var pendingDeepLink: String = ""
    private var pendingSessionId: String = ""
    private var pendingRouteJson: String = ""
    private var pendingWorkbenchUrl: String = ""
    @Volatile
    private var pendingNativeDropJson: String = ""
    private var lastDragMoveDispatchAt = 0L
    private var lastDragMoveNormX = -1f
    private var lastDragMoveNormY = -1f
    private var lastBackExitPromptMs = 0L
    private var hasLoadedInitialPage = false
    private var wasPaused = false
    @Volatile
    private var isActivityForeground = true
    @Volatile
    private var userRequestedExit = false
    @Volatile
    private var pendingResumeRefreshFromNetwork = false
    private var lastInjectedInsetsSig = ""
    private var lastNetworkResumeDispatchMs = 0L
    private var lastNetworkLostDispatchMs = 0L
    private var hasSeenInitialNetwork = false
    private var lastKnownTransport = ""
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var customVideoView: View? = null
    private var customVideoViewCallback: WebChromeClient.CustomViewCallback? = null
    private var fullscreenContainer: FrameLayout? = null
    private val activeDownloads = ConcurrentHashMap<Long, String>()
    private var downloadCompleteReceiverRegistered = false
    private val downloadCompleteReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != DownloadManager.ACTION_DOWNLOAD_COMPLETE) return
            val downloadId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
            if (downloadId <= 0L) return
            val knownName = activeDownloads.remove(downloadId) ?: return
            handleDownloadCompleted(downloadId, knownName)
        }
    }

    @Volatile
    private var safeTopDp = 0
    @Volatile
    private var safeBottomDp = 0
    @Volatile
    private var safeLeftDp = 0
    @Volatile
    private var safeRightDp = 0
    @Volatile
    private var imeBottomDp = 0

    private val qrScanLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        val raw = res.data?.getStringExtra(QrScannerActivity.EXTRA_QR_RESULT)?.trim() ?: ""
        if (res.resultCode == RESULT_OK && raw.isNotEmpty()) {
            dispatchJsCall("window.__lmcpOnQrScanned", raw)
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        val callback = fileChooserCallback
        fileChooserCallback = null
        val cameraUri = pendingCameraPhotoUri
        val cameraFile = pendingCameraPhotoFile
        pendingCameraPhotoUri = null
        pendingCameraPhotoFile = null
        pendingCameraFallbackIntent = null
        if (callback == null) return@registerForActivityResult
        if (res.resultCode != RESULT_OK) {
            cameraFile?.let { runCatching { it.delete() } }
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }
        if (cameraUri != null && cameraFile != null && cameraFile.exists() && cameraFile.length() > 0L) {
            callback.onReceiveValue(arrayOf(cameraUri))
            return@registerForActivityResult
        }
        val data = res.data
        if (data == null && cameraUri != null) {
            callback.onReceiveValue(arrayOf(cameraUri))
            return@registerForActivityResult
        }
        if (data == null) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }
        val clip = data.clipData
        if (clip != null && clip.itemCount > 0) {
            val uris = ArrayList<Uri>(clip.itemCount)
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
            callback.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
        } else {
            val uris = WebChromeClient.FileChooserParams.parseResult(res.resultCode, data)
            callback.onReceiveValue(uris)
        }
    }

    private val cameraPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val fallback = pendingCameraFallbackIntent
        pendingCameraFallbackIntent = null
        if (granted && fileChooserCallback != null) {
            launchCameraCapture(fallback)
        } else if (fallback != null && fileChooserCallback != null) {
            pendingCameraPhotoUri = null
            pendingCameraPhotoFile = null
            try {
                fileChooserLauncher.launch(fallback)
            } catch (_: Exception) {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = null
            }
        } else {
            pendingCameraPhotoUri = null
            pendingCameraPhotoFile = null
            fileChooserCallback?.onReceiveValue(null)
            fileChooserCallback = null
        }
    }

    private val notificationPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ -> }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        deviceStore = SecureDeviceStore(this)
        notificationHelper = NotificationHelper(this).also { it.ensureChannels() }
        KeepAliveService.onExitRequestedListener = {
            runOnUiThread {
                userRequestedExit = true
                finishAndRemoveTask()
            }
        }
        lanDiscovery = LanDiscoveryManager(this) { peersJson ->
            runOnUiThread {
                dispatchJsCall("window.__lmcpOnLanPeersUpdated", peersJson)
            }
        }
        appUpdater = AppUpdater(
            context = this,
            deviceStore = deviceStore,
            onStateChanged = { stateJson ->
                runOnUiThread {
                    if (::webView.isInitialized) {
                        dispatchJsCall("window.__lmcpOnAppUpdateState", stateJson)
                    }
                }
            },
            onInstallIntentReady = { installIntent ->
                runOnUiThread {
                    try {
                        startActivity(installIntent)
                    } catch (_: Exception) {
                        Toast.makeText(this, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
                    }
                }
            },
            onPermissionSettingsNeeded = { settingsIntent ->
                runOnUiThread {
                    try {
                        startActivity(settingsIntent)
                    } catch (_: Exception) {
                        try {
                            startActivity(
                                Intent(
                                    android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                    Uri.parse("package:$packageName")
                                )
                            )
                        } catch (_: Exception) {
                            Toast.makeText(this, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
                        }
                    }
                }
            }
        )
        assetLoader = buildWebAssetLoader()

        val isSystemDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val initialBgColor = Color.parseColor(if (isSystemDark) "#111110" else "#F5F4F1")
        window.decorView.setBackgroundColor(initialBgColor)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !isSystemDark
            isAppearanceLightNavigationBars = !isSystemDark
        }
        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(initialBgColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = createConfiguredWebView()
        rootContainer.addView(
            webView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val sysBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime()) || ime.bottom > sysBars.bottom
            val imeBottomPx = if (imeVisible) {
                ime.bottom
            } else {
                0
            }
            val bottomPad = imeBottomPx
            if (
                view.paddingLeft != sysBars.left ||
                view.paddingTop != sysBars.top ||
                view.paddingRight != sysBars.right ||
                view.paddingBottom != bottomPad
            ) {
                view.setPadding(sysBars.left, sysBars.top, sysBars.right, bottomPad)
            }
            safeTopDp = 0
            safeLeftDp = 0
            safeRightDp = 0
            safeBottomDp = if (imeVisible) 0 else ceil(sysBars.bottom / density).toInt()
            imeBottomDp = ceil(imeBottomPx / density).toInt()
            injectSafeAreaCssVars()
            WindowInsetsCompat.CONSUMED
        }

        webView.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
            if ((bottom - top) != (oldBottom - oldTop) || (right - left) != (oldRight - oldLeft)) {
                if (hasLoadedInitialPage) {
                    injectSafeAreaCssVars()
                }
            }
        }

        registerBackStackHandler()
        registerNetworkResumeCallback()
        registerDownloadCompleteReceiver()
        requestNotificationPermissionIfNeeded()
        captureIncomingIntent(intent, fromNewIntent = false)

        val initialUrl = when {
            pendingDeepLink.isNotEmpty() -> CONNECT_URL
            pendingWorkbenchUrl.isNotEmpty() -> {
                val target = pendingWorkbenchUrl
                pendingWorkbenchUrl = ""
                target
            }
            deviceStore.getActiveDevice() != null -> WORKBENCH_URL
            else -> CONNECT_URL
        }
        webView.loadUrl(initialUrl)
        webView.postDelayed({ appUpdater.checkIfDue(manual = false) }, 3000L)
    }

    override fun onActionModeStarted(mode: ActionMode?) {
        if (mode != null && mode.type == ActionMode.TYPE_FLOATING) {
            try {
                mode.menu?.clear()
            } catch (_: Exception) {
            }
        }
        super.onActionModeStarted(mode)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureIncomingIntent(intent, fromNewIntent = true)
    }

    private fun isKeepAliveDesired(): Boolean {
        return !userRequestedExit && !isFinishing && deviceStore.getActiveDevice() != null
    }

    private fun syncKeepAliveServiceState() {
        if (isKeepAliveDesired()) {
            val alias = deviceStore.getActiveDevice()?.alias?.trim().orEmpty()
            val statusText = if (alias.isNotEmpty()) {
                "${getString(R.string.notif_keepalive_running)} · $alias"
            } else {
                getString(R.string.notif_keepalive_running)
            }
            KeepAliveService.start(this, statusText)
        } else {
            KeepAliveService.stop(this)
        }
    }

    private fun dispatchAppLifecycleEvent(foreground: Boolean, keepAlive: Boolean) {
        if (!hasLoadedInitialPage || !::webView.isInitialized) return
        val detail = JSONObject().apply {
            put("foreground", foreground)
            put("keepAlive", keepAlive)
            put("ts", System.currentTimeMillis())
        }.toString()
        val js = "window.dispatchEvent(new CustomEvent('localmcp:app-lifecycle',{detail:$detail}));"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    override fun onResume() {
        super.onResume()
        isActivityForeground = true
        if (::webView.isInitialized) {
            webView.onResume()
        }
        if (::rootContainer.isInitialized) {
            ViewCompat.requestApplyInsets(rootContainer)
        }
        syncKeepAliveServiceState()
        dispatchAppLifecycleEvent(foreground = true, keepAlive = isKeepAliveDesired())
        appUpdater.onActivityResumed(this)
        val shouldResumeSync = (wasPaused || pendingResumeRefreshFromNetwork) && hasLoadedInitialPage
        if (shouldResumeSync) {
            val netChangedWhileBg = pendingResumeRefreshFromNetwork
            wasPaused = false
            pendingResumeRefreshFromNetwork = false
            dispatchAppResumeEvent(if (netChangedWhileBg) "network_resume" else "activity_resume")
            appUpdater.checkIfDue(manual = false)
        } else {
            wasPaused = false
        }
    }

    override fun onPause() {
        isActivityForeground = false
        wasPaused = true
        lanDiscovery.stop()
        val keepAlive = isKeepAliveDesired()
        if (keepAlive) {
            dispatchAppLifecycleEvent(foreground = false, keepAlive = true)
        } else if (::webView.isInitialized) {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::rootContainer.isInitialized) {
            ViewCompat.requestApplyInsets(rootContainer)
        }
        injectSafeAreaCssVars(force = true)
    }

    override fun onDestroy() {
        KeepAliveService.onExitRequestedListener = null
        if (isFinishing || userRequestedExit) {
            KeepAliveService.stop(this)
        }
        unregisterNetworkResumeCallback()
        unregisterDownloadCompleteReceiver()
        exitFullscreenVideoIfActive()
        lanDiscovery.stop()
        appUpdater.shutdown()
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        if (::webView.isInitialized) {
            try {
                webView.stopLoading()
            } catch (_: Exception) {
            }
            webView.removeJavascriptInterface(JS_BRIDGE_NAME)
            try {
                (webView.parent as? ViewGroup)?.removeView(webView)
            } catch (_: Exception) {
            }
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun buildWebAssetLoader(): WebViewAssetLoader {
        val webAssetsHandler = WebViewAssetLoader.PathHandler { rawPath ->
            val clean = rawPath.trimStart('/')
            val assetRelPath = when {
                clean.isEmpty() || clean == "index.html" || clean == "remote/chat" || clean.startsWith("remote/chat/") ->
                    "web/index.html"
                clean == "connect.html" ->
                    "web/connect.html"
                clean == "favicon.ico" ->
                    "web/assets/favicon.ico"
                clean == "favicon.png" || clean == "apple-touch-icon.png" ->
                    "web/assets/favicon.png"
                clean.startsWith("assets/") ->
                    "web/$clean"
                else ->
                    "web/$clean"
            }
            if (assetRelPath.contains("..")) return@PathHandler null
            try {
                val input = assets.open(assetRelPath)
                WebResourceResponse(guessMimeType(assetRelPath), guessCharset(assetRelPath), input)
            } catch (_: Exception) {
                null
            }
        }
        return WebViewAssetLoader.Builder()
            .setDomain(EndpointPolicy.EMBEDDED_ASSET_HOST)
            .addPathHandler("/", webAssetsHandler)
            .build()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createConfiguredWebView(): WebView {
        return SwipeFriendlyWebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            overScrollMode = WebView.OVER_SCROLL_NEVER
            isHorizontalScrollBarEnabled = false
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                allowFileAccess = false
                allowContentAccess = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                useWideViewPort = true
                loadWithOverviewMode = true
                textZoom = 100
                userAgentString = "$userAgentString LocalMCPAndroid/${appUpdater.currentVersionName}"
            }

            addJavascriptInterface(
                MobileBridge(deviceStore, lanDiscovery, this@MainActivity),
                JS_BRIDGE_NAME
            )

            setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
                handleWebDownload(url, userAgent, contentDisposition, mimeType)
            }

            setOnDragListener { _, event ->
                handleNativeDragEvent(event)
            }

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    val uri = request.url ?: return null
                    if (uri.host.equals(EndpointPolicy.EMBEDDED_ASSET_HOST, ignoreCase = true)) {
                        return assetLoader.shouldInterceptRequest(uri)
                    }
                    if (!EndpointPolicy.isAllowedNetworkUrl(uri.toString())) {
                        return WebResourceResponse(
                            "text/plain",
                            "utf-8",
                            403,
                            "Blocked Cleartext Public Origin",
                            emptyMap(),
                            ByteArrayInputStream("Public HTTP blocked; HTTPS required.".toByteArray(StandardCharsets.UTF_8))
                        )
                    }
                    return super.shouldInterceptRequest(view, request)
                }

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url ?: return false
                    val trustedOrigins = collectTrustedDeviceOrigins()
                    val action = WebViewMediaPolicy.classifyNavigationUrl(
                        rawUrl = uri.toString(),
                        currentPageUrl = view.url.orEmpty(),
                        embeddedAssetHost = EndpointPolicy.EMBEDDED_ASSET_HOST,
                        trustedDeviceOrigins = trustedOrigins,
                        isMainFrame = request.isForMainFrame
                    )
                    return when (action) {
                        NavigationAction.DEEP_LINK -> {
                            handleIncomingDeepLinkUri(uri.toString(), fromNewIntent = true)
                            true
                        }
                        NavigationAction.BRAND_HOME -> {
                            dispatchJsCall("window.__lmcpOnBrandHomeTap", "")
                            true
                        }
                        NavigationAction.DOWNLOAD_IN_APP -> {
                            handleWebDownload(uri.toString(), view.settings.userAgentString, null, null)
                            true
                        }
                        NavigationAction.BLOCK_INSECURE -> {
                            Toast.makeText(this@MainActivity, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
                            true
                        }
                        NavigationAction.ALLOW_IN_WEBVIEW -> false
                        NavigationAction.OPEN_EXTERNAL -> {
                            val scheme = uri.scheme?.lowercase() ?: ""
                            if (scheme == "https" || scheme == "http") {
                                try {
                                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                                } catch (_: Exception) {
                                }
                                true
                            } else {
                                false
                            }
                        }
                    }
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    super.onPageFinished(view, url)
                    hasLoadedInitialPage = true
                    injectSafeAreaCssVars(force = true)
                    val currentUrl = url ?: ""
                    if (pendingRouteJson.isNotEmpty() && currentUrl.contains("/remote/chat")) {
                        val routePayload = pendingRouteJson
                        pendingRouteJson = ""
                        dispatchPendingRouteToWebView(routePayload)
                    }
                    if (pendingSessionId.isNotEmpty() && currentUrl.contains("/remote/chat")) {
                        val sid = pendingSessionId
                        pendingSessionId = ""
                        dispatchPendingSessionToWebView(sid)
                    }
                    dispatchJsCall("window.__lmcpOnAppUpdateState", appUpdater.getStateJson())
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view == null) {
                        callback?.onCustomViewHidden()
                        return
                    }
                    if (customVideoView != null) {
                        callback?.onCustomViewHidden()
                        return
                    }
                    customVideoView = view
                    customVideoViewCallback = callback
                    val container = FrameLayout(this@MainActivity).apply {
                        setBackgroundColor(Color.BLACK)
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                        addView(
                            view,
                            FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            )
                        )
                    }
                    fullscreenContainer = container
                    rootContainer.addView(container)
                    webView.visibility = View.GONE
                    WindowInsetsControllerCompat(window, window.decorView).apply {
                        hide(WindowInsetsCompat.Type.systemBars())
                        systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    }
                }

                override fun onHideCustomView() {
                    exitFullscreenVideoIfActive()
                }

                override fun onPermissionRequest(request: PermissionRequest) {
                    val originHost = request.origin?.host ?: ""
                    if (originHost.equals(EndpointPolicy.EMBEDDED_ASSET_HOST, ignoreCase = true)) {
                        request.grant(request.resources)
                    } else {
                        request.deny()
                    }
                }

                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    fileChooserCallback?.onReceiveValue(null)
                    fileChooserCallback = filePathCallback
                    val acceptTypes = fileChooserParams?.acceptTypes
                        ?.map { it.trim() }
                        ?.filter { it.isNotEmpty() }
                        ?: emptyList()
                    val allowMultiple = fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                    val docIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = if (acceptTypes.size == 1 && acceptTypes[0].contains('/')) acceptTypes[0] else "*/*"
                        if (acceptTypes.size > 1) {
                            val validMimes = acceptTypes.filter { it.contains('/') }.toTypedArray()
                            if (validMimes.isNotEmpty()) {
                                putExtra(Intent.EXTRA_MIME_TYPES, validMimes)
                            }
                        }
                        if (allowMultiple) {
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                        }
                    }
                    val wantsCapture = fileChooserParams?.isCaptureEnabled == true &&
                        (acceptTypes.isEmpty() || acceptTypes.any { it.startsWith("image/") })
                    if (wantsCapture) {
                        if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                            if (launchCameraCapture(docIntent)) return true
                        } else {
                            pendingCameraFallbackIntent = docIntent
                            cameraPermLauncher.launch(Manifest.permission.CAMERA)
                            return true
                        }
                    }
                    return try {
                        fileChooserLauncher.launch(docIntent)
                        true
                    } catch (_: Exception) {
                        fileChooserCallback = null
                        false
                    }
                }
            }
        }
    }

    private fun launchCameraCapture(fallbackIntent: Intent?): Boolean {
        return try {
            val dir = File(cacheDir, "camera").apply { mkdirs() }
            val cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L
            dir.listFiles()?.forEach { f ->
                if (f.isFile && f.lastModified() < cutoff) runCatching { f.delete() }
            }
            val photoFile = File(dir, "photo_${System.currentTimeMillis()}.jpg")
            val photoUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", photoFile)
            val camIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
                clipData = ClipData.newRawUri("", photoUri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            pendingCameraPhotoUri = photoUri
            pendingCameraPhotoFile = photoFile
            fileChooserLauncher.launch(camIntent)
            true
        } catch (err: Exception) {
            Log.w("LocalMCP", "launchCameraCapture failed, falling back to document picker", err)
            pendingCameraPhotoUri = null
            pendingCameraPhotoFile?.let { runCatching { it.delete() } }
            pendingCameraPhotoFile = null
            if (fallbackIntent != null) {
                try {
                    fileChooserLauncher.launch(fallbackIntent)
                    return true
                } catch (_: Exception) {}
            }
            fileChooserCallback?.onReceiveValue(null)
            fileChooserCallback = null
            false
        }
    }

    private fun exitFullscreenVideoIfActive(): Boolean {
        val view = customVideoView ?: return false
        val callback = customVideoViewCallback
        val container = fullscreenContainer
        customVideoView = null
        customVideoViewCallback = null
        fullscreenContainer = null
        runCatching { container?.removeView(view) }
        runCatching { container?.let { rootContainer.removeView(it) } }
        if (::webView.isInitialized) {
            webView.visibility = View.VISIBLE
        }
        WindowInsetsControllerCompat(window, window.decorView).apply {
            show(WindowInsetsCompat.Type.systemBars())
        }
        runCatching { callback?.onCustomViewHidden() }
        return true
    }

    private fun collectTrustedDeviceOrigins(): List<String> {
        val out = LinkedHashSet<String>()
        for (dev in deviceStore.listDevices()) {
            if (dev.origin.isNotBlank()) out.add(dev.origin)
            if (dev.publicUrl.isNotBlank()) out.add(dev.publicUrl)
            for (cand in dev.lanCandidates) {
                if (cand.isNotBlank()) out.add(cand)
            }
        }
        return out.toList()
    }

    private fun registerDownloadCompleteReceiver() {
        if (downloadCompleteReceiverRegistered) return
        val filter = IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ContextCompat.registerReceiver(this, downloadCompleteReceiver, filter, ContextCompat.RECEIVER_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                registerReceiver(downloadCompleteReceiver, filter)
            }
            downloadCompleteReceiverRegistered = true
        } catch (_: Exception) {
        }
    }

    private fun unregisterDownloadCompleteReceiver() {
        if (!downloadCompleteReceiverRegistered) return
        downloadCompleteReceiverRegistered = false
        try {
            unregisterReceiver(downloadCompleteReceiver)
        } catch (_: Exception) {
        }
    }

    private fun handleDownloadCompleted(downloadId: Long, fallbackName: String) {
        val dm = getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager ?: return
        var status = -1
        var title = fallbackName
        var mimeType = ""
        try {
            dm.query(DownloadManager.Query().setFilterById(downloadId))?.use { cursor ->
                if (cursor.moveToFirst()) {
                    status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
                    val titleIdx = cursor.getColumnIndex(DownloadManager.COLUMN_TITLE)
                    if (titleIdx >= 0) {
                        title = cursor.getString(titleIdx)?.takeIf { it.isNotBlank() } ?: fallbackName
                    }
                    val mimeIdx = cursor.getColumnIndex(DownloadManager.COLUMN_MEDIA_TYPE)
                    if (mimeIdx >= 0) {
                        mimeType = cursor.getString(mimeIdx).orEmpty()
                    }
                }
            }
        } catch (_: Exception) {
        }
        val ok = status == DownloadManager.STATUS_SUCCESSFUL
        val payload = JSONObject().apply {
            put("downloadId", downloadId)
            put("fileName", title)
            put("mimeType", mimeType)
            put("status", if (ok) "completed" else "failed")
        }.toString()
        dispatchJsCall("window.__lmcpOnNativeDownloadEvent", payload)
        runOnUiThread {
            val msg = if (ok) {
                getString(R.string.download_saved, title)
            } else {
                getString(R.string.download_failed)
            }
            Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
        }
    }

    private fun handleWebDownload(
        url: String?,
        userAgent: String?,
        contentDisposition: String?,
        mimeType: String?
    ) {
        val cleanUrl = url?.trim() ?: return
        val fileName = WebViewMediaPolicy.resolveDownloadFileName(cleanUrl, contentDisposition, mimeType)
        val resolvedMime = WebViewMediaPolicy.normalizeDownloadMimeType(cleanUrl, contentDisposition, mimeType, fileName)

        if (cleanUrl.startsWith("blob:", ignoreCase = true)) {
            val js = "if(typeof window.__lmcpExportBlobToNative==='function'){window.__lmcpExportBlobToNative(${JSONObject.quote(cleanUrl)},${JSONObject.quote(fileName)},${JSONObject.quote(resolvedMime)});}"
            webView.post { webView.evaluateJavascript(js, null) }
            return
        }
        if (cleanUrl.startsWith("data:", ignoreCase = true)) {
            val comma = cleanUrl.indexOf(',')
            if (comma > 0) {
                val b64 = cleanUrl.substring(comma + 1)
                onSaveBase64Download(b64, fileName, resolvedMime)
            }
            return
        }
        enqueueSystemDownload(cleanUrl, fileName, resolvedMime, userAgent)
    }

    private fun enqueueSystemDownload(
        url: String,
        fileName: String,
        mimeType: String,
        userAgent: String? = null
    ): Boolean {
        if (!EndpointPolicy.isAllowedNetworkUrl(url)) {
            runOnUiThread {
                Toast.makeText(this, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
            }
            return false
        }
        val safeName = WebViewMediaPolicy.resolveDownloadFileName(url, null, mimeType).let {
            if (fileName.isNotBlank()) WebViewMediaPolicy.sanitizeFileName(fileName) else it
        }
        val resolvedMime = WebViewMediaPolicy.normalizeDownloadMimeType(url, null, mimeType, safeName)
        return try {
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager ?: return false
            val req = DownloadManager.Request(Uri.parse(url)).apply {
                setTitle(safeName)
                setMimeType(resolvedMime)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName)
                val cookie = CookieManager.getInstance().getCookie(url)
                if (!cookie.isNullOrBlank()) {
                    addRequestHeader("Cookie", cookie)
                }
                if (!userAgent.isNullOrBlank()) {
                    addRequestHeader("User-Agent", userAgent)
                }
                val trustedOrigin = WebViewMediaPolicy.selectTrustedAuthOrigin(url, collectTrustedDeviceOrigins())
                if (trustedOrigin != null) {
                    val matchedDevice = deviceStore.findDevice(origin = trustedOrigin)
                    if (matchedDevice != null) {
                        if (matchedDevice.token.isNotBlank()) {
                            addRequestHeader("Authorization", "Bearer ${matchedDevice.token}")
                        }
                        if (matchedDevice.peerToken.isNotBlank()) {
                            addRequestHeader("x-peer-token", matchedDevice.peerToken)
                        }
                    }
                }
            }
            val downloadId = dm.enqueue(req)
            if (downloadId > 0L) {
                activeDownloads[downloadId] = safeName
            }
            runOnUiThread {
                Toast.makeText(this, getString(R.string.download_started, safeName), Toast.LENGTH_SHORT).show()
            }
            true
        } catch (_: Exception) {
            runOnUiThread {
                Toast.makeText(this, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
            }
            false
        }
    }

    private fun sanitizeFileName(raw: String): String {
        return WebViewMediaPolicy.sanitizeFileName(raw)
    }

    private fun injectSafeAreaCssVars(force: Boolean = false) {
        val sig = "$safeTopDp|$safeBottomDp|$safeLeftDp|$safeRightDp|$imeBottomDp"
        if (!force && sig == lastInjectedInsetsSig) {
            return
        }
        lastInjectedInsetsSig = sig
        val imeOpen = if (imeBottomDp > 0) "1" else "0"
        val js = """
            (function(){
              var r=document.documentElement;
              if(!r||!r.style)return;
              r.classList.add('is-native-insets');
              r.dataset.nativeImeOpen='$imeOpen';
              r.style.setProperty('--safe-top','${safeTopDp}px');
              r.style.setProperty('--safe-bottom','${safeBottomDp}px');
              r.style.setProperty('--safe-left','${safeLeftDp}px');
              r.style.setProperty('--safe-right','${safeRightDp}px');
              r.style.setProperty('--ime-bottom','${imeBottomDp}px');
              if(window.scrollY!==0||window.scrollX!==0){try{window.scrollTo(0,0);}catch(e){}}
              try{window.dispatchEvent(new CustomEvent('localmcp:insets-changed',{detail:{imeBottom:${imeBottomDp}}}));}catch(e){}
            })();
        """.trimIndent()
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun resolveNetworkTransportType(caps: NetworkCapabilities?): String {
        if (caps == null) return "none"
        return when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
            else -> "other"
        }
    }

    private fun registerNetworkResumeCallback() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        connectivityManager = cm
        lastKnownTransport = resolveNetworkTransportType(cm.getNetworkCapabilities(cm.activeNetwork))
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val nextTransport = resolveNetworkTransportType(cm.getNetworkCapabilities(network))
                if (!hasSeenInitialNetwork) {
                    hasSeenInitialNetwork = true
                    lastKnownTransport = nextTransport
                    return
                }
                val prevTransport = lastKnownTransport
                lastKnownTransport = nextTransport
                val transportChanged = prevTransport.isNotEmpty() && nextTransport != prevTransport
                if (!isActivityForeground) {
                    pendingResumeRefreshFromNetwork = true
                    if (!isKeepAliveDesired()) return
                }
                dispatchNetworkChangedEvent(
                    reason = if (transportChanged) "transport_changed" else "network_available",
                    online = true,
                    transport = nextTransport,
                    prevTransport = prevTransport
                )
                if (isActivityForeground) {
                    scheduleNetworkResumeDispatch(
                        if (transportChanged) "network_transport_changed" else "network_available",
                        bypassDebounce = transportChanged
                    )
                }
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                if (networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                    val nextTransport = resolveNetworkTransportType(networkCapabilities)
                    if (!hasSeenInitialNetwork) {
                        hasSeenInitialNetwork = true
                        lastKnownTransport = nextTransport
                        return
                    }
                    val prevTransport = lastKnownTransport
                    lastKnownTransport = nextTransport
                    val transportChanged = prevTransport.isNotEmpty() && nextTransport != prevTransport
                    if (!transportChanged) return
                    if (!isActivityForeground) {
                        pendingResumeRefreshFromNetwork = true
                        if (!isKeepAliveDesired()) return
                    }
                    dispatchNetworkChangedEvent(
                        reason = "transport_changed",
                        online = true,
                        transport = nextTransport,
                        prevTransport = prevTransport
                    )
                    if (isActivityForeground) {
                        scheduleNetworkResumeDispatch(
                            "network_transport_changed",
                            bypassDebounce = true
                        )
                    }
                }
            }

            override fun onLost(network: Network) {
                val activeCaps = cm.getNetworkCapabilities(cm.activeNetwork)
                val hasInternet = activeCaps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
                val nextTransport = if (hasInternet) resolveNetworkTransportType(activeCaps) else "none"
                val prevTransport = lastKnownTransport
                lastKnownTransport = nextTransport
                if (!hasSeenInitialNetwork) {
                    hasSeenInitialNetwork = true
                }
                val now = System.currentTimeMillis()
                if (!hasInternet && now - lastNetworkLostDispatchMs < 250L) return
                lastNetworkLostDispatchMs = now
                if (hasInternet) {
                    dispatchNetworkChangedEvent(
                        reason = "transport_changed",
                        online = true,
                        transport = nextTransport,
                        prevTransport = prevTransport
                    )
                    scheduleNetworkResumeDispatch("network_transport_changed", bypassDebounce = true)
                } else {
                    dispatchNetworkChangedEvent(
                        reason = "network_lost",
                        online = false,
                        transport = "none",
                        prevTransport = prevTransport
                    )
                }
            }
        }
        networkCallback = cb
        try {
            cm.registerDefaultNetworkCallback(cb)
        } catch (_: Exception) {
            networkCallback = null
        }
    }

    private fun unregisterNetworkResumeCallback() {
        val cm = connectivityManager
        val cb = networkCallback
        networkCallback = null
        if (cm != null && cb != null) {
            try {
                cm.unregisterNetworkCallback(cb)
            } catch (_: Exception) {
            }
        }
    }

    private fun scheduleNetworkResumeDispatch(reason: String = "network_available", bypassDebounce: Boolean = false) {
        val now = System.currentTimeMillis()
        if (!bypassDebounce && now - lastNetworkResumeDispatchMs < 350L) return
        lastNetworkResumeDispatchMs = now
        if (!hasLoadedInitialPage) return
        val delayMs = if (bypassDebounce) 60L else 250L
        webView.postDelayed({ dispatchAppResumeEvent(reason) }, delayMs)
    }

    private fun dispatchNetworkChangedEvent(
        reason: String,
        online: Boolean,
        transport: String,
        prevTransport: String = ""
    ) {
        if (!hasLoadedInitialPage) return
        val detail = JSONObject().apply {
            put("reason", reason)
            put("online", online)
            put("transport", transport)
            put("prevTransport", prevTransport)
            put("ts", System.currentTimeMillis())
        }.toString()
        val js = "window.dispatchEvent(new CustomEvent('localmcp:network-changed',{detail:$detail}));"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun dispatchAppResumeEvent(reason: String) {
        val detail = JSONObject().apply {
            put("reason", reason)
            put("ts", System.currentTimeMillis())
        }.toString()
        val js = "window.dispatchEvent(new CustomEvent('localmcp:app-resume',{detail:$detail}));"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun registerBackStackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (exitFullscreenVideoIfActive()) {
                    return
                }
                webView.evaluateJavascript(
                    "(function(){try{return window.__lmcpHandleNativeBack?Boolean(window.__lmcpHandleNativeBack()):false;}catch(e){return false;}})()"
                ) { raw ->
                    val consumed = raw?.trim()?.equals("true", ignoreCase = true) == true
                    if (consumed) return@evaluateJavascript
                    val now = System.currentTimeMillis()
                    if (now - lastBackExitPromptMs <= 2000L) {
                        userRequestedExit = true
                        KeepAliveService.stop(this@MainActivity)
                        finishAndRemoveTask()
                    } else {
                        lastBackExitPromptMs = now
                        onHapticTick()
                        Toast.makeText(
                            this@MainActivity,
                            getString(R.string.back_exit_hint),
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                }
            }
        })
    }

    private fun captureIncomingIntent(incoming: Intent?, fromNewIntent: Boolean) {
        if (incoming == null) return
        val sessionId = incoming.getStringExtra(EXTRA_SESSION_ID)?.trim() ?: ""
        if (sessionId.isNotEmpty()) {
            pendingSessionId = sessionId
            if (fromNewIntent) {
                if ((webView.url ?: "").contains("/remote/chat")) {
                    pendingSessionId = ""
                    dispatchPendingSessionToWebView(sessionId)
                } else {
                    webView.loadUrl(WORKBENCH_URL)
                }
            }
        }
        val dataUri = incoming.dataString?.trim() ?: ""
        if (
            dataUri.startsWith("localmcp://", ignoreCase = true) ||
            dataUri.startsWith("https://", ignoreCase = true) ||
            dataUri.startsWith("http://", ignoreCase = true)
        ) {
            handleIncomingDeepLinkUri(dataUri, fromNewIntent = fromNewIntent)
        }
    }

    private fun handleIncomingDeepLinkUri(rawUri: String, fromNewIntent: Boolean) {
        val parsed = DeepLinkRouter.parse(rawUri)
        if (parsed.kind == ParsedChatDeepLink.Kind.REMOTE_CHAT) {
            val matched = deviceStore.findDevice(parsed.deviceId, parsed.origin)
                ?: if (parsed.deviceId.isBlank() && parsed.origin.isBlank() && parsed.hasSession()) {
                    deviceStore.getActiveDevice()
                } else {
                    null
                }
            if (matched != null) {
                val targetOrigin = parsed.origin.ifBlank { matched.origin }
                val updated = if (parsed.token.isNotBlank()) {
                    deviceStore.upsertDevice(
                        matched.copy(
                            origin = targetOrigin,
                            publicUrl = if (targetOrigin.startsWith("https://")) targetOrigin else matched.publicUrl,
                            token = parsed.token,
                            lastActiveAt = System.currentTimeMillis()
                        ),
                        setActive = true
                    )
                } else {
                    deviceStore.selectDevice(matched.deviceId, targetOrigin) ?: matched
                }
                val routeJson = parsed.toRouteJson(
                    resolvedDeviceId = updated.deviceId,
                    resolvedOrigin = updated.origin
                )
                val targetUrl = "${EndpointPolicy.EMBEDDED_ORIGIN}${
                    DeepLinkRouter.buildChatPath(updated.deviceId, parsed.engine, parsed.sessionId)
                }"
                routeToWorkbench(routeJson, targetUrl, fromNewIntent)
                return
            }

            if (parsed.token.isNotBlank() && parsed.origin.isNotBlank()) {
                val resolvedId = parsed.deviceId.ifBlank { DeepLinkRouter.deriveFallbackDeviceId(parsed.origin) }
                val hostAlias = try {
                    Uri.parse(parsed.origin).host ?: resolvedId
                } catch (_: Exception) {
                    resolvedId
                }
                val created = deviceStore.upsertDevice(
                    DeviceRecord(
                        deviceId = resolvedId,
                        alias = hostAlias,
                        origin = parsed.origin,
                        publicUrl = if (parsed.origin.startsWith("https://")) parsed.origin else "",
                        lanCandidates = if (parsed.origin.startsWith("http://")) listOf(parsed.origin) else emptyList(),
                        token = parsed.token,
                        lastActiveAt = System.currentTimeMillis()
                    ),
                    setActive = true
                )
                val routeJson = parsed.toRouteJson(
                    resolvedDeviceId = created.deviceId,
                    resolvedOrigin = created.origin
                )
                val targetUrl = "${EndpointPolicy.EMBEDDED_ORIGIN}${
                    DeepLinkRouter.buildChatPath(created.deviceId, parsed.engine, parsed.sessionId)
                }"
                routeToWorkbench(routeJson, targetUrl, fromNewIntent)
                return
            }

            pendingRouteJson = parsed.toRouteJson()
            handleConnectDeepLinkUri(parsed.rawUri.ifBlank { rawUri }, navigateNow = fromNewIntent)
            return
        }

        if (parsed.kind == ParsedChatDeepLink.Kind.CONNECT_PAIR || rawUri.startsWith("localmcp://", ignoreCase = true)) {
            handleConnectDeepLinkUri(rawUri, navigateNow = fromNewIntent)
        }
    }

    private fun routeToWorkbench(routeJson: String, embeddedTargetUrl: String, fromNewIntent: Boolean) {
        pendingDeepLink = ""
        if (!fromNewIntent) {
            pendingRouteJson = routeJson
            pendingWorkbenchUrl = embeddedTargetUrl
            return
        }
        runOnUiThread {
            if ((webView.url ?: "").contains("/remote/chat")) {
                pendingRouteJson = ""
                dispatchPendingRouteToWebView(routeJson)
            } else {
                pendingRouteJson = routeJson
                webView.loadUrl(embeddedTargetUrl)
            }
        }
    }

    private fun handleConnectDeepLinkUri(rawUri: String, navigateNow: Boolean = true) {
        pendingDeepLink = rawUri
        if (!navigateNow) return
        runOnUiThread {
            val currentUrl = webView.url ?: ""
            if (currentUrl.contains("connect.html") || currentUrl.contains("/remote/chat")) {
                val uriToSend = pendingDeepLink
                pendingDeepLink = ""
                dispatchJsCall("window.__lmcpOnDeepLink", uriToSend)
            } else {
                webView.loadUrl(CONNECT_URL)
            }
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun dispatchPendingRouteToWebView(routeJson: String) {
        val quoted = JSONObject.quote(routeJson)
        val js = "(function(){if(typeof window.__lmcpOpenRemoteChatUrl==='function'){window.__lmcpOpenRemoteChatUrl($quoted);}else{window.__lmcpPendingRemoteChatUrl=$quoted;}})();"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun dispatchPendingSessionToWebView(sessionId: String) {
        val quoted = JSONObject.quote(sessionId)
        val js = "(function(){if(typeof window.__lmcpOpenSessionById==='function'){window.__lmcpOpenSessionById($quoted);}else{window.__lmcpPendingSessionId=$quoted;}})();"
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun dispatchJsCall(fnExpr: String, arg: String) {
        val quoted = JSONObject.quote(arg)
        webView.post {
            webView.evaluateJavascript("if(typeof $fnExpr==='function'){$fnExpr($quoted);}", null)
        }
    }

    override fun onSyncTheme(mode: String, isDark: Boolean, bgHex: String) {
        runOnUiThread {
            val color = try {
                Color.parseColor(bgHex)
            } catch (_: Exception) {
                Color.parseColor(if (isDark) "#111110" else "#F5F4F1")
            }
            rootContainer.setBackgroundColor(color)
            window.decorView.setBackgroundColor(color)
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
        }
    }

    override fun onHapticTick() {
        runOnUiThread {
            window.decorView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        }
    }

    override fun onOpenConnectScreen(reason: String) {
        runOnUiThread {
            val suffix = if (reason.isNotBlank()) "?reason=${Uri.encode(reason)}" else ""
            webView.loadUrl("$CONNECT_URL$suffix")
        }
    }

    override fun onStartQrScan() {
        runOnUiThread {
            qrScanLauncher.launch(Intent(this, QrScannerActivity::class.java))
        }
    }

    override fun onNotify(title: String, body: String, sessionId: String, kind: String) {
        if (isActivityForeground) return
        notificationHelper.showTaskNotification(title, body, sessionId, kind)
    }

    override fun consumePendingDeepLink(): String {
        val current = pendingDeepLink
        pendingDeepLink = ""
        return current
    }

    override fun consumePendingRouteJson(): String {
        val current = pendingRouteJson
        pendingRouteJson = ""
        return current
    }

    override fun peekPendingRouteJson(): String = pendingRouteJson

    override fun setPendingRouteJson(routeJson: String) {
        pendingRouteJson = routeJson.trim()
    }

    override fun onWriteClipboardText(text: String): Boolean {
        return try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
            cm.setPrimaryClip(ClipData.newPlainText("LocalMCP", text))
            true
        } catch (_: Exception) {
            false
        }
    }

    override fun onHasClipboardText(): Boolean {
        return try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
            if (!cm.hasPrimaryClip()) return false
            val desc = cm.primaryClipDescription ?: return false
            desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) ||
                desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML)
        } catch (_: Exception) {
            false
        }
    }

    override fun onReadClipboardText(): String {
        return try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return ""
            val clip = cm.primaryClip ?: return ""
            if (clip.itemCount <= 0) return ""
            clip.getItemAt(0)?.coerceToText(this)?.toString() ?: ""
        } catch (_: Exception) {
            ""
        }
    }

    override fun consumePendingNativeDropJson(): String {
        val current = pendingNativeDropJson
        pendingNativeDropJson = ""
        return current
    }

    private fun dispatchNativeDragState(phase: String, normX: Float? = null, normY: Float? = null) {
        val quoted = JSONObject.quote(phase)
        val script = if (normX != null && normY != null && normX.isFinite() && normY.isFinite()) {
            val sx = String.format(Locale.US, "%.4f", normX.coerceIn(0f, 1f))
            val sy = String.format(Locale.US, "%.4f", normY.coerceIn(0f, 1f))
            "if(typeof window.__lmcpOnNativeDragState==='function'){window.__lmcpOnNativeDragState($quoted,$sx,$sy);}"
        } else {
            "if(typeof window.__lmcpOnNativeDragState==='function'){window.__lmcpOnNativeDragState($quoted);}"
        }
        webView.post {
            webView.evaluateJavascript(script, null)
        }
    }

    private fun resolveNativeDragNormPoint(event: DragEvent): Pair<Float, Float>? {
        val w = webView.width
        val h = webView.height
        if (w <= 0 || h <= 0) return null
        val nx = (event.x / w.toFloat()).coerceIn(0f, 1f)
        val ny = (event.y / h.toFloat()).coerceIn(0f, 1f)
        if (!nx.isFinite() || !ny.isFinite()) return null
        return nx to ny
    }

    private fun handleNativeDragEvent(event: DragEvent?): Boolean {
        if (event == null) return false
        return when (event.action) {
            DragEvent.ACTION_DRAG_STARTED -> {
                lastDragMoveDispatchAt = 0L
                lastDragMoveNormX = -1f
                lastDragMoveNormY = -1f
                dispatchNativeDragState("enter")
                true
            }
            DragEvent.ACTION_DRAG_ENTERED -> {
                val pt = resolveNativeDragNormPoint(event)
                if (pt != null) {
                    lastDragMoveDispatchAt = SystemClock.uptimeMillis()
                    lastDragMoveNormX = pt.first
                    lastDragMoveNormY = pt.second
                    dispatchNativeDragState("enter", pt.first, pt.second)
                } else {
                    dispatchNativeDragState("enter")
                }
                true
            }
            DragEvent.ACTION_DRAG_LOCATION -> {
                val pt = resolveNativeDragNormPoint(event)
                if (pt != null) {
                    val now = SystemClock.uptimeMillis()
                    val movedPx = maxOf(
                        abs(pt.first - lastDragMoveNormX) * webView.width,
                        abs(pt.second - lastDragMoveNormY) * webView.height
                    )
                    if (lastDragMoveNormX < 0f || (now - lastDragMoveDispatchAt >= 24L && movedPx >= 4f)) {
                        lastDragMoveDispatchAt = now
                        lastDragMoveNormX = pt.first
                        lastDragMoveNormY = pt.second
                        dispatchNativeDragState("move", pt.first, pt.second)
                    }
                }
                true
            }
            DragEvent.ACTION_DRAG_EXITED, DragEvent.ACTION_DRAG_ENDED -> {
                lastDragMoveDispatchAt = 0L
                lastDragMoveNormX = -1f
                lastDragMoveNormY = -1f
                dispatchNativeDragState("leave")
                true
            }
            DragEvent.ACTION_DROP -> {
                val dropPoint = resolveNativeDragNormPoint(event)
                lastDragMoveDispatchAt = 0L
                lastDragMoveNormX = -1f
                lastDragMoveNormY = -1f
                dispatchNativeDragState("leave")
                val clip = event.clipData ?: return false
                if (clip.itemCount <= 0) return false
                val items = ArrayList<Pair<Uri?, String>>(clip.itemCount)
                val limit = minOf(clip.itemCount, MAX_NATIVE_DROP_ITEMS)
                for (i in 0 until limit) {
                    val item = clip.getItemAt(i) ?: continue
                    val uri = item.uri
                    val txt = if (uri == null) item.coerceToText(this)?.toString().orEmpty() else ""
                    if (uri != null || txt.isNotEmpty()) {
                        items.add(uri to txt)
                    }
                }
                if (items.isEmpty()) return false
                val dragPerms = try {
                    requestDragAndDropPermissions(event)
                } catch (_: Exception) {
                    null
                }
                Thread {
                    try {
                        val filesArr = JSONArray()
                        val textsArr = JSONArray()
                        var skippedLarge = 0
                        for ((idx, pair) in items.withIndex()) {
                            val (uri, rawText) = pair
                            if (uri != null) {
                                val resolved = readDroppedContentUri(uri, idx)
                                if (resolved == null) {
                                    skippedLarge += 1
                                } else {
                                    filesArr.put(resolved)
                                }
                            } else if (rawText.isNotBlank()) {
                                textsArr.put(rawText)
                            }
                        }
                        if (filesArr.length() == 0 && textsArr.length() == 0 && skippedLarge == 0) {
                            return@Thread
                        }
                        val payload = JSONObject().apply {
                            put("files", filesArr)
                            put("texts", textsArr)
                            put("skippedLarge", skippedLarge)
                            if (dropPoint != null) {
                                put("dropX", dropPoint.first.toDouble())
                                put("dropY", dropPoint.second.toDouble())
                            }
                        }.toString()
                        pendingNativeDropJson = payload
                        webView.post {
                            webView.evaluateJavascript(
                                "if(typeof window.__lmcpOnNativeDropReady==='function'){window.__lmcpOnNativeDropReady();}",
                                null
                            )
                        }
                    } finally {
                        try {
                            dragPerms?.release()
                        } catch (_: Exception) {
                        }
                    }
                }.start()
                true
            }
            else -> false
        }
    }

    private fun readDroppedContentUri(uri: Uri, idx: Int): JSONObject? {
        return try {
            val mime = (contentResolver.getType(uri) ?: "application/octet-stream").trim()
                .ifBlank { "application/octet-stream" }
            val name = queryContentDisplayName(uri, mime, idx)
            val bytes = contentResolver.openInputStream(uri)?.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16384)
                var total = 0
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > MAX_NATIVE_DROP_BYTES) {
                        return null
                    }
                    out.write(buf, 0, read)
                }
                out.toByteArray()
            } ?: return null
            if (bytes.isEmpty()) return null
            JSONObject().apply {
                put("name", name)
                put("mimeType", mime)
                put("size", bytes.size)
                put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun queryContentDisplayName(uri: Uri, mime: String, idx: Int): String {
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val col = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (col >= 0) {
                        val found = cursor.getString(col)?.trim().orEmpty()
                        if (found.isNotEmpty()) return sanitizeFileName(found)
                    }
                }
            }
        } catch (_: Exception) {
        }
        val lastSeg = uri.lastPathSegment?.substringAfterLast('/')?.trim().orEmpty()
        if (lastSeg.isNotEmpty() && lastSeg.contains('.')) {
            return sanitizeFileName(lastSeg)
        }
        val ext = when (mime.lowercase()) {
            "image/png" -> ".png"
            "image/jpeg", "image/jpg" -> ".jpg"
            "image/webp" -> ".webp"
            "image/gif" -> ".gif"
            "application/pdf" -> ".pdf"
            "text/plain" -> ".txt"
            else -> ".bin"
        }
        return "dropped-${idx + 1}$ext"
    }

    override fun getSafeInsetsJson(): String {
        return JSONObject().apply {
            put("top", safeTopDp)
            put("bottom", safeBottomDp)
            put("left", safeLeftDp)
            put("right", safeRightDp)
            put("imeBottom", imeBottomDp)
        }.toString()
    }

    override fun onSaveBase64Download(base64Data: String, fileName: String, mimeType: String): Boolean {
        val safeName = sanitizeFileName(fileName)
        val resolvedMime = mimeType.ifBlank { "application/octet-stream" }
        return try {
            val bytes = Base64.decode(base64Data, Base64.DEFAULT)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                    put(MediaStore.Downloads.MIME_TYPE, resolvedMime)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
                contentResolver.openOutputStream(uri)?.use { out ->
                    out.write(bytes)
                } ?: return false
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                contentResolver.update(uri, values, null, null)
            } else {
                val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                val target = File(dir, safeName)
                FileOutputStream(target).use { it.write(bytes) }
            }
            runOnUiThread {
                Toast.makeText(this, getString(R.string.download_saved, safeName), Toast.LENGTH_SHORT).show()
            }
            true
        } catch (_: Exception) {
            runOnUiThread {
                Toast.makeText(this, getString(R.string.download_failed), Toast.LENGTH_SHORT).show()
            }
            false
        }
    }

    override fun onDownloadUrl(url: String, fileName: String, mimeType: String): Boolean {
        val safeName = sanitizeFileName(fileName)
        return enqueueSystemDownload(url, safeName, mimeType.ifBlank { "application/octet-stream" })
    }

    override fun getAppVersionName(): String = appUpdater.currentVersionName

    override fun getAppVersionCode(): Int = appUpdater.currentVersionCode.toInt()

    override fun getUpdateChannel(): String = appUpdater.getChannel()

    override fun setUpdateChannel(channel: String): String = appUpdater.setChannel(channel)

    override fun getAppUpdateStateJson(): String = appUpdater.getStateJson()

    override fun checkForAppUpdate(manual: Boolean) {
        appUpdater.checkForUpdates(manual)
    }

    override fun startAppUpdate() {
        appUpdater.startUpdate(this)
    }

    override fun dismissAppUpdate() {
        appUpdater.dismissCurrentUpdate()
    }

    override fun onActiveDeviceChanged() {
        runOnUiThread {
            syncKeepAliveServiceState()
        }
    }

    private fun guessMimeType(path: String): String {
        val lower = path.lowercase()
        return when {
            lower.endsWith(".html") -> "text/html"
            lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
            lower.endsWith(".css") -> "text/css"
            lower.endsWith(".json") -> "application/json"
            lower.endsWith(".woff2") -> "font/woff2"
            lower.endsWith(".svg") -> "image/svg+xml"
            lower.endsWith(".png") -> "image/png"
            lower.endsWith(".ico") -> "image/x-icon"
            lower.endsWith(".webp") -> "image/webp"
            else -> "application/octet-stream"
        }
    }

    private fun guessCharset(path: String): String? {
        val lower = path.lowercase()
        return if (
            lower.endsWith(".html") ||
            lower.endsWith(".js") ||
            lower.endsWith(".mjs") ||
            lower.endsWith(".css") ||
            lower.endsWith(".json") ||
            lower.endsWith(".svg")
        ) {
            "utf-8"
        } else {
            null
        }
    }

    private class SwipeFriendlyWebView(context: Context) : WebView(context) {
        private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
        private val edgeGuardPx = 20f * context.resources.displayMetrics.density
        private var downX = 0f
        private var downY = 0f

        override fun startActionMode(callback: ActionMode.Callback?): ActionMode? {
            if (callback == null) return super.startActionMode(null)
            return super.startActionMode(SuppressNativeActionModeCallback(callback))
        }

        override fun startActionMode(callback: ActionMode.Callback?, type: Int): ActionMode? {
            if (callback == null) return super.startActionMode(null, type)
            return super.startActionMode(SuppressNativeActionModeCallback(callback), type)
        }

        private class SuppressNativeActionModeCallback(
            private val delegate: ActionMode.Callback
        ) : ActionMode.Callback2() {
            override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                delegate.onCreateActionMode(mode, menu)
                menu.clear()
                return true
            }

            override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
                delegate.onPrepareActionMode(mode, menu)
                menu.clear()
                return false
            }

            override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
                return delegate.onActionItemClicked(mode, item)
            }

            override fun onDestroyActionMode(mode: ActionMode) {
                delegate.onDestroyActionMode(mode)
            }

            override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
                if (delegate is ActionMode.Callback2) {
                    delegate.onGetContentRect(mode, view, outRect)
                } else {
                    super.onGetContentRect(mode, view, outRect)
                }
            }
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.x
                    downY = event.y
                    val inInterior = downX > edgeGuardPx && downX < (width - edgeGuardPx)
                    if (inInterior) {
                        parent?.requestDisallowInterceptTouchEvent(true)
                    }
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = kotlin.math.abs(event.x - downX)
                    val dy = kotlin.math.abs(event.y - downY)
                    val inInterior = downX > edgeGuardPx && downX < (width - edgeGuardPx)
                    if (inInterior && (dx > touchSlop || dx > dy)) {
                        parent?.requestDisallowInterceptTouchEvent(true)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    parent?.requestDisallowInterceptTouchEvent(false)
                }
            }
            return super.onTouchEvent(event)
        }
    }

    companion object {
        const val JS_BRIDGE_NAME = "mcpMobile"
        const val EXTRA_SESSION_ID = "localmcp.extra.session_id"
        private const val MAX_NATIVE_DROP_ITEMS = 12
        private const val MAX_NATIVE_DROP_BYTES = 10 * 1024 * 1024
        private const val WORKBENCH_URL = "${EndpointPolicy.EMBEDDED_ORIGIN}/remote/chat"
        private const val CONNECT_URL = "${EndpointPolicy.EMBEDDED_ORIGIN}/connect.html"
    }
}
