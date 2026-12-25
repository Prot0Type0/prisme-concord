package dev.prisme.concord

import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import android.util.LruCache
import android.webkit.JavascriptInterface
import android.webkit.WebView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * UI-process JS <-> Kotlin bridge exposed as `window.PrismeConcordBridge`.
 *
 * Implements the v1 (#77/#78) and v2 (#109/#111/#112) contracts:
 * - Forwards all Concord JSON-RPC 2.0 frames and VPN/Profile/Settings mutations to the isolated
 *   `:vpn` process over UID-authenticated [VpnIpcClient] (never loads `libconcord.so` in UI).
 * - Handles local UI-only operations: installed apps scan, Companion/Theme Pack management,
 *   Edge-to-Edge insets, system bar luminance, dual-process PSS telemetry, and public MITM CA
 *   certificate export to Downloads.
 */
class PrismeConcordBridge(
    private val context: Context,
    initialWebView: WebView,
    private val ipcClient: VpnIpcClient,
    private val host: HostActions,
) {
    interface HostActions {
        fun requestStartVpnWithPermission()
        fun requestPickProfileFile(reqId: String)
        fun requestPickPackZip(reqId: String)
        fun requestPickPreferencesJson(reqId: String)
        fun applySystemBarStyle(isDark: Boolean)
        fun openSystemIntent(intent: Intent): Boolean
        fun isForeground(): Boolean
    }

    private val app = context.applicationContext as PrismeApp
    private val packManager = app.packManager
    private val webViewRef = AtomicReference(initialWebView)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val bridgeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val delivery = WebPageDeliveryCoordinator()
    private val cachedVpnSettingsJson = AtomicReference<String?>(null)
    private val cachedProfilesJson = AtomicReference<String?>(null)
    private val cachedBypassPackagesJson = AtomicReference<String?>(null)
    private val appLabelCache = LruCache<String, String>(128)

    @Volatile
    private var destroyed = false

    @Volatile
    var safeTopDp: Int = 0

    @Volatile
    var safeBottomDp: Int = 0

    @Volatile
    var safeImeBottomDp: Int = 0

    /**
     * Epoch-guarded coordinator for page-reload safe IPC reconnect notifications and pending
     * UI intents (Deep Links / QS Open Tab). Ensures pre-load queues are never consumed before
     * JS acknowledgement, and callbacks from an older page epoch never corrupt a newly loaded page.
     */
    internal class WebPageDeliveryCoordinator {
        private val webPageEpoch = AtomicLong(0L)
        private val lastDeliveredIpcGeneration = AtomicInteger(0)
        private val pendingDeepLinkJson = AtomicReference<String?>(null)
        private val pendingOpenTab = AtomicReference<String?>(null)

        @Volatile
        private var webPageLoaded: Boolean = false

        @Volatile
        private var inFlightIpcEpoch: Long = 0L

        @Volatile
        private var inFlightIpcGeneration: Int = 0

        @Volatile
        private var inFlightDeepLinkEpoch: Long = 0L

        @Volatile
        private var inFlightDeepLinkPayload: String? = null

        @Volatile
        private var inFlightOpenTabEpoch: Long = 0L

        @Volatile
        private var inFlightOpenTabPayload: String? = null

        fun currentEpoch(): Long = webPageEpoch.get()

        fun isPageLoaded(): Boolean = webPageLoaded

        fun lastDeliveredGeneration(): Int = lastDeliveredIpcGeneration.get()

        fun wasInitialReadyObserved(): Boolean = lastDeliveredIpcGeneration.get() > 0

        fun onPageStartedOrWebViewAttached(): Long {
            webPageLoaded = false
            val newEpoch = webPageEpoch.incrementAndGet()
            lastDeliveredIpcGeneration.set(0)
            return newEpoch
        }

        fun resetMainThreadInFlight(expectedEpoch: Long = webPageEpoch.get()) {
            if (inFlightIpcEpoch != expectedEpoch) {
                inFlightIpcEpoch = 0L
                inFlightIpcGeneration = 0
            }
            if (inFlightDeepLinkEpoch != expectedEpoch) {
                inFlightDeepLinkEpoch = 0L
                inFlightDeepLinkPayload = null
            }
            if (inFlightOpenTabEpoch != expectedEpoch) {
                inFlightOpenTabEpoch = 0L
                inFlightOpenTabPayload = null
            }
        }

        fun onPageFinished() {
            webPageLoaded = true
        }

        fun recordObservedReadyGeneration(epoch: Long, generation: Int) {
            if (generation > 0 && webPageEpoch.get() == epoch) {
                lastDeliveredIpcGeneration.updateAndGet { cur -> maxOf(cur, generation) }
            }
        }

        fun shouldScheduleIpcReconnect(generation: Int): Boolean {
            return generation <= 0 || generation > lastDeliveredIpcGeneration.get()
        }

        fun beginIpcReconnectOnMain(epoch: Long, generation: Int): Boolean {
            if (webPageEpoch.get() != epoch) return false
            if (generation > 0) {
                if (generation <= lastDeliveredIpcGeneration.get()) return false
                if (inFlightIpcEpoch == epoch && generation <= inFlightIpcGeneration) return false
                inFlightIpcEpoch = epoch
                inFlightIpcGeneration = generation
            }
            return true
        }

        fun completeIpcReconnectOnMain(epoch: Long, generation: Int, delivered: Boolean) {
            if (inFlightIpcEpoch == epoch && inFlightIpcGeneration == generation) {
                inFlightIpcEpoch = 0L
                inFlightIpcGeneration = 0
            }
            if (delivered && generation > 0 && webPageEpoch.get() == epoch) {
                lastDeliveredIpcGeneration.updateAndGet { cur -> maxOf(cur, generation) }
            }
        }

        fun queueDeepLink(payloadJson: String) {
            pendingDeepLinkJson.set(payloadJson)
        }

        fun consumeDeepLink(): String? = pendingDeepLinkJson.getAndSet(null)

        fun peekDeepLink(): String? = pendingDeepLinkJson.get()

        fun beginDeepLinkPushOnMain(epoch: Long): String? {
            if (!webPageLoaded || webPageEpoch.get() != epoch) return null
            val payload = pendingDeepLinkJson.get() ?: return null
            if (inFlightDeepLinkEpoch == epoch && inFlightDeepLinkPayload == payload) return null
            inFlightDeepLinkEpoch = epoch
            inFlightDeepLinkPayload = payload
            return payload
        }

        fun completeDeepLinkPushOnMain(epoch: Long, payload: String, delivered: Boolean): Boolean {
            if (inFlightDeepLinkEpoch == epoch && inFlightDeepLinkPayload == payload) {
                inFlightDeepLinkEpoch = 0L
                inFlightDeepLinkPayload = null
            }
            if (delivered && webPageEpoch.get() == epoch) {
                pendingDeepLinkJson.compareAndSet(payload, null)
            }
            val remaining = pendingDeepLinkJson.get()
            return webPageLoaded && webPageEpoch.get() == epoch && remaining != null && remaining != payload
        }

        fun queueOpenTab(tab: String) {
            pendingOpenTab.set(tab)
        }

        fun consumeOpenTab(): String? = pendingOpenTab.getAndSet(null)

        fun peekOpenTab(): String? = pendingOpenTab.get()

        fun beginOpenTabPushOnMain(epoch: Long): String? {
            if (!webPageLoaded || webPageEpoch.get() != epoch) return null
            val tab = pendingOpenTab.get() ?: return null
            if (inFlightOpenTabEpoch == epoch && inFlightOpenTabPayload == tab) return null
            inFlightOpenTabEpoch = epoch
            inFlightOpenTabPayload = tab
            return tab
        }

        fun completeOpenTabPushOnMain(epoch: Long, tab: String, delivered: Boolean): Boolean {
            if (inFlightOpenTabEpoch == epoch && inFlightOpenTabPayload == tab) {
                inFlightOpenTabEpoch = 0L
                inFlightOpenTabPayload = null
            }
            if (delivered && webPageEpoch.get() == epoch) {
                pendingOpenTab.compareAndSet(tab, null)
            }
            val remaining = pendingOpenTab.get()
            return webPageLoaded && webPageEpoch.get() == epoch && remaining != null && remaining != tab
        }
    }

    private fun advanceWebPageEpochAndResetInFlight() {
        val epoch = delivery.onPageStartedOrWebViewAttached()
        if (Looper.myLooper() == Looper.getMainLooper()) {
            delivery.resetMainThreadInFlight(epoch)
        } else {
            mainHandler.post { delivery.resetMainThreadInFlight(epoch) }
        }
    }

    fun attachWebView(newWebView: WebView) {
        webViewRef.set(newWebView)
        advanceWebPageEpochAndResetInFlight()
    }

    fun onWebPageFinished() {
        delivery.onPageFinished()
    }

    fun wasInitialReadyObserved(): Boolean = delivery.wasInitialReadyObserved()

    fun onRpcMessageFromVpn(rawJson: String) {
        val quoted = quoteJsString(rawJson)
        val js = "if(typeof window.__prismeRpcMessage==='function'){window.__prismeRpcMessage($quoted);}"
        evaluateJsSafe(js)
    }

    fun onVpnStateFromVpn(stateJson: JSONObject) {
        val quoted = quoteJsString(stateJson.toString())
        val js = "if(typeof window.__prismeVpnState==='function'){window.__prismeVpnState($quoted);}"
        evaluateJsSafe(js)
    }

    fun onIpcReconnected(generation: Int) {
        if (destroyed) return
        val epoch = delivery.currentEpoch()
        if (!delivery.shouldScheduleIpcReconnect(generation)) {
            return
        }
        val payload = JSONObject()
            .put("ready", true)
            .put("reconnected", true)
            .put("generation", generation)
            .put("reason", "ipc_reconnected")
            .toString()
        val quoted = quoteJsString(payload)
        val js = "(function(){if(typeof window.__prismeIpcReconnected==='function'){window.__prismeIpcReconnected($quoted);return true;}return false;})();"
        mainHandler.post {
            if (destroyed) return@post
            if (!delivery.beginIpcReconnectOnMain(epoch, generation)) {
                return@post
            }
            runCatching {
                webViewRef.get().evaluateJavascript(js) { rawResult: String? ->
                    delivery.completeIpcReconnectOnMain(
                        epoch = epoch,
                        generation = generation,
                        delivered = !destroyed && rawResult?.trim() == "true",
                    )
                }
            }.onFailure {
                delivery.completeIpcReconnectOnMain(
                    epoch = epoch,
                    generation = generation,
                    delivered = false,
                )
            }
        }
    }

    fun deliverOrQueueDeepLink(url: String, name: String) {
        val payload = JSONObject()
            .put("url", url)
            .put("name", name)
            .toString()
        delivery.queueDeepLink(payload)
        tryPushPendingDeepLink()
    }

    fun deliverOrQueueOpenTab(tab: String) {
        delivery.queueOpenTab(tab)
        tryPushPendingOpenTab()
    }

    fun flushPendingUiIntents() {
        tryPushPendingOpenTab()
        tryPushPendingDeepLink()
    }

    fun invalidateProfilesCache() {
        cachedProfilesJson.set(null)
    }

    private fun tryPushPendingDeepLink() {
        if (destroyed || !delivery.isPageLoaded()) return
        val epoch = delivery.currentEpoch()
        mainHandler.post {
            if (destroyed) return@post
            val json = delivery.beginDeepLinkPushOnMain(epoch) ?: return@post
            val quoted = quoteJsString(json)
            val js = "(function(){if(typeof window.__prismeDeepLink==='function'){window.__prismeDeepLink($quoted);return true;}return false;})();"
            val dispatched = runCatching {
                webViewRef.get().evaluateJavascript(js) { rawResult: String? ->
                    val shouldRetry = delivery.completeDeepLinkPushOnMain(
                        epoch = epoch,
                        payload = json,
                        delivered = !destroyed && rawResult?.trim() == "true",
                    )
                    if (!destroyed && shouldRetry) {
                        tryPushPendingDeepLink()
                    }
                }
            }.isSuccess
            if (!dispatched) {
                delivery.completeDeepLinkPushOnMain(epoch = epoch, payload = json, delivered = false)
            }
        }
    }

    private fun tryPushPendingOpenTab() {
        if (destroyed || !delivery.isPageLoaded()) return
        val epoch = delivery.currentEpoch()
        mainHandler.post {
            if (destroyed) return@post
            val tab = delivery.beginOpenTabPushOnMain(epoch) ?: return@post
            val quoted = quoteJsString(tab)
            val js = "(function(){if(typeof window.__prismeOpenTab==='function'){window.__prismeOpenTab($quoted);return true;}return false;})();"
            val dispatched = runCatching {
                webViewRef.get().evaluateJavascript(js) { rawResult: String? ->
                    val shouldRetry = delivery.completeOpenTabPushOnMain(
                        epoch = epoch,
                        tab = tab,
                        delivered = !destroyed && rawResult?.trim() == "true",
                    )
                    if (!destroyed && shouldRetry) {
                        tryPushPendingOpenTab()
                    }
                }
            }.isSuccess
            if (!dispatched) {
                delivery.completeOpenTabPushOnMain(epoch = epoch, tab = tab, delivered = false)
            }
        }
    }

    fun resetWebRpcSession() {
        advanceWebPageEpochAndResetInFlight()
        ipcClient.sendRpcReset()
    }

    fun pushCurrentStateAndInsets() {
        pushInsetsToJs(safeTopDp, safeBottomDp, safeImeBottomDp)
        onVpnStateFromVpn(ipcClient.cachedVpnState.get())
    }

    fun pushInsetsToJs(topDp: Int, bottomDp: Int, imeBottomDp: Int = safeImeBottomDp) {
        safeTopDp = topDp
        safeBottomDp = bottomDp
        safeImeBottomDp = imeBottomDp
        val js = """
            (function(){
              var r = document.documentElement;
              if (r && r.style) {
                var topVal = '${topDp}px';
                var botVal = '${bottomDp}px';
                if (r.style.getPropertyValue('--safe-top') !== topVal) {
                  r.style.setProperty('--safe-top', topVal);
                }
                if (r.style.getPropertyValue('--safe-bottom') !== botVal) {
                  r.style.setProperty('--safe-bottom', botVal);
                }
              }
              var b = document.body;
              var imeChanged = false;
              if (b && b.style) {
                var imeVal = '${imeBottomDp}px';
                if (b.style.getPropertyValue('--ime-bottom') !== imeVal) {
                  b.style.setProperty('--ime-bottom', imeVal);
                  imeChanged = true;
                }
              }
              if (imeChanged) {
                var notifyGlass = function() {
                  var hosts = document.querySelectorAll('[data-companion-chat-page] [data-glass-host]');
                  for (var i = 0; i < hosts.length; i++) {
                    hosts[i].dispatchEvent(new Event('glass-measure'));
                  }
                };
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(notifyGlass);
                }
                window.setTimeout(notifyGlass, 180);
              }
              if (typeof window.__prismeInsets === 'function') {
                window.__prismeInsets($topDp, $bottomDp);
              }
            })();
        """.trimIndent()
        evaluateJsSafe(js)
    }

    fun completeAsyncCallback(reqId: String, ok: Boolean, payload: JSONObject) {
        val quotedId = quoteJsString(reqId)
        val quotedPayload = quoteJsString(payload.toString())
        val js = "if(typeof window.__prismeBridgeCallback==='function'){window.__prismeBridgeCallback($quotedId,$ok,$quotedPayload);}"
        evaluateJsSafe(js)
    }

    fun clearAppLabelCache() {
        appLabelCache.evictAll()
    }

    fun destroy() {
        destroyed = true
        appLabelCache.evictAll()
        bridgeScope.cancel()
    }

    private fun evaluateJsSafe(script: String) {
        if (destroyed) return
        mainHandler.post {
            if (!destroyed) {
                runCatching { webViewRef.get().evaluateJavascript(script, null) }
            }
        }
    }

    private fun quoteJsString(value: String): String {
        return JSONObject.quote(value)
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
    }

    @JavascriptInterface
    fun getBridgeInfo(): String {
        val epoch = delivery.currentEpoch()
        val status = runCatching {
            ipcClient.callCtlSync("getStatus", timeoutMs = 4_000L, connectTimeoutMs = 1_500L)
        }.getOrNull()
        val vpn = status?.optJSONObject("vpn") ?: ipcClient.cachedVpnState.get()
        if (status?.optJSONObject("vpn") != null) {
            ipcClient.cachedVpnState.set(vpn)
        }
        val rpcReady = status?.optBoolean("rpcReady", ipcClient.cachedRpcReady) ?: ipcClient.cachedRpcReady
        val coreError = status?.optNullableString("coreError") ?: ipcClient.cachedCoreError
        val activeProfileId = status?.optNullableString("activeProfileId")
            ?: vpn.optNullableString("activeProfileId")
        val gen = if (rpcReady) ipcClient.lastReadyGeneration else 0
        if (rpcReady && gen > 0) {
            delivery.recordObservedReadyGeneration(epoch, gen)
        }

        return JSONObject()
            .put("platform", "android")
            .put("version", BuildConfig.VERSION_NAME)
            .put("multiProcess", true)
            .put("rpcReady", rpcReady)
            .put("ipcGeneration", gen)
            .put("coreError", coreError ?: JSONObject.NULL)
            .put("vpnState", vpn.optNullableString("state") ?: "OFF")
            .put("vpnError", vpn.optNullableString("error") ?: JSONObject.NULL)
            .put("activeProfileId", activeProfileId ?: JSONObject.NULL)
            .put("safeTop", safeTopDp)
            .put("safeBottom", safeBottomDp)
            .toString()
    }

    @JavascriptInterface
    fun consumePendingDeepLink(): String {
        return delivery.consumeDeepLink() ?: ""
    }

    @JavascriptInterface
    fun consumePendingOpenTab(): String {
        return delivery.consumeOpenTab() ?: ""
    }

    /**
     * Reads plain clipboard text while the Activity is in the foreground (bounded to 16 KiB UTF-8).
     * Runs on the Main thread using the Activity [context] so Android 8.x `ClipboardManager`
     * creation never fails on Chromium's non-Looper `JavaBridge` thread and Android 14+ display
     * focus matches the Activity window. Returns `""` when backgrounded, empty, or unavailable.
     */
    @JavascriptInterface
    fun readClipboardText(): String {
        if (destroyed || !host.isForeground()) {
            return ""
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return readClipboardTextOnMainThread()
        }
        val result = AtomicReference("")
        val latch = CountDownLatch(1)
        val posted = mainHandler.post {
            try {
                result.set(readClipboardTextOnMainThread())
            } finally {
                latch.countDown()
            }
        }
        if (!posted) {
            return ""
        }
        return try {
            if (latch.await(CLIPBOARD_READ_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                result.get()
            } else {
                Log.w(TAG, "readClipboardText timed out waiting for main thread")
                ""
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            ""
        }
    }

    private fun readClipboardTextOnMainThread(): String {
        if (destroyed || !host.isForeground()) {
            return ""
        }
        return try {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                ?: return ""
            if (!clipboard.hasPrimaryClip()) return ""
            val clip = clipboard.primaryClip ?: return ""
            if (clip.itemCount <= 0) return ""
            val item = clip.getItemAt(0) ?: return ""
            val raw = item.text?.toString()
                ?: item.uri?.toString()
                ?: return ""
            truncateUtf8(raw, MAX_CLIPBOARD_BYTES)
        } catch (t: Throwable) {
            Log.w(TAG, "readClipboardText failed: ${t.message}")
            ""
        }
    }

    @JavascriptInterface
    fun sendRpc(rawJson: String): String {
        return ipcClient.sendRpcSync(rawJson)
    }

    @JavascriptInterface
    fun getVpnState(): String {
        val status = runCatching {
            ipcClient.callCtlSync("getStatus", timeoutMs = 2_500L, connectTimeoutMs = 1_200L)
        }.getOrNull()
        val vpn = status?.optJSONObject("vpn") ?: ipcClient.cachedVpnState.get()
        if (status?.optJSONObject("vpn") != null) {
            ipcClient.cachedVpnState.set(vpn)
        }
        return vpn.toString()
    }

    @JavascriptInterface
    fun startVpn() {
        mainHandler.post {
            if (!destroyed) {
                host.requestStartVpnWithPermission()
            }
        }
    }

    @JavascriptInterface
    fun stopVpn() {
        bridgeScope.launch {
            val sent = runCatchingNonCancellation { ipcClient.callCtl("stopVpn", timeoutMs = 4_000L) }.isSuccess
            if (!sent) {
                PrismeVpnService.requestStop(app)
            }
        }
    }

    @JavascriptInterface
    fun toggleVpn() {
        when (ipcClient.cachedVpnState.get().optNullableString("state") ?: "OFF") {
            "CONNECTED", "STARTING" -> stopVpn()
            "OFF", "ERROR" -> startVpn()
            else -> Unit
        }
    }

    @JavascriptInterface
    fun restartVpn() {
        val state = ipcClient.cachedVpnState.get().optNullableString("state") ?: "OFF"
        if ((state == "CONNECTED" || state == "STARTING") && VpnService.prepare(app) == null) {
            bridgeScope.launch {
                val sent = runCatchingNonCancellation { ipcClient.callCtl("restartVpn", timeoutMs = 5_000L) }.isSuccess
                if (!sent && !destroyed && !ipcClient.isPaused() && !ipcClient.isClosed() && host.isForeground()) {
                    runCatching { PrismeVpnService.requestRestart(app) }
                        .onFailure { Log.w(TAG, "Fallback requestRestart skipped: ${it.message}") }
                }
            }
        } else {
            startVpn()
        }
    }

    @JavascriptInterface
    fun listProfiles(): String {
        return try {
            val res = ipcClient.callCtlSync("listProfiles", timeoutMs = 5_000L, connectTimeoutMs = 1_200L)
            val json = (res.optJSONArray("profiles") ?: JSONArray()).toString()
            cachedProfilesJson.set(json)
            json
        } catch (t: Throwable) {
            cachedProfilesJson.get() ?: JSONObject()
                .put("ok", false)
                .put("transient", true)
                .put("code", "ipc_connecting")
                .put("error", t.message ?: "VPN core IPC is connecting")
                .put("profiles", JSONArray())
                .toString()
        }
    }

    @JavascriptInterface
    fun importProfileUrl(reqId: String, name: String, url: String) {
        bridgeScope.launch {
            try {
                val res = ipcClient.callCtl(
                    "importProfileUrl",
                    JSONObject().put("name", name).put("url", url),
                    timeoutMs = 45_000L,
                )
                cachedProfilesJson.set(null)
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                cachedProfilesJson.set(null)
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Download failed"),
                )
            }
        }
    }

    @JavascriptInterface
    fun importProfileYaml(name: String, yaml: String): String {
        return try {
            val res = ipcClient.callCtlSync(
                "importProfileYaml",
                JSONObject().put("name", name).put("yaml", yaml).put("sourceType", "yaml"),
                timeoutMs = 15_000L,
            )
            cachedProfilesJson.set(null)
            JSONObject()
                .put("ok", true)
                .put("profile", res.optJSONObject("profile"))
                .toString()
        } catch (t: Throwable) {
            cachedProfilesJson.set(null)
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to save YAML profile")
                .toString()
        }
    }

    @JavascriptInterface
    fun pickProfileFile(reqId: String) {
        mainHandler.post {
            if (!destroyed) {
                host.requestPickProfileFile(reqId)
            }
        }
    }

    @JavascriptInterface
    fun selectProfile(id: String): String {
        return try {
            val res = ipcClient.callCtlSync("selectProfile", JSONObject().put("id", id), timeoutMs = 8_000L)
            cachedProfilesJson.set(null)
            JSONObject()
                .put("ok", true)
                .put("profile", res.optJSONObject("profile"))
                .toString()
        } catch (t: Throwable) {
            cachedProfilesJson.set(null)
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to select profile")
                .toString()
        }
    }

    @JavascriptInterface
    fun refreshProfile(reqId: String, id: String) {
        bridgeScope.launch {
            try {
                val res = ipcClient.callCtl("refreshProfile", JSONObject().put("id", id), timeoutMs = 45_000L)
                cachedProfilesJson.set(null)
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                cachedProfilesJson.set(null)
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Refresh failed"),
                )
            }
        }
    }

    @JavascriptInterface
    fun deleteProfile(id: String): String {
        return try {
            val res = ipcClient.callCtlSync("deleteProfile", JSONObject().put("id", id), timeoutMs = 6_000L)
            val removed = res.optBoolean("ok", false)
            if (removed) {
                cachedProfilesJson.set(null)
            }
            JSONObject().put("ok", removed).toString()
        } catch (t: Throwable) {
            cachedProfilesJson.set(null)
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to delete profile")
                .toString()
        }
    }

    @JavascriptInterface
    fun listInstalledApps(reqId: String) {
        bridgeScope.launch {
            try {
                val pm = app.packageManager
                val installed = pm.getInstalledApplications(0)
                val bypassedArr = ipcClient.callCtl("getBypassPackages", timeoutMs = 4_000L)
                    .optJSONArray("packages") ?: JSONArray()
                cachedBypassPackagesJson.set(bypassedArr.toString())
                val bypassed = HashSet<String>(bypassedArr.length())
                for (i in 0 until bypassedArr.length()) {
                    if (!bypassedArr.isNull(i)) {
                        bypassed.add(bypassedArr.optString(i).trim())
                    }
                }

                val entries = installed
                    .asSequence()
                    .filter { it.packageName != app.packageName }
                    .map { info ->
                        val label = runCatching { pm.getApplicationLabel(info).toString() }
                            .getOrDefault(info.packageName)
                        val isSystem = (info.flags and ApplicationInfo.FLAG_SYSTEM) != 0
                        AppEntry(info.packageName, label, isSystem, bypassed.contains(info.packageName))
                    }
                    .sortedWith(
                        compareByDescending<AppEntry> { it.bypassed }
                            .thenBy { it.isSystem }
                            .thenBy(String.CASE_INSENSITIVE_ORDER) { it.label },
                    )
                    .toList()

                val arr = JSONArray()
                for (entry in entries) {
                    val encodedPkg = URLEncoder.encode(entry.packageName, "UTF-8")
                    arr.put(
                        JSONObject()
                            .put("packageName", entry.packageName)
                            .put("label", entry.label)
                            .put("isSystem", entry.isSystem)
                            .put("bypassed", entry.bypassed)
                            .put("iconUrl", "/app-icon/$encodedPkg"),
                    )
                }
                completeAsyncCallback(reqId, true, JSONObject().put("apps", arr))
            } catch (t: Throwable) {
                Log.e(TAG, "Failed to enumerate installed applications", t)
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to list installed apps"),
                )
            }
        }
    }

    @JavascriptInterface
    fun resolveAppLabels(packagesJson: String): String {
        if (destroyed || packagesJson.isBlank()) {
            return JSONObject().put("labels", JSONObject()).toString()
        }
        return try {
            val arr = JSONArray(packagesJson)
            val unique = LinkedHashSet<String>()
            for (i in 0 until arr.length()) {
                if (unique.size >= MAX_APP_LABEL_LOOKUP) break
                if (arr.isNull(i)) continue
                val pkg = arr.optString(i, "").trim()
                if (
                    pkg.isNotEmpty() &&
                    pkg.length <= MAX_PACKAGE_NAME_LEN &&
                    SAFE_PACKAGE_REGEX.matches(pkg)
                ) {
                    unique.add(pkg)
                }
            }
            val labels = JSONObject()
            if (unique.isNotEmpty()) {
                val pm = context.packageManager
                for (pkg in unique) {
                    val cached = appLabelCache.get(pkg)
                    val label = if (cached != null) {
                        cached
                    } else {
                        val resolved = try {
                            val info = pm.getApplicationInfo(pkg, 0)
                            pm.getApplicationLabel(info).toString().trim()
                        } catch (_: PackageManager.NameNotFoundException) {
                            ""
                        } catch (_: Throwable) {
                            ""
                        }
                        appLabelCache.put(pkg, resolved)
                        resolved
                    }
                    if (label.isNotEmpty()) {
                        labels.put(pkg, label)
                    }
                }
            }
            JSONObject().put("labels", labels).toString()
        } catch (_: Throwable) {
            JSONObject().put("labels", JSONObject()).toString()
        }
    }

    @JavascriptInterface
    fun getBypassPackages(): String {
        return try {
            val res = ipcClient.callCtlSync("getBypassPackages", timeoutMs = 4_000L, connectTimeoutMs = 1_200L)
            val json = (res.optJSONArray("packages") ?: JSONArray()).toString()
            cachedBypassPackagesJson.set(json)
            json
        } catch (t: Throwable) {
            cachedBypassPackagesJson.get() ?: JSONObject()
                .put("ok", false)
                .put("transient", true)
                .put("code", "ipc_connecting")
                .put("error", t.message ?: "VPN core IPC is connecting")
                .put("packages", JSONArray())
                .toString()
        }
    }

    private fun parseBypassPackagesJson(json: String): JSONArray {
        val arr = JSONArray(json)
        val cleaned = JSONArray()
        for (i in 0 until arr.length()) {
            if (arr.isNull(i)) continue
            val pkg = arr.optString(i).trim()
            if (pkg.isNotEmpty()) cleaned.put(pkg)
        }
        return cleaned
    }

    @JavascriptInterface
    fun setBypassPackages(json: String): String {
        return try {
            val cleaned = parseBypassPackagesJson(json)
            val res = ipcClient.callCtlSync(
                "setBypassPackages",
                JSONObject().put("packages", cleaned),
                timeoutMs = 6_000L,
            )
            if (res.optBoolean("ok", false)) {
                cachedBypassPackagesJson.set(cleaned.toString())
            } else {
                cachedBypassPackagesJson.set(null)
            }
            res.toString()
        } catch (t: Throwable) {
            cachedBypassPackagesJson.set(null)
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Invalid bypass package list")
                .toString()
        }
    }

    @JavascriptInterface
    fun setBypassPackagesAsync(reqId: String, packagesJson: String) {
        bridgeScope.launch {
            try {
                val cleaned = parseBypassPackagesJson(packagesJson)
                val res = ipcClient.callCtl(
                    "setBypassPackages",
                    JSONObject().put("packages", cleaned),
                    timeoutMs = 6_000L,
                )
                if (res.optBoolean("ok", false)) {
                    cachedBypassPackagesJson.set(cleaned.toString())
                } else {
                    cachedBypassPackagesJson.set(null)
                }
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                cachedBypassPackagesJson.set(null)
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Invalid bypass package list"),
                )
            }
        }
    }

    @JavascriptInterface
    fun getVpnSettings(): String {
        return try {
            val res = ipcClient.callCtlSync("getVpnSettings", timeoutMs = 4_000L, connectTimeoutMs = 1_200L)
            val settingsObj = res.optJSONObject("settings")
                ?: throw IllegalStateException("Missing settings payload from :vpn")
            val json = settingsObj.toString()
            cachedVpnSettingsJson.set(json)
            json
        } catch (t: Throwable) {
            cachedVpnSettingsJson.get() ?: JSONObject()
                .put("ok", false)
                .put("transient", true)
                .put("code", "ipc_connecting")
                .put("error", t.message ?: "VPN core IPC is connecting")
                .toString()
        }
    }

    @JavascriptInterface
    fun updateVpnSettings(partialJson: String): String {
        return try {
            val patch = JSONObject(partialJson)
            val res = ipcClient.callCtlSync(
                "updateVpnSettings",
                JSONObject().put("settings", patch),
                timeoutMs = 15_000L,
            )
            val updated = res.optJSONObject("settings")
            cachedVpnSettingsJson.set(updated?.toString())
            res.toString()
        } catch (t: Throwable) {
            cachedVpnSettingsJson.set(null)
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to update VPN settings")
                .toString()
        }
    }

    @JavascriptInterface
    fun updateVpnSettingsAsync(reqId: String, partialJson: String) {
        bridgeScope.launch {
            try {
                val patch = JSONObject(partialJson)
                val res = ipcClient.callCtl(
                    "updateVpnSettings",
                    JSONObject().put("settings", patch),
                    timeoutMs = 185_000L,
                )
                val updated = res.optJSONObject("settings")
                cachedVpnSettingsJson.set(updated?.toString())
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                cachedVpnSettingsJson.set(null)
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to update VPN settings"),
                )
            }
        }
    }

    @JavascriptInterface
    fun getProcessMemoryInfo(): String {
        val uiMem = VpnIpcProtocol.collectCurrentProcessMemory(includeGraphics = true)
        val vpnMem = runCatching {
            ipcClient.callCtlSync("getVpnMemory", timeoutMs = 3_000L)
        }.getOrElse {
            fallbackVpnMemoryJson()
        }
        return JSONObject()
            .put("multiProcess", true)
            .put("uiProcess", uiMem)
            .put("vpnProcess", vpnMem)
            .toString()
    }

    @JavascriptInterface
    fun getProcessMemoryInfoAsync(reqId: String) {
        bridgeScope.launch {
            try {
                val uiMem = VpnIpcProtocol.collectCurrentProcessMemory(includeGraphics = true)
                val vpnMem = runCatchingNonCancellation {
                    ipcClient.callCtl("getVpnMemory", timeoutMs = 3_000L)
                }.getOrElse {
                    fallbackVpnMemoryJson()
                }
                val payload = JSONObject()
                    .put("multiProcess", true)
                    .put("uiProcess", uiMem)
                    .put("vpnProcess", vpnMem)
                completeAsyncCallback(reqId, true, payload)
            } catch (t: Throwable) {
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to read process memory info"),
                )
            }
        }
    }

    @JavascriptInterface
    fun applyCompose(reqId: String, payloadJson: String) {
        bridgeScope.launch {
            try {
                val parsed = if (payloadJson.isBlank()) JSONObject() else JSONObject(payloadJson)
                val res = ipcClient.callCtl(
                    "applyCompose",
                    JSONObject().put("compose", parsed),
                    timeoutMs = 185_000L,
                )
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to apply compose recipe"),
                )
            }
        }
    }

    private fun fallbackVpnMemoryJson(): JSONObject = JSONObject()
        .put("pid", 0)
        .put("running", false)
        .put("totalPssKb", 0)
        .put("nativePssKb", 0)
        .put("dalvikPssKb", 0)
        .put("otherPssKb", 0)

    /**
     * Exports a public X.509 MITM Root CA certificate to Downloads (`prisme-concord-ca.crt`).
     * Strictly rejects private keys or malformed PEM inputs.
     */
    @JavascriptInterface
    fun exportMitmCertificate(pemText: String): String {
        return try {
            val trimmed = pemText.trim()
            if (trimmed.isEmpty() || trimmed.length > MAX_CERT_PEM_CHARS) {
                throw IllegalArgumentException("Invalid certificate PEM size")
            }
            val upper = trimmed.uppercase(Locale.US)
            if (upper.contains("PRIVATE KEY")) {
                throw SecurityException("Refusing to export private key material")
            }
            if (!trimmed.contains("-----BEGIN CERTIFICATE-----") ||
                !trimmed.contains("-----END CERTIFICATE-----")
            ) {
                throw IllegalArgumentException("Input is not a valid PEM X.509 certificate")
            }

            val bytes = (trimmed + "\n").toByteArray(Charsets.UTF_8)
            val displayName = "prisme-concord-ca.crt"

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = app.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, displayName)
                    put(MediaStore.Downloads.MIME_TYPE, "application/x-x509-ca-cert")
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("MediaStore refused Downloads entry creation")
                try {
                    resolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                        out.flush()
                    } ?: throw IllegalStateException("Unable to open Downloads output stream")
                    val doneValues = ContentValues().apply {
                        put(MediaStore.Downloads.IS_PENDING, 0)
                    }
                    resolver.update(uri, doneValues, null, null)
                } catch (t: Throwable) {
                    runCatching { resolver.delete(uri, null, null) }
                    throw t
                }
                JSONObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("path", "/sdcard/Download/$displayName")
                    .toString()
            } else {
                val dir = app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                    ?: File(app.filesDir, "downloads").apply { mkdirs() }
                val outFile = File(dir, displayName)
                outFile.writeBytes(bytes)
                JSONObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("path", outFile.absolutePath)
                    .toString()
            }
        } catch (t: Throwable) {
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to export MITM certificate")
                .toString()
        }
    }

    /**
     * Exports sanitized UI/VPN preferences JSON to Downloads (`prisme-concord-preferences.json`).
     */
    @JavascriptInterface
    fun exportPreferencesJson(jsonText: String): String {
        return try {
            val trimmed = jsonText.trim()
            if (trimmed.isEmpty() || trimmed.length > MAX_PREFS_EXPORT_CHARS) {
                throw IllegalArgumentException("Invalid preferences JSON size")
            }
            // Validate JSON object syntax before writing to Downloads.
            val parsed = JSONObject(trimmed)
            val bytes = (parsed.toString(2) + "\n").toByteArray(Charsets.UTF_8)
            val displayName = "prisme-concord-preferences.json"

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = app.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, displayName)
                    put(MediaStore.Downloads.MIME_TYPE, "application/json")
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("MediaStore refused Downloads entry creation")
                try {
                    resolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                        out.flush()
                    } ?: throw IllegalStateException("Unable to open Downloads output stream")
                    val doneValues = ContentValues().apply {
                        put(MediaStore.Downloads.IS_PENDING, 0)
                    }
                    resolver.update(uri, doneValues, null, null)
                } catch (t: Throwable) {
                    runCatching { resolver.delete(uri, null, null) }
                    throw t
                }
                JSONObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("path", "/sdcard/Download/$displayName")
                    .toString()
            } else {
                val dir = app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                    ?: File(app.filesDir, "downloads").apply { mkdirs() }
                val outFile = File(dir, displayName)
                outFile.writeBytes(bytes)
                JSONObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("path", outFile.absolutePath)
                    .toString()
            }
        } catch (t: Throwable) {
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to export preferences")
                .toString()
        }
    }

    /**
     * Opens Android's native SAF document picker to import a preferences JSON file.
     */
    @JavascriptInterface
    fun pickPreferencesJson(reqId: String) {
        mainHandler.post {
            if (!destroyed) {
                host.requestPickPreferencesJson(reqId)
            }
        }
    }

    @JavascriptInterface
    fun openCaCertificateSettings(): String {
        val securityIntent = Intent(Settings.ACTION_SECURITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val opened = host.openSystemIntent(securityIntent) || host.openSystemIntent(
            Intent(Settings.ACTION_SETTINGS).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) },
        )
        return JSONObject()
            .put("ok", opened)
            .apply {
                if (!opened) put("error", "Unable to open Android security settings")
            }
            .toString()
    }

    @JavascriptInterface
    fun listPacks(): String {
        return packManager.listPacksJson().toString()
    }

    @JavascriptInterface
    fun pickPackZip(reqId: String) {
        mainHandler.post {
            if (!destroyed) {
                host.requestPickPackZip(reqId)
            }
        }
    }

    @JavascriptInterface
    fun setActivePack(packId: String?): String {
        return try {
            packManager.setActivePack(packId)
            JSONObject().put("ok", true).toString()
        } catch (t: Throwable) {
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to update active pack")
                .toString()
        }
    }

    @JavascriptInterface
    fun deletePack(packId: String): String {
        return try {
            val ok = packManager.deletePack(packId)
            JSONObject().put("ok", ok).toString()
        } catch (t: Throwable) {
            JSONObject()
                .put("ok", false)
                .put("error", t.message ?: "Failed to delete pack")
                .toString()
        }
    }

    @JavascriptInterface
    fun getAppMeta(): String {
        val repo = ExternalUrlValidator.normalizeGithubRepo(BuildConfig.GITHUB_REPO).orEmpty()
        val githubUrl = if (repo.isNotEmpty()) "https://github.com/$repo" else ""
        val releasesUrl = if (repo.isNotEmpty()) "$githubUrl/releases" else ""
        return JSONObject()
            .put("versionName", BuildConfig.VERSION_NAME)
            .put("versionCode", BuildConfig.VERSION_CODE)
            .put("githubRepo", repo)
            .put("githubUrl", githubUrl)
            .put("releasesUrl", releasesUrl)
            .put("concordCommit", BuildConfig.CONCORD_COMMIT)
            .toString()
    }

    @JavascriptInterface
    fun checkForUpdatesAsync(reqId: String) {
        bridgeScope.launch {
            try {
                // Fail-closed: never fall back to direct UI-process HTTP/DNS requests because
                // this package UID is excluded from TUN; always route via :vpn IPC.
                val connected = ipcClient.awaitConnected(5_000L)
                if (!connected) {
                    completeAsyncCallback(
                        reqId,
                        false,
                        JSONObject()
                            .put("transient", true)
                            .put("code", "ipc_connecting")
                            .put("error", "VPN core IPC is connecting; please retry update check shortly"),
                    )
                    return@launch
                }
                val result = ipcClient.callCtl(
                    "checkForUpdates",
                    JSONObject()
                        .put("currentVersion", BuildConfig.VERSION_NAME)
                        .put("githubRepo", BuildConfig.GITHUB_REPO),
                    timeoutMs = 45_000L,
                )
                completeAsyncCallback(reqId, true, result)
            } catch (t: Throwable) {
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject()
                        .put("transient", !ipcClient.isConnected())
                        .put("error", t.message ?: "Failed to check for updates"),
                )
            }
        }
    }

    @JavascriptInterface
    fun setTailscaleAuthKey(reqId: String, key: String) {
        bridgeScope.launch {
            try {
                val res = ipcClient.callCtl(
                    "setTailscaleAuthKey",
                    JSONObject().put("key", key),
                    timeoutMs = 45_000L,
                )
                cachedVpnSettingsJson.set(null)
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                cachedVpnSettingsJson.set(null)
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", t.message ?: "Failed to update Tailscale auth key"),
                )
            }
        }
    }

    @JavascriptInterface
    fun setAiApiKey(reqId: String, key: String) {
        bridgeScope.launch {
            try {
                val res = ipcClient.callCtl(
                    "setAiApiKey",
                    JSONObject().put("key", key),
                    timeoutMs = 10_000L,
                )
                cachedVpnSettingsJson.set(null)
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                cachedVpnSettingsJson.set(null)
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", AiCompanionClient.redactSecrets(t.message, key)),
                )
            }
        }
    }

    @JavascriptInterface
    fun aiCompanionChatAsync(reqId: String, payloadJson: String) {
        bridgeScope.launch {
            try {
                val parsed = if (payloadJson.isBlank()) JSONObject() else JSONObject(payloadJson)
                val res = ipcClient.callCtl(
                    "aiCompanionChat",
                    JSONObject().put("payload", parsed),
                    timeoutMs = 160_000L,
                )
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", AiCompanionClient.redactSecrets(t.message, null)),
                )
            }
        }
    }

    @JavascriptInterface
    fun listAiModelsAsync(reqId: String) {
        bridgeScope.launch {
            try {
                val res = ipcClient.callCtl(
                    "listAiModels",
                    timeoutMs = 35_000L,
                )
                completeAsyncCallback(reqId, true, res)
            } catch (t: Throwable) {
                completeAsyncCallback(
                    reqId,
                    false,
                    JSONObject().put("error", AiCompanionClient.redactSecrets(t.message, null)),
                )
            }
        }
    }

    @JavascriptInterface
    fun openExternalUrl(url: String): String {
        val safeUrl = ExternalUrlValidator.normalizeAllowedUrl(url) ?: run {
            val savedControlUrl = runCatching {
                ipcClient.callCtlSync("getVpnSettings", timeoutMs = 2_000L)
                    .optJSONObject("settings")
                    ?.optNullableString("tailscaleControlUrl")
            }.getOrNull()
            ExternalUrlValidator.normalizeAllowedUrl(url, allowedCustomOriginUrl = savedControlUrl)
        }
            ?: return JSONObject()
                .put("ok", false)
                .put("error", "URL rejected by external whitelist (only GitHub, Tailscale OAuth, or configured HTTPS Headscale control origin allowed)")
                .toString()
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl)).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val opened = host.openSystemIntent(intent)
        return JSONObject()
            .put("ok", opened)
            .apply {
                if (!opened) put("error", "Unable to open external browser")
            }
            .toString()
    }

    @JavascriptInterface
    fun setSystemBarStyle(isDark: Boolean) {
        mainHandler.post {
            if (!destroyed) {
                host.applySystemBarStyle(isDark)
            }
        }
    }

    private data class AppEntry(
        val packageName: String,
        val label: String,
        val isSystem: Boolean,
        val bypassed: Boolean,
    )

    companion object {
        private const val TAG = "PrismeConcordBridge"
        private const val MAX_CERT_PEM_CHARS = 65_536
        private const val MAX_PREFS_EXPORT_CHARS = 2 * 1024 * 1024
        private const val MAX_CLIPBOARD_BYTES = 16 * 1024
        private const val CLIPBOARD_READ_TIMEOUT_MS = 500L
        private const val MAX_APP_LABEL_LOOKUP = 64
        private const val MAX_PACKAGE_NAME_LEN = 255
        private val SAFE_PACKAGE_REGEX = Regex("^[a-zA-Z0-9._-]+$")

        internal fun truncateUtf8(text: String, maxBytes: Int): String {
            if (text.isEmpty() || maxBytes <= 0) return ""
            if (text.length * 4 <= maxBytes) return text
            val sb = StringBuilder(minOf(text.length, maxBytes))
            var usedBytes = 0
            var i = 0
            while (i < text.length) {
                val cp = text.codePointAt(i)
                val charCount = Character.charCount(cp)
                val utf8Len = when {
                    cp <= 0x7F -> 1
                    cp <= 0x7FF -> 2
                    cp <= 0xFFFF -> 3
                    else -> 4
                }
                if (usedBytes + utf8Len > maxBytes) break
                sb.append(text, i, i + charCount)
                usedBytes += utf8Len
                i += charCount
            }
            return sb.toString()
        }
    }
}
