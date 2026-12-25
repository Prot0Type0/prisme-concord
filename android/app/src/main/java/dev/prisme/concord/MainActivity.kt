package dev.prisme.concord

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ComponentCallbacks2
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
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.collection.LruCache
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.URI
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToInt

class MainActivity : AppCompatActivity(), PrismeConcordBridge.HostActions {

    private lateinit var webView: WebView
    private lateinit var ipcClient: VpnIpcClient
    private lateinit var bridge: PrismeConcordBridge
    private lateinit var assetLoader: WebViewAssetLoader

    internal enum class ActiveSafPicker {
        NONE,
        PROFILE,
        PACK,
        PREFS,
        WEB_CHOOSER,
    }

    internal data class SavedLifecycleState(
        val pendingProfilePickReqId: String? = null,
        val pendingPackPickReqId: String? = null,
        val pendingPrefsPickReqId: String? = null,
        val safPickerInFlight: Boolean = false,
        val activeSafPicker: ActiveSafPicker = ActiveSafPicker.NONE,
        val vpnPrepareInFlight: Boolean = false,
        val notificationPermissionRequested: Boolean = false,
        val autoConnectEvaluated: Boolean = false,
    )

    internal enum class AutoConnectDecision {
        DEFER_RETRY,
        MARK_EVALUATED_NO_START,
        START_VPN,
    }

    private val iconCache = createIconCache()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingProfilePickReqId: String? = null
    private var pendingPackPickReqId: String? = null
    private var pendingPrefsPickReqId: String? = null
    private var pendingWebFileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var safPickerInFlight: Boolean = false
    private var activeSafPicker: ActiveSafPicker = ActiveSafPicker.NONE
    private var vpnPrepareInFlight: Boolean = false
    private var notificationPermissionRequested: Boolean = false
    private var autoConnectEvaluated: Boolean = false
    private var autoConnectInFlight: Boolean = false
    private var webViewPageLoaded: Boolean = false
    private var pendingWebViewReloadOnStart: Boolean = false
    private var backEvalInFlight: Boolean = false
    private var backEvalGeneration: Long = 0L
    private var backTimeoutRunnable: Runnable? = null
    private var lastAppliedIsDark: Boolean? = null
    private var stopPauseGeneration: Long = 0L
    private var deferredWebViewPauseRunnable: Runnable? = null
    private var pendingStopPauseActive: Boolean = false

    @Volatile
    private var isActivityStarted: Boolean = false

    @Volatile
    private var isActivityResumed: Boolean = false

    private fun cancelPendingBackEvaluation() {
        backTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        backTimeoutRunnable = null
        backEvalInFlight = false
        backEvalGeneration++
    }

    private fun cancelDeferredWebViewPause() {
        deferredWebViewPauseRunnable?.let { mainHandler.removeCallbacks(it) }
        deferredWebViewPauseRunnable = null
        pendingStopPauseActive = false
        stopPauseGeneration++
    }

    private fun finishDeferredStopPause(expectedGen: Long) {
        if (
            !shouldExecuteDeferredPause(
                pending = pendingStopPauseActive,
                activeGen = stopPauseGeneration,
                expectedGen = expectedGen,
                isStarted = isActivityStarted,
                isResumed = isActivityResumed,
            )
        ) {
            if (stopPauseGeneration == expectedGen) {
                deferredWebViewPauseRunnable?.let { mainHandler.removeCallbacks(it) }
                deferredWebViewPauseRunnable = null
                pendingStopPauseActive = false
            }
            return
        }
        deferredWebViewPauseRunnable?.let { mainHandler.removeCallbacks(it) }
        deferredWebViewPauseRunnable = null
        pendingStopPauseActive = false
        if (isFinishing || isDestroyed || !::webView.isInitialized) {
            return
        }
        runCatching { webView.onPause() }
        runCatching { webView.clearCache(false) }
        runCatching { webView.visibility = View.INVISIBLE }
        if (::ipcClient.isInitialized) {
            ipcClient.pauseForBackground()
        }
    }

    private val backPressedCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            if (!::webView.isInitialized || !webViewPageLoaded) {
                cancelPendingBackEvaluation()
                delegateSystemBack()
                return
            }
            if (backEvalInFlight) {
                return
            }
            val targetView = webView
            val gen = ++backEvalGeneration
            backEvalInFlight = true

            val timeoutRunnable = Runnable {
                if (!backEvalInFlight || backEvalGeneration != gen) return@Runnable
                backTimeoutRunnable = null
                backEvalInFlight = false
                backEvalGeneration++
                if (!isFinishing && !isDestroyed && isActivityResumed && targetView === webView) {
                    Log.w(TAG, "WebView back handler timed out after ${BACK_EVAL_TIMEOUT_MS}ms; delegating system back")
                    delegateSystemBack()
                }
            }
            backTimeoutRunnable = timeoutRunnable
            mainHandler.postDelayed(timeoutRunnable, BACK_EVAL_TIMEOUT_MS)

