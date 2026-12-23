package dev.prisme.concord

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.util.LruCache
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.net.URLDecoder
import java.util.Locale
import kotlin.math.roundToInt

class MainActivity : AppCompatActivity(), PrismeConcordBridge.HostActions {

    private lateinit var webView: WebView
    private lateinit var ipcClient: VpnIpcClient
    private lateinit var bridge: PrismeConcordBridge
    private lateinit var assetLoader: WebViewAssetLoader

    private val iconCache = LruCache<String, ByteArray>(128)
    private var pendingProfilePickReqId: String? = null
    private var pendingPackPickReqId: String? = null
    private var vpnPrepareInFlight: Boolean = false
    private var notificationPermissionRequested: Boolean = false
    private var autoConnectEvaluated: Boolean = false

    private val vpnPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        vpnPrepareInFlight = false
        if (result.resultCode == Activity.RESULT_OK) {
            PrismeVpnService.requestStart(applicationContext)
        } else {
            lifecycleScope.launch(Dispatchers.IO) {
                runCatching { ipcClient.callCtl("reportPermissionDenied", timeoutMs = 3_000L) }
            }
            val denied = JSONObject(ipcClient.cachedVpnState.get().toString())
                .put("state", "OFF")
                .put("error", "VPN permission was denied")
                .put("uptimeSec", 0)
            ipcClient.cachedVpnState.set(denied)
            bridge.onVpnStateFromVpn(denied)
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { _ ->
        proceedWithVpnPrepare()
    }

    private val pickProfileLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        val reqId = pendingProfilePickReqId
        pendingProfilePickReqId = null
        if (reqId == null) return@registerForActivityResult
        if (uri == null) {
            bridge.completeAsyncCallback(reqId, false, JSONObject().put("error", "Selection cancelled"))
            return@registerForActivityResult
        }
        val displayName = queryDisplayName(uri)
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val yamlBytes = readContentUriBytes(uri, MAX_PROFILE_IMPORT_BYTES)
                val cleanName = displayName
                    ?.substringBeforeLast('.')
                    ?.trim()
                    ?.ifEmpty { null }
                    ?: "Imported Profile"
                val res = ipcClient.callCtl(
                    "importProfileYaml",
                    JSONObject()
                        .put("name", cleanName)
                        .put("yaml", String(yamlBytes, Charsets.UTF_8))
                        .put("sourceType", "file"),
                    timeoutMs = 20_000L,
                )
                bridge.completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                bridge.completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to import profile file"),
                )
            }
        }
    }

    private val pickPackLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        val reqId = pendingPackPickReqId
        pendingPackPickReqId = null
        if (reqId == null) return@registerForActivityResult
        if (uri == null) {
            bridge.completeAsyncCallback(reqId, false, JSONObject().put("error", "Selection cancelled"))
            return@registerForActivityResult
        }
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val app = applicationContext as PrismeApp
                val summary = app.packManager.importPackZip(uri)
                bridge.completeAsyncCallback(reqId, true, JSONObject().put("pack", summary))
            } catch (t: Throwable) {
                bridge.completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to import companion pack"),
                )
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)

        val app = applicationContext as PrismeApp
        assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_DOMAIN)
            .setHttpAllowed(false)
            .addPathHandler("/packs/", PacksPathHandler(app.packManager.packsRootDir))
            .addPathHandler("/app-icon/", AppIconPathHandler())
            .addPathHandler("/", WwwAssetsPathHandler())
            .build()

        val nightMask = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val initialDark = nightMask == Configuration.UI_MODE_NIGHT_YES
        val initialBg = if (initialDark) OPAQUE_BG_DARK else OPAQUE_BG_LIGHT
        window.decorView.setBackgroundColor(initialBg)

        webView = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            // Keep WebView opaque so Android SurfaceFlinger uses the fast HWC non-alpha path
            // and never flashes white/black on cold start.
            setBackgroundColor(initialBg)
            overScrollMode = WebView.OVER_SCROLL_NEVER
        }

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }

        ipcClient = VpnIpcClient(
            context = applicationContext,
            onRpcMessage = { rawJson ->
                if (::bridge.isInitialized) {
                    bridge.onRpcMessageFromVpn(rawJson)
                }
            },
            onVpnState = { stateJson ->
                if (::bridge.isInitialized) {
                    bridge.onVpnStateFromVpn(stateJson)
                }
            },
            onCoreReady = { ready, _, reconnected, generation ->
                if (ready) {
                    maybeEvaluateAutoConnect()
                    if (reconnected && ::bridge.isInitialized) {
                        bridge.onIpcReconnected(generation)
                    }
                }
            },
        )
        app.activeUiIpcClient = ipcClient

        bridge = PrismeConcordBridge(this, webView, ipcClient, this)
        webView.addJavascriptInterface(bridge, "PrismeConcordBridge")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val url = request.url
                if (url.scheme == "https" && url.host == APP_DOMAIN) {
                    return false
                }
                if (url.scheme == "https" || url.scheme == "http") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                bridge.resetWebRpcSession()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                bridge.pushCurrentStateAndInsets()
            }
        }

        setContentView(webView)
        setupInsetsListener()
        ipcClient.start()

        applySystemBarStyle(isDark = initialDark)

        webView.loadUrl(APP_ENTRY_URL)

        if (intent?.getBooleanExtra(EXTRA_AUTO_START_VPN, false) == true) {
            requestStartVpnWithPermission()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getBooleanExtra(EXTRA_AUTO_START_VPN, false)) {
            requestStartVpnWithPermission()
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        ViewCompat.requestApplyInsets(webView)
    }

    override fun onDestroy() {
        val app = applicationContext as PrismeApp
        if (app.activeUiIpcClient === ipcClient) {
            app.activeUiIpcClient = null
        }
        bridge.destroy()
        ipcClient.close()
        webView.removeJavascriptInterface("PrismeConcordBridge")
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    private fun maybeEvaluateAutoConnect() {
        if (autoConnectEvaluated) return
        autoConnectEvaluated = true
        lifecycleScope.launch(Dispatchers.IO) {
            val status = runCatching { ipcClient.callCtl("getStatus", timeoutMs = 4_000L) }.getOrNull()
                ?: return@launch
            val state = status.optJSONObject("vpn")?.optNullableString("state") ?: "OFF"
            val hasProfile = status.optNullableString("activeProfileId") != null
            if (state != "OFF" || !hasProfile) return@launch

            val settings = runCatching {
                ipcClient.callCtl("getVpnSettings", timeoutMs = 4_000L).optJSONObject("settings")
            }.getOrNull() ?: return@launch
            if (!settings.optBoolean("autoConnect", false)) return@launch

            if (VpnService.prepare(applicationContext) == null) {
                PrismeVpnService.requestStart(applicationContext)
            }
        }
    }

    private fun setupInsetsListener() {
        ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            val topDp = (bars.top / density).roundToInt()
            val bottomDp = (bars.bottom / density).roundToInt()
            bridge.pushInsetsToJs(topDp, bottomDp)
            insets
        }
        ViewCompat.requestApplyInsets(webView)
    }

    override fun requestStartVpnWithPermission() {
        if (vpnPrepareInFlight) return
        val currentState = ipcClient.cachedVpnState.get().optNullableString("state") ?: "OFF"
        if (currentState == "STARTING" || currentState == "CONNECTED") {
            return
        }
        vpnPrepareInFlight = true

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !notificationPermissionRequested) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionRequested = true
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }

        proceedWithVpnPrepare()
    }

    private fun proceedWithVpnPrepare() {
        val prepareIntent = VpnService.prepare(this)
        if (prepareIntent != null) {
            vpnPermissionLauncher.launch(prepareIntent)
        } else {
            vpnPrepareInFlight = false
            PrismeVpnService.requestStart(applicationContext)
        }
    }

    override fun requestPickProfileFile(reqId: String) {
        pendingProfilePickReqId = reqId
        pickProfileLauncher.launch(arrayOf("*/*"))
    }

    override fun requestPickPackZip(reqId: String) {
        pendingPackPickReqId = reqId
        pickPackLauncher.launch(arrayOf("application/zip", "application/x-zip-compressed", "*/*"))
    }

    override fun applySystemBarStyle(isDark: Boolean) {
        val bgColor = if (isDark) OPAQUE_BG_DARK else OPAQUE_BG_LIGHT
        window.decorView.setBackgroundColor(bgColor)
        if (::webView.isInitialized) {
            webView.setBackgroundColor(bgColor)
        }
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    override fun openSystemIntent(intent: Intent): Boolean {
        return runCatching {
            startActivity(intent)
            true
        }.getOrDefault(false)
    }

    private fun queryDisplayName(uri: Uri): String? {
        return runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            }
        }.getOrNull()
    }

    private fun readContentUriBytes(uri: Uri, maxBytes: Long): ByteArray {
        val input = contentResolver.openInputStream(uri)
            ?: throw IllegalArgumentException("Unable to read selected file")
        return input.use { stream ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0L
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                total += n
                if (total > maxBytes) {
                    throw IllegalArgumentException("Selected profile exceeds 16 MiB limit")
                }
                out.write(buf, 0, n)
            }
            out.toByteArray()
        }
    }

    private inner class WwwAssetsPathHandler : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val clean = path.trimStart('/')
            if (clean.contains("..") || clean.contains('\\')) {
                return null
            }
            val assetPath = if (clean.isEmpty()) "www/index.html" else "www/$clean"
            return try {
                val stream = assets.open(assetPath)
                WebResourceResponse(mimeTypeFor(assetPath), charsetFor(assetPath), stream)
            } catch (_: Throwable) {
                if (!clean.contains('.')) {
                    runCatching {
                        val indexStream = assets.open("www/index.html")
                        WebResourceResponse("text/html", "UTF-8", indexStream)
                    }.getOrNull()
                } else {
                    null
                }
            }
        }
    }

    private class PacksPathHandler(
        private val packsRoot: File,
    ) : WebViewAssetLoader.PathHandler {
        private val canonicalRootPrefix: String = packsRoot.canonicalPath + File.separator

        override fun handle(path: String): WebResourceResponse? {
            val clean = path.trimStart('/')
            if (clean.isEmpty() || clean.contains("..") || clean.contains('\\') || clean.contains('\u0000')) {
                return null
            }
            val target = File(packsRoot, clean)
            val canonical = runCatching { target.canonicalFile }.getOrNull() ?: return null
            if (!canonical.path.startsWith(canonicalRootPrefix) || !canonical.isFile) {
                return null
            }
            return try {
                WebResourceResponse(
                    mimeTypeFor(canonical.name),
                    charsetFor(canonical.name),
                    200,
                    "OK",
                    mapOf(
                        "Cache-Control" to "no-store",
                        "Content-Security-Policy" to "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                        "X-Content-Type-Options" to "nosniff",
                    ),
                    FileInputStream(canonical),
                )
            } catch (t: Throwable) {
                Log.w(TAG, "Failed to serve pack file $clean: ${t.message}")
                null
            }
        }
    }

    private inner class AppIconPathHandler : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val raw = path.trimStart('/').substringBefore('/')
            val pkg = runCatching { URLDecoder.decode(raw, "UTF-8") }.getOrNull()?.trim() ?: return null
            if (!SAFE_PACKAGE_REGEX.matches(pkg)) return null

            val pngBytes = iconCache.get(pkg) ?: renderAppIconPng(pkg)?.also { iconCache.put(pkg, it) }
                ?: return null
            return WebResourceResponse("image/png", null, ByteArrayInputStream(pngBytes))
        }

        private fun renderAppIconPng(pkg: String): ByteArray? {
            return try {
                val drawable = packageManager.getApplicationIcon(pkg)
                val size = 96
                val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
                try {
                    val canvas = Canvas(bitmap)
                    drawable.setBounds(0, 0, size, size)
                    drawable.draw(canvas)
                    val out = ByteArrayOutputStream()
                    bitmap.compress(Bitmap.CompressFormat.PNG, 90, out)
                    out.toByteArray()
                } finally {
                    bitmap.recycle()
                }
            } catch (_: Throwable) {
                null
            }
        }
    }

    companion object {
        private const val TAG = "MainActivity"
        private const val APP_DOMAIN = "localhost"
        private const val APP_ENTRY_URL = "https://localhost/index.html"
        private const val MAX_PROFILE_IMPORT_BYTES = 16L * 1024L * 1024L
        private const val OPAQUE_BG_LIGHT = 0xFFF4EFE6.toInt()
        private const val OPAQUE_BG_DARK = 0xFF0B0E14.toInt()
        const val EXTRA_AUTO_START_VPN = "dev.prisme.concord.extra.AUTO_START_VPN"
        private val SAFE_PACKAGE_REGEX = Regex("^[a-zA-Z0-9._-]+$")

        private fun mimeTypeFor(path: String): String {
            return when (path.substringAfterLast('.', "").lowercase(Locale.US)) {
                "html", "htm" -> "text/html"
                "js", "mjs" -> "application/javascript"
                "css" -> "text/css"
                "json" -> "application/json"
                "svg" -> "image/svg+xml"
                "webp" -> "image/webp"
                "avif" -> "image/avif"
                "png" -> "image/png"
                "jpg", "jpeg" -> "image/jpeg"
                "woff2" -> "font/woff2"
                "woff" -> "font/woff"
                "wasm" -> "application/wasm"
                "txt", "yaml", "yml" -> "text/plain"
                else -> "application/octet-stream"
            }
        }

        private fun charsetFor(path: String): String? {
            return when (path.substringAfterLast('.', "").lowercase(Locale.US)) {
                "html", "htm", "js", "mjs", "css", "json", "svg", "txt", "yaml", "yml" -> "UTF-8"
                else -> null
            }
        }
    }
}