            try {
                targetView.evaluateJavascript(
                    "(function(){return typeof window.__prismeHandleBack==='function'?Boolean(window.__prismeHandleBack()):false;})();",
                ) { rawResult: String? ->
                    if (!backEvalInFlight || backEvalGeneration != gen) return@evaluateJavascript
                    backTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                    backTimeoutRunnable = null
                    backEvalInFlight = false
                    if (isFinishing || isDestroyed || !isActivityResumed || targetView !== webView) {
                        return@evaluateJavascript
                    }
                    if (rawResult?.trim() != "true") {
                        delegateSystemBack()
                    }
                }
            } catch (_: Throwable) {
                if (backEvalGeneration == gen) {
                    cancelPendingBackEvaluation()
                    if (!isFinishing && !isDestroyed && isActivityResumed) {
                        delegateSystemBack()
                    }
                }
            }
        }
    }

    private fun delegateSystemBack() {
        backPressedCallback.isEnabled = false
        try {
            onBackPressedDispatcher.onBackPressed()
        } finally {
            if (!isFinishing && !isDestroyed) {
                backPressedCallback.isEnabled = true
            }
        }
    }

    private val vpnPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        vpnPrepareInFlight = false
        if (result.resultCode == Activity.RESULT_OK) {
            startVpnServiceSafely()
        } else {
            lifecycleScope.launch(Dispatchers.IO) {
                runCatchingNonCancellation { ipcClient.callCtl("reportPermissionDenied", timeoutMs = 3_000L) }
            }
            val prev = ipcClient.cachedVpnState.get()
            val prevState = prev.optNullableString("state") ?: "OFF"
            if (prevState == "OFF" || prevState == "ERROR") {
                val denied = JSONObject(prev.toString())
                    .put("state", "OFF")
                    .put("error", "VPN permission was denied")
                    .put("uptimeSec", 0)
                ipcClient.cachedVpnState.set(denied)
                bridge.onVpnStateFromVpn(denied)
            }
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
        if (activeSafPicker == ActiveSafPicker.PROFILE) {
            safPickerInFlight = false
            activeSafPicker = ActiveSafPicker.NONE
        }
        val reqId = pendingProfilePickReqId
        pendingProfilePickReqId = null
        if (reqId == null) return@registerForActivityResult
        if (uri == null) {
            bridge.completeAsyncCallback(reqId, true, JSONObject().put("cancelled", true))
            return@registerForActivityResult
        }
        val displayName = queryDisplayName(uri)
        lifecycleScope.launch(Dispatchers.IO) {
            var stagedFile: File? = null
            var ipcDispatched = false
            try {
                stagedFile = stageContentUriToCache(uri, MAX_PROFILE_IMPORT_BYTES)
                val cleanName = displayName
                    ?.substringBeforeLast('.')
                    ?.trim()
                    ?.ifEmpty { null }
                    ?: "Imported Profile"
                if (ipcClient.isClosed() || ipcClient.isPaused() || !ipcClient.awaitConnected(3_500L)) {
                    throw IllegalStateException("Unable to connect to :vpn IPC service")
                }
                ipcDispatched = true
                val res = ipcClient.callCtl(
                    "importProfileStaged",
                    JSONObject()
                        .put("name", cleanName)
                        .put("stagedFileName", stagedFile.name)
                        .put("sourceType", "file"),
                    timeoutMs = 20_000L,
                )
                bridge.invalidateProfilesCache()
                bridge.completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                // Delete immediately when the IPC command was never sent to :vpn; once written,
                // :vpn owns stagedFile cleanup (with 10-minute orphan sweeps as backup).
                val neverSent = !ipcDispatched || t.message in PRE_SEND_IPC_ERRORS
                if (neverSent) {
                    runCatching { stagedFile?.delete() }
                } else {
                    bridge.invalidateProfilesCache()
                }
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
        if (activeSafPicker == ActiveSafPicker.PACK) {
            safPickerInFlight = false
            activeSafPicker = ActiveSafPicker.NONE
        }
        val reqId = pendingPackPickReqId
        pendingPackPickReqId = null
        if (reqId == null) return@registerForActivityResult
        if (uri == null) {
            bridge.completeAsyncCallback(reqId, true, JSONObject().put("cancelled", true))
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

    private val pickPrefsJsonLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (activeSafPicker == ActiveSafPicker.PREFS) {
            safPickerInFlight = false
            activeSafPicker = ActiveSafPicker.NONE
        }
        val reqId = pendingPrefsPickReqId
        pendingPrefsPickReqId = null
        if (reqId == null) return@registerForActivityResult
        if (uri == null) {
            bridge.completeAsyncCallback(reqId, true, JSONObject().put("cancelled", true))
            return@registerForActivityResult
        }
        val displayName = queryDisplayName(uri)
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val jsonText = readContentUriUtf8(uri, MAX_PREFS_IMPORT_BYTES)
                val payload = JSONObject()
                    .put("jsonText", jsonText)
                    .apply {
                        if (!displayName.isNullOrBlank()) {
                            put("displayName", displayName)
                        }
                    }
                bridge.completeAsyncCallback(reqId, true, payload)
            } catch (t: Throwable) {
                bridge.completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to read preferences JSON"),
                )
            }
        }
    }

    private val webFileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (activeSafPicker == ActiveSafPicker.WEB_CHOOSER) {
            safPickerInFlight = false
            activeSafPicker = ActiveSafPicker.NONE
        }
        val callback = pendingWebFileChooserCallback
        pendingWebFileChooserCallback = null
        callback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)

        if (savedInstanceState != null) {
            val restored = sanitizeRestoredLifecycleState(
                SavedLifecycleState(
                    pendingProfilePickReqId = savedInstanceState.getString(STATE_PENDING_PROFILE_PICK_REQ_ID),
                    pendingPackPickReqId = savedInstanceState.getString(STATE_PENDING_PACK_PICK_REQ_ID),
                    pendingPrefsPickReqId = savedInstanceState.getString(STATE_PENDING_PREFS_PICK_REQ_ID),
                    safPickerInFlight = savedInstanceState.getBoolean(STATE_SAF_PICKER_IN_FLIGHT, false),
                    activeSafPicker = runCatching {
                        ActiveSafPicker.valueOf(
                            savedInstanceState.getString(STATE_ACTIVE_SAF_PICKER, ActiveSafPicker.NONE.name),
                        )
                    }.getOrDefault(ActiveSafPicker.NONE),
                    vpnPrepareInFlight = savedInstanceState.getBoolean(STATE_VPN_PREPARE_IN_FLIGHT, false),
                    notificationPermissionRequested = savedInstanceState.getBoolean(
                        STATE_NOTIFICATION_PERMISSION_REQUESTED,
                        false,
                    ),
                    autoConnectEvaluated = savedInstanceState.getBoolean(STATE_AUTO_CONNECT_EVALUATED, false),
                ),
            )
            pendingProfilePickReqId = restored.pendingProfilePickReqId
            pendingPackPickReqId = restored.pendingPackPickReqId
            pendingPrefsPickReqId = restored.pendingPrefsPickReqId
            safPickerInFlight = restored.safPickerInFlight
            activeSafPicker = restored.activeSafPicker
            vpnPrepareInFlight = restored.vpnPrepareInFlight
            notificationPermissionRequested = restored.notificationPermissionRequested
            autoConnectEvaluated = restored.autoConnectEvaluated
        }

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

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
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
                    if (::bridge.isInitialized && (reconnected || !bridge.wasInitialReadyObserved())) {
                        bridge.onIpcReconnected(generation)
                    }
                }
            },
        )
        app.activeUiIpcClient = ipcClient

        webView = createConfiguredWebView(initialBg)
        bridge = PrismeConcordBridge(this, webView, ipcClient, this)
        webView.addJavascriptInterface(bridge, "PrismeConcordBridge")

        setContentView(webView)
        setupInsetsListener()
        onBackPressedDispatcher.addCallback(this, backPressedCallback)
        ipcClient.start()

        applySystemBarStyle(isDark = initialDark)

        val launchedFromHistory = ((intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
        val isFreshLaunch = savedInstanceState == null && !launchedFromHistory
        handleIncomingIntent(
            incoming = intent,
            allowAutoStart = isFreshLaunch,
            allowDeepLink = isFreshLaunch,
        )
        webView.loadUrl(APP_ENTRY_URL)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createConfiguredWebView(initialBg: Int): WebView {
        val view = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            // Keep WebView opaque so Android SurfaceFlinger uses the fast HWC non-alpha path
            // and never flashes white/black on cold start.
            setBackgroundColor(initialBg)
            overScrollMode = WebView.OVER_SCROLL_NEVER
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
        }

        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WEBVIEW_CACHE_MODE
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

        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                if (filePathCallback == null) return false
                if (safPickerInFlight) {
                    filePathCallback.onReceiveValue(null)
                    return true
                }
                pendingWebFileChooserCallback?.onReceiveValue(null)
                pendingWebFileChooserCallback = filePathCallback
                safPickerInFlight = true
                activeSafPicker = ActiveSafPicker.WEB_CHOOSER
                val mimeTypes = buildFileChooserMimeTypes(fileChooserParams?.acceptTypes)
                return try {
                    webFileChooserLauncher.launch(mimeTypes)
                    true
                } catch (t: Throwable) {
                    Log.w(TAG, "WebView file chooser launch failed: ${t.message}")
                    safPickerInFlight = false
                    activeSafPicker = ActiveSafPicker.NONE
                    pendingWebFileChooserCallback = null
                    filePathCallback.onReceiveValue(null)
                    true
                }
            }
        }
        view.webViewClient = object : WebViewClient() {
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
                val safeUrl = ExternalUrlValidator.normalizeAllowedUrl(url.toString())
                if (safeUrl != null) {
                    runCatching {
                        val extIntent = Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl)).apply {
                            addCategory(Intent.CATEGORY_BROWSABLE)
                        }
                        startActivity(extIntent)
                    }
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                webViewPageLoaded = false
                cancelPendingBackEvaluation()
                if (::bridge.isInitialized) {
                    bridge.resetWebRpcSession()
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                webViewPageLoaded = true
                if (::bridge.isInitialized) {
                    bridge.onWebPageFinished()
                    bridge.pushCurrentStateAndInsets()
                    bridge.flushPendingUiIntents()
                    if (ipcClient.cachedRpcReady) {
                        bridge.onIpcReconnected(ipcClient.lastReadyGeneration)
                    }
                }
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail,
            ): Boolean {
                Log.e(
                    TAG,
                    "WebView render process gone (didCrash=${detail.didCrash()}, priority=${detail.rendererPriorityAtExit()}); recovering",
                )
                if (!::webView.isInitialized || view !== webView) {
                    return true
                }
                webViewPageLoaded = false
                cancelPendingBackEvaluation()
                cancelDeferredWebViewPause()
                runCatching { pendingWebFileChooserCallback?.onReceiveValue(null) }
                pendingWebFileChooserCallback = null
                pendingProfilePickReqId = null
                pendingPackPickReqId = null
                pendingPrefsPickReqId = null
                safPickerInFlight = false
                activeSafPicker = ActiveSafPicker.NONE
                runCatching { view.removeJavascriptInterface("PrismeConcordBridge") }
                runCatching { (view.parent as? ViewGroup)?.removeView(view) }
                runCatching { view.destroy() }
                if (!isFinishing && !isDestroyed) {
                    val nightMask = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
                    val dark = lastAppliedIsDark ?: (nightMask == Configuration.UI_MODE_NIGHT_YES)
                    val bg = if (dark) OPAQUE_BG_DARK else OPAQUE_BG_LIGHT
                    val recovered = createConfiguredWebView(bg)
                    webView = recovered
                    if (::bridge.isInitialized) {
                        bridge.attachWebView(recovered)
                        recovered.addJavascriptInterface(bridge, "PrismeConcordBridge")
                    }
                    setContentView(recovered)
                    setupInsetsListener()
                    dispatchRenderProcessGoneRecovery(
                        isForeground = isActivityStarted,
                        setPendingReload = { pendingWebViewReloadOnStart = it },
                        loadUrl = { recovered.loadUrl(APP_ENTRY_URL) },
                        pauseWebView = {
                            recovered.onPause()
                            recovered.visibility = View.INVISIBLE
                        },
                    )
                } else {
                    pendingWebViewReloadOnStart = false
                }
                return true
            }
        }
        return view
    }

    private fun handleIncomingIntent(
        incoming: Intent?,
        allowAutoStart: Boolean,
        allowDeepLink: Boolean,
    ) {
        if (incoming == null) return
        val openTab = incoming.getStringExtra(EXTRA_OPEN_TAB)?.trim()?.lowercase(Locale.US).orEmpty()
        if (openTab.isNotEmpty()) {
            incoming.removeExtra(EXTRA_OPEN_TAB)
            if (allowDeepLink && openTab in VALID_OPEN_TABS && ::bridge.isInitialized) {
                bridge.deliverOrQueueOpenTab(openTab)
            }
        }
        val dataUri = incoming.data
        if (allowDeepLink && incoming.action == Intent.ACTION_VIEW && dataUri != null) {
            val parsed = parseInstallConfigDeepLink(dataUri.toString())
            incoming.data = null
            if (parsed != null && ::bridge.isInitialized) {
                // Never auto-import deep links; forward to UI for explicit user confirmation.
                bridge.deliverOrQueueDeepLink(parsed.url, parsed.name)
            }
        }
        if (allowAutoStart && incoming.getBooleanExtra(EXTRA_AUTO_START_VPN, false)) {
            incoming.removeExtra(EXTRA_AUTO_START_VPN)
            requestStartVpnWithPermission()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val launchedFromHistory = (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
        handleIncomingIntent(
            incoming = intent,
            allowAutoStart = !launchedFromHistory,
            allowDeepLink = !launchedFromHistory,
        )
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_PENDING_PROFILE_PICK_REQ_ID, pendingProfilePickReqId)
        outState.putString(STATE_PENDING_PACK_PICK_REQ_ID, pendingPackPickReqId)
        outState.putString(STATE_PENDING_PREFS_PICK_REQ_ID, pendingPrefsPickReqId)
        outState.putBoolean(STATE_SAF_PICKER_IN_FLIGHT, safPickerInFlight)
        outState.putString(STATE_ACTIVE_SAF_PICKER, activeSafPicker.name)
        outState.putBoolean(STATE_VPN_PREPARE_IN_FLIGHT, vpnPrepareInFlight)
        outState.putBoolean(STATE_NOTIFICATION_PERMISSION_REQUESTED, notificationPermissionRequested)
        outState.putBoolean(STATE_AUTO_CONNECT_EVALUATED, autoConnectEvaluated)
    }

    override fun onStart() {
        isActivityStarted = true
        cancelDeferredWebViewPause()
        if (::webView.isInitialized && !isFinishing && !isDestroyed) {
            if (webView.visibility != View.VISIBLE) {
                webView.visibility = View.VISIBLE
            }
            ViewCompat.requestApplyInsets(webView)
        }
        // Resume IPC before super.onStart() so ActivityResult callbacks (OpenDocument / VpnService)
        // dispatched during ON_START immediately see an unpaused IPC client.
        if (::ipcClient.isInitialized) {
            ipcClient.resumeFromBackground()
        }
        super.onStart()
        val reloaded = dispatchDeferredStartReload(
            pendingReload = pendingWebViewReloadOnStart,
            canLoadWebView = ::webView.isInitialized && !isFinishing && !isDestroyed,
            clearPending = { pendingWebViewReloadOnStart = false },
            loadUrl = { webView.loadUrl(APP_ENTRY_URL) },
        )
        if (::webView.isInitialized && !isFinishing && !isDestroyed) {
            runCatching { webView.onResume() }
            if (!reloaded && shouldDispatchJsMemoryTrim(webViewPageLoaded, pendingWebViewReloadOnStart)) {
                runCatching { webView.evaluateJavascript(buildAppResumeJs(), null) }
            }
        }
    }

    override fun onResume() {
        isActivityStarted = true
        isActivityResumed = true
        cancelDeferredWebViewPause()
        if (::webView.isInitialized && !isFinishing && !isDestroyed && webView.visibility != View.VISIBLE) {
            webView.visibility = View.VISIBLE
        }
        super.onResume()
        dispatchResumeSequence(
            pendingReload = pendingWebViewReloadOnStart,
            canUseWebView = ::webView.isInitialized && !isFinishing && !isDestroyed,
            clearPending = { pendingWebViewReloadOnStart = false },
            loadUrl = { webView.loadUrl(APP_ENTRY_URL) },
            resumeWebView = {
                webView.onResume()
                if (shouldDispatchJsMemoryTrim(webViewPageLoaded, pendingWebViewReloadOnStart)) {
                    runCatching { webView.evaluateJavascript(buildAppResumeJs(), null) }
                }
            },
        )
        if (!autoConnectEvaluated && ::ipcClient.isInitialized && ipcClient.cachedRpcReady) {
            maybeEvaluateAutoConnect()
        }
    }

    override fun onPause() {
        // Keep WebView running and isActivityStarted=true during transient foreground dialogs /
        // split-screen focus loss so RenderProcess recovery still reloads visible panes and
        // onStop() can flush window.__prismeMemoryTrim(20) before pausing the renderer.
        isActivityResumed = false
        cancelPendingBackEvaluation()
        super.onPause()
    }

    override fun onStop() {
        isActivityResumed = false
        isActivityStarted = false
        cancelPendingBackEvaluation()
        cancelDeferredWebViewPause()
        val canDispatchJs =
            ::webView.isInitialized &&
                !isFinishing &&
                !isDestroyed &&
                shouldDispatchJsMemoryTrim(webViewPageLoaded, pendingWebViewReloadOnStart)
        val expectedStopGen = if (canDispatchJs) {
            pendingStopPauseActive = true
            ++stopPauseGeneration
        } else {
            -1L
        }
        dispatchStopTrim(
            isChangingConfigurations = isChangingConfigurations,
            evictIcons = {
                iconCache.evictAll()
                if (::bridge.isInitialized) bridge.clearAppLabelCache()
            },
            dispatchJsMemoryTrim = {
                if (canDispatchJs) {
                    webView.evaluateJavascript(
                        buildMemoryTrimJs(STOP_MEMORY_TRIM_LEVEL),
                    ) {
                        // Allow React passive useEffect([appHidden]) one frame to flush draft saves
                        // into the bridge before pausing WebView and :vpn IPC.
                        mainHandler.postDelayed({ finishDeferredStopPause(expectedStopGen) }, 16L)
                    }
                }
            },
            pauseWebView = {
                if (canDispatchJs) {
                    val runnable = Runnable { finishDeferredStopPause(expectedStopGen) }
                    deferredWebViewPauseRunnable = runnable
                    mainHandler.postDelayed(runnable, DEFERRED_WEBVIEW_PAUSE_TIMEOUT_MS)
                } else if (::webView.isInitialized && !isFinishing && !isDestroyed) {
                    webView.onPause()
                    webView.visibility = View.INVISIBLE
                }
            },
            clearWebViewRamCache = {
                if (!canDispatchJs && ::webView.isInitialized && !isFinishing && !isDestroyed) {
                    webView.clearCache(false)
                }
            },
            pauseIpc = {
                if (!canDispatchJs && ::ipcClient.isInitialized) {
                    ipcClient.pauseForBackground()
                }
            },
        )
        if (isChangingConfigurations && expectedStopGen >= 0L) {
            cancelDeferredWebViewPause()
        }
        super.onStop()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::webView.isInitialized && !isFinishing && !isDestroyed) {
            ViewCompat.requestApplyInsets(webView)
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (!shouldTrimUiMemory(level)) return
        val trimWebView = Runnable {
            val effectiveLevel = resolveUiTrimLevel(level, isActivityStarted) ?: return@Runnable
            iconCache.evictAll()
            if (::bridge.isInitialized) bridge.clearAppLabelCache()
            if (isFinishing || isDestroyed || !::webView.isInitialized) return@Runnable
            runCatching { webView.clearCache(false) }
            if (shouldDispatchJsMemoryTrim(webViewPageLoaded, pendingWebViewReloadOnStart)) {
                runCatching {
                    webView.evaluateJavascript(buildMemoryTrimJs(effectiveLevel), null)
                }
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            trimWebView.run()
        } else {
            mainHandler.post(trimWebView)
        }
    }

    override fun onDestroy() {
        pendingWebViewReloadOnStart = false
        cancelPendingBackEvaluation()
        cancelDeferredWebViewPause()
        iconCache.evictAll()
        runCatching { pendingWebFileChooserCallback?.onReceiveValue(null) }
        pendingWebFileChooserCallback = null
        pendingProfilePickReqId = null
        pendingPackPickReqId = null
        pendingPrefsPickReqId = null
        safPickerInFlight = false
        activeSafPicker = ActiveSafPicker.NONE
        val app = applicationContext as PrismeApp
        if (::ipcClient.isInitialized && app.activeUiIpcClient === ipcClient) {
            app.activeUiIpcClient = null
        }
        if (::bridge.isInitialized) {
            bridge.destroy()
        }
        if (::ipcClient.isInitialized) {
            ipcClient.close()
        }
        if (::webView.isInitialized) {
            runCatching { webView.removeJavascriptInterface("PrismeConcordBridge") }
            runCatching { (webView.parent as? ViewGroup)?.removeView(webView) }
            runCatching { webView.destroy() }
        }
        super.onDestroy()
    }

    private fun maybeEvaluateAutoConnect() {
        lifecycleScope.launch(Dispatchers.Main.immediate) {
            if (autoConnectEvaluated || autoConnectInFlight || vpnPrepareInFlight || !isActivityResumed) {
                return@launch
            }
            autoConnectInFlight = true
            try {
                val check = withContext(Dispatchers.IO) {
                    val status = runCatchingNonCancellation { ipcClient.callCtl("getStatus", timeoutMs = 4_000L) }.getOrNull()
                        ?: return@withContext null
                    val settings = runCatchingNonCancellation {
                        ipcClient.callCtl("getVpnSettings", timeoutMs = 4_000L).optJSONObject("settings")
                    }.getOrNull() ?: return@withContext null
                    status to settings
                } ?: return@launch

                val (status, settings) = check
                val decision = decideAutoConnectEvaluation(
                    alreadyEvaluated = autoConnectEvaluated,
                    isActivityResumed = isActivityResumed && !isFinishing && !isDestroyed,
                    vpnPrepareInFlight = vpnPrepareInFlight,
                    vpnState = status.optJSONObject("vpn")?.optNullableString("state") ?: "OFF",
                    hasActiveProfile = status.optNullableString("activeProfileId") != null,
                    autoConnectEnabled = settings.optBoolean("autoConnect", false),
                )
                when (decision) {
                    AutoConnectDecision.DEFER_RETRY -> return@launch
                    AutoConnectDecision.MARK_EVALUATED_NO_START -> {
                        autoConnectEvaluated = true
                        return@launch
                    }
                    AutoConnectDecision.START_VPN -> {
                        autoConnectEvaluated = true
                        if (VpnService.prepare(applicationContext) == null) {
                            startVpnServiceSafely()
                        }
                    }
                }
            } finally {
                autoConnectInFlight = false
            }
        }
    }

    private fun startVpnServiceSafely() {
        try {
            PrismeVpnService.requestStart(applicationContext)
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to start PrismeVpnService", t)
            reportUiStartFailure(t.message ?: "Unable to start VPN service")
        }
    }

    private fun reportUiStartFailure(message: String) {
        val errState = JSONObject(ipcClient.cachedVpnState.get().toString())
            .put("state", "ERROR")
            .put("error", message)
            .put("uptimeSec", 0)
        ipcClient.cachedVpnState.set(errState)
        if (::bridge.isInitialized) {
            bridge.onVpnStateFromVpn(errState)
        }
    }

    private fun setupInsetsListener() {
        ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            val topDp = (bars.top / density).roundToInt()
            val bottomDp = (bars.bottom / density).roundToInt()
            val imeBottomDp = ((ime.bottom - bars.bottom).coerceAtLeast(0) / density).roundToInt()
            bridge.pushInsetsToJs(topDp, bottomDp, imeBottomDp)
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
                try {
                    notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    return
                } catch (t: Throwable) {
                    Log.w(TAG, "Notification permission launcher failed: ${t.message}")
                }
            }
        }

        proceedWithVpnPrepare()
    }

    private fun proceedWithVpnPrepare() {
        vpnPrepareInFlight = true
        try {
            val prepareIntent = VpnService.prepare(this)
            if (prepareIntent != null) {
                vpnPermissionLauncher.launch(prepareIntent)
            } else {
                vpnPrepareInFlight = false
                startVpnServiceSafely()
            }
        } catch (t: Throwable) {
            vpnPrepareInFlight = false
            Log.e(TAG, "VPN prepare/start failed", t)
            reportUiStartFailure(t.message ?: "Unable to prepare VPN service")
        }
    }

    override fun requestPickProfileFile(reqId: String) {
        if (safPickerInFlight) {
            bridge.completeAsyncCallback(
                reqId,
                false,
                JSONObject().put("error", "File picker is already open"),
            )
            return
        }
        safPickerInFlight = true
        activeSafPicker = ActiveSafPicker.PROFILE
        pendingProfilePickReqId = reqId
        try {
            pickProfileLauncher.launch(arrayOf("*/*"))
        } catch (t: Throwable) {
            safPickerInFlight = false
            activeSafPicker = ActiveSafPicker.NONE
            pendingProfilePickReqId = null
            bridge.completeAsyncCallback(reqId, false, JSONObject().put("error", t.message ?: "Unable to open file picker"))
        }
    }

    override fun requestPickPackZip(reqId: String) {
        if (safPickerInFlight) {
            bridge.completeAsyncCallback(
                reqId,
                false,
                JSONObject().put("error", "File picker is already open"),
            )
            return
        }
        safPickerInFlight = true
        activeSafPicker = ActiveSafPicker.PACK
        pendingPackPickReqId = reqId
        try {
            pickPackLauncher.launch(arrayOf("application/zip", "application/x-zip-compressed", "*/*"))
        } catch (t: Throwable) {
            safPickerInFlight = false
            activeSafPicker = ActiveSafPicker.NONE
            pendingPackPickReqId = null
            bridge.completeAsyncCallback(reqId, false, JSONObject().put("error", t.message ?: "Unable to open pack picker"))
        }
    }

    override fun requestPickPreferencesJson(reqId: String) {
        if (safPickerInFlight) {
            bridge.completeAsyncCallback(
                reqId,
                false,
                JSONObject().put("error", "File picker is already open"),
            )
            return
        }
        safPickerInFlight = true
        activeSafPicker = ActiveSafPicker.PREFS
        pendingPrefsPickReqId = reqId
        try {
            pickPrefsJsonLauncher.launch(arrayOf("application/json", "text/plain", "*/*"))
        } catch (t: Throwable) {
            safPickerInFlight = false
            activeSafPicker = ActiveSafPicker.NONE
            pendingPrefsPickReqId = null
            bridge.completeAsyncCallback(reqId, false, JSONObject().put("error", t.message ?: "Unable to open JSON file picker"))
        }
    }

    override fun applySystemBarStyle(isDark: Boolean) {
        lastAppliedIsDark = isDark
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

    override fun isForeground(): Boolean {
        return isActivityResumed
    }

    private fun queryDisplayName(uri: Uri): String? {
        return runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            }
        }.getOrNull()
    }

    private fun readContentUriUtf8(uri: Uri, maxBytes: Long): String {
        val input = contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Unable to open selected file")
        val out = ByteArrayOutputStream()
        input.use { stream ->
            val buf = ByteArray(16 * 1024)
            var total = 0L
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                total += n
                if (total > maxBytes) {
                    throw IllegalArgumentException("Selected file exceeds ${maxBytes / (1024 * 1024)} MiB limit")
                }
                out.write(buf, 0, n)
            }
        }
        val text = out.toString(Charsets.UTF_8.name()).removePrefix("\uFEFF").trim()
        if (text.isEmpty()) {
            throw IllegalArgumentException("Selected JSON file is empty")
        }
        return text
    }

    private fun cleanupStaleStagedProfileFiles(excludeFileName: String? = null) {
        runCatching {
            val cutoff = System.currentTimeMillis() - STALE_STAGED_FILE_AGE_MS
            cacheDir.listFiles()?.forEach { file ->
                if (file.isFile &&
                    file.name != excludeFileName &&
                    STAGED_PROFILE_FILE_REGEX.matches(file.name) &&
                    file.lastModified() < cutoff
                ) {
                    runCatching { file.delete() }
                }
            }
        }
    }

    private fun stageContentUriToCache(uri: Uri, maxBytes: Long): File {
        val input = contentResolver.openInputStream(uri)
            ?: throw IllegalArgumentException("Unable to read selected file")
        val stagedFile = File(
            cacheDir,
            "profile_import_${UUID.randomUUID().toString().replace("-", "")}.tmp",
        )
        cleanupStaleStagedProfileFiles(excludeFileName = stagedFile.name)
        try {
            input.use { stream ->
                FileOutputStream(stagedFile).use { out ->
                    val buf = ByteArray(16 * 1024)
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
                    out.flush()
                }
            }
            return stagedFile
        } catch (t: Throwable) {
            runCatching { stagedFile.delete() }
            throw t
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
                val mimeType = mimeTypeFor(assetPath)
                val charset = charsetFor(assetPath)
                val stream = assets.open(assetPath)
                buildNoStoreWebResponse(mimeType, charset, stream)
            } catch (_: Throwable) {
                if (!clean.contains('.')) {
                    runCatching {
                        val indexStream = assets.open("www/index.html")
                        buildNoStoreWebResponse("text/html", "UTF-8", indexStream)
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
                buildNoStoreWebResponse(
                    mimeType = mimeTypeFor(canonical.name),
                    encoding = charsetFor(canonical.name),
                    data = FileInputStream(canonical),
                    extraHeaders = PACK_RESPONSE_EXTRA_HEADERS,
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
            val pkg = percentDecodeRfc3986(raw)?.trim() ?: return null
            if (!SAFE_PACKAGE_REGEX.matches(pkg)) return null

            val webpBytes = iconCache.get(pkg) ?: renderAppIconWebp(pkg)?.also { iconCache.put(pkg, it) }
                ?: return null
            return buildAppIconWebResponse(ByteArrayInputStream(webpBytes))
        }

        private fun renderAppIconWebp(pkg: String): ByteArray? {
            return try {
                val drawable = packageManager.getApplicationIcon(pkg)
                val size = APP_ICON_SIZE_PX
                val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
                try {
                    val canvas = Canvas(bitmap)
                    drawable.setBounds(0, 0, size, size)
                    drawable.draw(canvas)
                    val out = ByteArrayOutputStream()
                    val ok = bitmap.compress(iconCompressFormat(), APP_ICON_WEBP_QUALITY, out)
                    if (!ok || out.size() == 0) null else out.toByteArray()
                } finally {
                    bitmap.recycle()
                }
            } catch (_: Throwable) {
                null
            }
        }
    }

    internal data class InstallConfigDeepLink(
        val url: String,
        val name: String,
    )

    companion object {
        private const val TAG = "MainActivity"
        private const val APP_DOMAIN = "localhost"
        private const val APP_ENTRY_URL = "https://localhost/index.html"
        private const val MAX_PROFILE_IMPORT_BYTES = 16L * 1024L * 1024L
        private const val MAX_PREFS_IMPORT_BYTES = 2L * 1024L * 1024L
        private const val STALE_STAGED_FILE_AGE_MS = 10L * 60L * 1000L
        private const val BACK_EVAL_TIMEOUT_MS = 400L
        private const val MAX_DEEP_LINK_URL_CHARS = 2048
        private const val MAX_DEEP_LINK_NAME_CHARS = 80
        internal const val ICON_CACHE_MAX_BYTES = 2 * 1024 * 1024
        internal const val APP_ICON_SIZE_PX = 72
        internal const val APP_ICON_WEBP_QUALITY = 80
        internal const val APP_ICON_MIME_TYPE = "image/webp"
        internal const val WEBVIEW_CACHE_MODE = WebSettings.LOAD_NO_CACHE
        @Suppress("DEPRECATION")
        internal const val STOP_MEMORY_TRIM_LEVEL = ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN
        internal const val LOCAL_RESPONSE_STATUS_CODE = 200
        internal const val LOCAL_RESPONSE_REASON_PHRASE = "OK"
        internal val NO_STORE_RESPONSE_HEADERS: Map<String, String> = mapOf(
            "Cache-Control" to "no-store",
        )
        internal val APP_ICON_RESPONSE_HEADERS: Map<String, String> = mapOf(
            "Cache-Control" to "private, max-age=300",
        )
        internal val PACK_RESPONSE_EXTRA_HEADERS: Map<String, String> = mapOf(
            "Content-Security-Policy" to "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "X-Content-Type-Options" to "nosniff",
        )
        private const val STATE_PENDING_PROFILE_PICK_REQ_ID = "prisme.state.pendingProfilePickReqId"
        private const val STATE_PENDING_PACK_PICK_REQ_ID = "prisme.state.pendingPackPickReqId"
        private const val STATE_PENDING_PREFS_PICK_REQ_ID = "prisme.state.pendingPrefsPickReqId"
        private const val STATE_SAF_PICKER_IN_FLIGHT = "prisme.state.safPickerInFlight"
        private const val STATE_ACTIVE_SAF_PICKER = "prisme.state.activeSafPicker"
        private const val STATE_VPN_PREPARE_IN_FLIGHT = "prisme.state.vpnPrepareInFlight"
        private const val STATE_NOTIFICATION_PERMISSION_REQUESTED = "prisme.state.notificationPermissionRequested"
        private const val STATE_AUTO_CONNECT_EVALUATED = "prisme.state.autoConnectEvaluated"
        private const val OPAQUE_BG_LIGHT = 0xFFF4EFE6.toInt()
        private const val OPAQUE_BG_DARK = 0xFF0B0E14.toInt()
        const val EXTRA_AUTO_START_VPN = "dev.prisme.concord.extra.AUTO_START_VPN"
        const val EXTRA_OPEN_TAB = "dev.prisme.concord.extra.OPEN_TAB"
        private val SAFE_PACKAGE_REGEX = Regex("^[a-zA-Z0-9._-]+$")
        private val STAGED_PROFILE_FILE_REGEX = Regex("^profile_import_[a-fA-F0-9]{16,64}\\.tmp$")
        private val VALID_DEEP_LINK_SCHEMES = setOf("clash", "prisme")
        private val VALID_OPEN_TABS = setOf("overview", "proxies", "profiles", "network", "companion", "settings")
        private val PRE_SEND_IPC_ERRORS = setOf(
            "IPC client closed",
            "IPC client paused in background",
            "Unable to connect to :vpn IPC service",
            "IPC output stream unavailable",
        )

        internal fun buildNoStoreResponseHeaders(
            extraHeaders: Map<String, String> = emptyMap(),
        ): Map<String, String> {
            if (extraHeaders.isEmpty()) return NO_STORE_RESPONSE_HEADERS
            return LinkedHashMap<String, String>(extraHeaders.size + 1).apply {
                put("Cache-Control", "no-store")
                for ((k, v) in extraHeaders) {
                    if (!k.equals("Cache-Control", ignoreCase = true)) {
                        put(k, v)
                    }
                }
            }
        }

        internal fun normalizeWebResponseMimeAndCharset(
            mimeType: String?,
            encoding: String?,
        ): Pair<String, String?> {
            val safeMime = mimeType?.trim()?.takeIf { it.isNotEmpty() } ?: "application/octet-stream"
            val safeEncoding = encoding?.trim()?.takeIf { it.isNotEmpty() }
            return safeMime to safeEncoding
        }

        internal fun buildNoStoreWebResponse(
            mimeType: String?,
            encoding: String?,
            data: InputStream,
            extraHeaders: Map<String, String> = emptyMap(),
        ): WebResourceResponse {
            val (safeMime, safeEncoding) = normalizeWebResponseMimeAndCharset(mimeType, encoding)
            return WebResourceResponse(
                safeMime,
                safeEncoding,
                LOCAL_RESPONSE_STATUS_CODE,
                LOCAL_RESPONSE_REASON_PHRASE,
                buildNoStoreResponseHeaders(extraHeaders),
                data,
            )
        }

        internal fun buildAppIconWebResponse(data: InputStream): WebResourceResponse {
            return WebResourceResponse(
                APP_ICON_MIME_TYPE,
                null,
                LOCAL_RESPONSE_STATUS_CODE,
                LOCAL_RESPONSE_REASON_PHRASE,
                APP_ICON_RESPONSE_HEADERS,
                data,
            )
        }

        internal fun decideAutoConnectEvaluation(
            alreadyEvaluated: Boolean,
            isActivityResumed: Boolean,
            vpnPrepareInFlight: Boolean,
            vpnState: String,
            hasActiveProfile: Boolean,
            autoConnectEnabled: Boolean,
        ): AutoConnectDecision {
            if (alreadyEvaluated || vpnPrepareInFlight || !isActivityResumed) {
                return AutoConnectDecision.DEFER_RETRY
            }
            if (vpnState != "OFF" || !hasActiveProfile || !autoConnectEnabled) {
                return AutoConnectDecision.MARK_EVALUATED_NO_START
            }
            return AutoConnectDecision.START_VPN
        }

        internal fun sanitizeRestoredLifecycleState(raw: SavedLifecycleState): SavedLifecycleState {
            val hasMatchingReqId = when (raw.activeSafPicker) {
                ActiveSafPicker.PROFILE -> !raw.pendingProfilePickReqId.isNullOrBlank()
                ActiveSafPicker.PACK -> !raw.pendingPackPickReqId.isNullOrBlank()
                ActiveSafPicker.PREFS -> !raw.pendingPrefsPickReqId.isNullOrBlank()
                // WebView's ValueCallback cannot survive Activity recreation; clear in-flight flag
                // so a newly loaded WebView can still open file choosers cleanly.
                ActiveSafPicker.WEB_CHOOSER, ActiveSafPicker.NONE -> false
            }
            val safePicker = if (raw.safPickerInFlight && hasMatchingReqId) {
                raw.activeSafPicker
            } else {
                ActiveSafPicker.NONE
            }
            return raw.copy(
                safPickerInFlight = safePicker != ActiveSafPicker.NONE,
                activeSafPicker = safePicker,
                pendingProfilePickReqId = if (safePicker == ActiveSafPicker.PROFILE) raw.pendingProfilePickReqId else null,
                pendingPackPickReqId = if (safePicker == ActiveSafPicker.PACK) raw.pendingPackPickReqId else null,
                pendingPrefsPickReqId = if (safePicker == ActiveSafPicker.PREFS) raw.pendingPrefsPickReqId else null,
            )
        }

        internal fun dispatchResumeSequence(
            pendingReload: Boolean,
            canUseWebView: Boolean,
            clearPending: () -> Unit,
            loadUrl: () -> Unit,
            resumeWebView: () -> Unit,
        ): Boolean {
            val reloaded = dispatchDeferredStartReload(
                pendingReload = pendingReload,
                canLoadWebView = canUseWebView,
                clearPending = clearPending,
                loadUrl = loadUrl,
            )
            if (canUseWebView) {
                runCatching { resumeWebView() }
            }
            return reloaded
        }

        internal fun dispatchRenderProcessGoneRecovery(
            isForeground: Boolean,
            setPendingReload: (Boolean) -> Unit,
            loadUrl: () -> Unit,
            pauseWebView: () -> Unit,
        ) {
            if (isForeground) {
                setPendingReload(false)
                runCatching { loadUrl() }
            } else {
                setPendingReload(true)
                runCatching { pauseWebView() }
            }
        }

        internal fun dispatchDeferredStartReload(
            pendingReload: Boolean,
            canLoadWebView: Boolean,
            clearPending: () -> Unit,
            loadUrl: () -> Unit,
        ): Boolean {
            if (!pendingReload || !canLoadWebView) return false
            clearPending()
            runCatching { loadUrl() }
            return true
        }

        internal fun dispatchStopTrim(
            isChangingConfigurations: Boolean,
            evictIcons: () -> Unit,
            dispatchJsMemoryTrim: () -> Unit = {},
            pauseWebView: () -> Unit = {},
            clearWebViewRamCache: () -> Unit,
            pauseIpc: () -> Unit,
        ) {
            if (!isChangingConfigurations) {
                evictIcons()
                runCatching { dispatchJsMemoryTrim() }
                runCatching { pauseWebView() }
                runCatching { clearWebViewRamCache() }
                pauseIpc()
            }
        }

        internal fun shouldDispatchJsMemoryTrim(
            webViewPageLoaded: Boolean,
            pendingReload: Boolean,
        ): Boolean {
            return webViewPageLoaded && !pendingReload
        }

        internal fun createIconCache(maxBytes: Int = ICON_CACHE_MAX_BYTES): LruCache<String, ByteArray> {
            return object : LruCache<String, ByteArray>(maxBytes) {
                override fun sizeOf(key: String, value: ByteArray): Int = value.size.coerceAtLeast(1)
            }
        }

        @Suppress("DEPRECATION")
        internal fun iconCompressFormat(sdkInt: Int = Build.VERSION.SDK_INT): Bitmap.CompressFormat {
            return if (sdkInt >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY
            } else {
                Bitmap.CompressFormat.WEBP
            }
        }

        @Suppress("DEPRECATION")
        internal fun shouldTrimUiMemory(level: Int): Boolean {
            return level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN ||
                level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ||
                level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL
        }

        /**
         * Normalizes OS `onTrimMemory(level)` against current `isActivityStarted` visibility:
         * - Skips duplicate `TRIM_MEMORY_UI_HIDDEN` immediately after `onStop()`.
         * - Clamps foreground `level >= 20` trims down to `TRIM_MEMORY_RUNNING_CRITICAL` (15)
         *   so visible UI never enters hidden/evicted state.
         */
        @Suppress("DEPRECATION")
        internal fun resolveUiTrimLevel(level: Int, isActivityStarted: Boolean): Int? {
            if (!shouldTrimUiMemory(level)) return null
            if (!isActivityStarted && level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
                return null
            }
            if (isActivityStarted && level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
                return ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL
            }
            return level
        }

        internal fun buildMemoryTrimJs(level: Int): String {
            return "window.__prismeMemoryTrim && window.__prismeMemoryTrim($level);"
        }

        internal fun buildAppResumeJs(): String {
            return "window.__prismeAppResume && window.__prismeAppResume();"
        }

        internal fun shouldExecuteDeferredPause(
            pending: Boolean,
            activeGen: Long,
            expectedGen: Long,
            isStarted: Boolean,
            isResumed: Boolean,
        ): Boolean {
            return pending && activeGen == expectedGen && !isStarted && !isResumed
        }

        private const val DEFERRED_WEBVIEW_PAUSE_TIMEOUT_MS = 120L

        /**
         * RFC 3986 percent-decoder that decodes `%XX` UTF-8 byte sequences while strictly
         * preserving literal `+` characters (unlike `URLDecoder.decode`, which corrupts Base64
         * tokens and subscription query parameters into spaces).
         */
        internal fun percentDecodeRfc3986(raw: String): String? {
            val len = raw.length
            val out = ByteArrayOutputStream(len)
            var i = 0
            while (i < len) {
                val ch = raw[i]
                if (ch == '%') {
                    if (i + 2 >= len) return null
                    val hi = Character.digit(raw[i + 1], 16)
                    val lo = Character.digit(raw[i + 2], 16)
                    if (hi < 0 || lo < 0) return null
                    out.write((hi shl 4) or lo)
                    i += 3
                } else {
                    if (ch.code < 0x80) {
                        out.write(ch.code)
                        i++
                    } else if (Character.isHighSurrogate(ch) && i + 1 < len && Character.isLowSurrogate(raw[i + 1])) {
                        out.write(raw.substring(i, i + 2).toByteArray(Charsets.UTF_8))
                        i += 2
                    } else {
                        out.write(ch.toString().toByteArray(Charsets.UTF_8))
                        i++
                    }
                }
            }
            return String(out.toByteArray(), Charsets.UTF_8)
        }

        private fun isBidiControlChar(ch: Char): Boolean {
            return ch == '\u061C' ||
                ch == '\u200E' || ch == '\u200F' ||
                ch in '\u202A'..'\u202E' ||
                ch in '\u2066'..'\u2069'
        }

        internal fun buildFileChooserMimeTypes(acceptTypes: Array<String>?): Array<String> {
            val out = LinkedHashSet<String>()
            acceptTypes?.forEach { raw ->
                raw.split(',').forEach { entry ->
                    val token = entry.trim().lowercase(Locale.US)
                    if (token.contains('/') && !token.contains(' ')) {
                        out.add(token)
                    } else if (token == ".json") {
                        out.add("application/json")
                        out.add("text/plain")
                    } else if (token == ".yaml" || token == ".yml") {
                        out.add("text/yaml")
                        out.add("application/x-yaml")
                        out.add("text/plain")
                    } else if (token == ".zip") {
                        out.add("application/zip")
                        out.add("application/x-zip-compressed")
                    }
                }
            }
            // Always include "*/*" so Android document providers that tag .json/.yaml as
            // application/octet-stream never grey out valid user files.
            out.add("*/*")
            return out.toTypedArray()
        }

        internal fun parseInstallConfigDeepLink(rawUri: String?): InstallConfigDeepLink? {
            val trimmed = rawUri?.trim().orEmpty()
            if (trimmed.isEmpty() || trimmed.length > MAX_DEEP_LINK_URL_CHARS * 2) return null
            val parsed = runCatching { URI(trimmed) }.getOrNull() ?: return null
            val scheme = parsed.scheme?.lowercase(Locale.US) ?: return null
            if (scheme !in VALID_DEEP_LINK_SCHEMES) return null
            val host = parsed.host?.lowercase(Locale.US) ?: return null
            if (host != "install-config") return null
            val rawQuery = parsed.rawQuery ?: return null

            var targetUrl = ""
            var targetName = ""
            for (pair in rawQuery.split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                val rawKey = if (eq >= 0) pair.substring(0, eq) else pair
                val rawVal = if (eq >= 0) pair.substring(eq + 1) else ""
                val key = percentDecodeRfc3986(rawKey)?.lowercase(Locale.US) ?: continue
                val value = percentDecodeRfc3986(rawVal) ?: continue
                when (key) {
                    "url" -> targetUrl = value.trim()
                    "name" -> targetName = value.trim()
                }
            }
            if (targetUrl.isEmpty() || targetUrl.length > MAX_DEEP_LINK_URL_CHARS) return null
            if (targetUrl.any { it.isISOControl() || it.isWhitespace() || it == '\\' }) return null

            val targetUri = runCatching { URI(targetUrl) }.getOrNull() ?: return null
            val targetScheme = targetUri.scheme?.lowercase(Locale.US) ?: return null
            if (targetScheme != "https") return null
            if (targetUri.rawUserInfo != null || targetUri.userInfo != null) return null
            val rawAuthority = targetUri.rawAuthority
            if (rawAuthority.isNullOrEmpty() || rawAuthority.contains('@') || rawAuthority.contains('%')) {
                return null
            }
            val targetPort = targetUri.port
            if (targetPort != -1 && targetPort !in 1..65535) return null
            val rawTargetHost = targetUri.host?.trim().orEmpty()
            if (rawTargetHost.isEmpty() ||
                rawTargetHost.contains('%') ||
                (rawTargetHost.startsWith("[") != rawTargetHost.endsWith("]"))
            ) {
                return null
            }
            val targetHost = rawTargetHost.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
            if (targetHost.isEmpty() ||
                targetHost == "localhost" ||
                targetHost.endsWith(".localhost") ||
                AiCompanionClient.isBlockedHostLiteral(targetHost)
            ) {
                return null
            }

            val cleanName = targetName
                .filter { !it.isISOControl() && !isBidiControlChar(it) }
                .trim()
                .take(MAX_DEEP_LINK_NAME_CHARS)
            return InstallConfigDeepLink(url = targetUrl, name = cleanName)
        }

        internal fun mimeTypeFor(path: String): String {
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

        internal fun charsetFor(path: String): String? {
            return when (path.substringAfterLast('.', "").lowercase(Locale.US)) {
                "html", "htm", "js", "mjs", "css", "json", "svg", "txt", "yaml", "yml" -> "UTF-8"
                else -> null
            }
        }
    }
}
