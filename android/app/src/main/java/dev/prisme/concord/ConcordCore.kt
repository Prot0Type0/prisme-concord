package dev.prisme.concord

import android.content.ComponentCallbacks2
import android.content.Context
import android.os.Build
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

class ConcordRpcException(
    val code: Int,
    val kind: String?,
    override val message: String,
    val rawError: JSONObject? = null,
) : RuntimeException(message)

internal inline fun <T> runCatchingNonCancellation(block: () -> T): Result<T> {
    return try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (t: Throwable) {
        Result.failure(t)
    }
}

/**
 * Process-wide Concord embedded core controller.
 *
 * Maintains one dedicated internal control JSON-RPC 2.0 session for native Android operations
 * (`core.init`, `config.apply`, `tun.start/stop`, `network.update`, `core.setPressure`, etc.)
 * and vends isolated [WebRpcSession] instances for the WebView UI so request IDs and stream
 * subscriptions never collide or leak across page reloads.
 */
object ConcordCore {
    private const val TAG = "ConcordCore"
    private const val DEFAULT_TIMEOUT_MS = 15_000L

    private val coreScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val initLock = Any()
    private var inFlightInit: Deferred<Result<Unit>>? = null
    internal val configMutex = Mutex()

    @Volatile
    var isReady: Boolean = false
        private set

    @Volatile
    var lastInitError: String? = null
        private set

    @Volatile
    private var controlSessionId: Long = 0L

    private val nextRequestId = AtomicLong(1L)
    private val controlSessionGeneration = AtomicLong(0L)
    private val pendingCalls = ConcurrentHashMap<Long, CompletableDeferred<JSONObject>>()
    private val streamOpenCallbacks = ConcurrentHashMap<Long, (Long) -> Unit>()
    private val streamListeners = CopyOnWriteArrayList<(JSONObject) -> Unit>()
    private val controlSessionResetListeners = CopyOnWriteArrayList<(Long) -> Unit>()

    val currentControlSessionGeneration: Long
        get() = controlSessionGeneration.get()

    class WebRpcSession internal constructor(
        private val sessionId: Long,
        private val onMessage: (String) -> Boolean,
    ) {
        private val closed = AtomicBoolean(false)
        private val readyLock = Any()
        private var helloDone = false
        private val pendingBeforeHello = ArrayDeque<String>()

        internal fun handleIncoming(rawJson: String): Boolean {
            if (closed.get()) return false
            var failedPending: List<String>? = null
            val needsForward = synchronized(readyLock) {
                if (!helloDone) {
                    val obj = try {
                        JSONObject(rawJson)
                    } catch (_: Throwable) {
                        null
                    }
                    if (obj != null && obj.optNullableString("id") == "__prisme_web_hello__") {
                        val hasError = obj.has("error") && !obj.isNull("error")
                        if (hasError) {
                            Log.e(TAG, "WebRpcSession bootstrap core.hello failed: ${obj.opt("error")}")
                            failedPending = ArrayList(pendingBeforeHello)
                            pendingBeforeHello.clear()
                            // Close session so VpnIpcServer replaces it instead of wedging permanently.
                            closed.set(true)
                            false
                        } else {
                            helloDone = true
                            val sendFailures = ArrayList<String>()
                            var sessionBroken = false
                            while (pendingBeforeHello.isNotEmpty()) {
                                val queued = pendingBeforeHello.removeFirst()
                                if (sessionBroken) {
                                    sendFailures.add(queued)
                                } else {
                                    val sent = ConcordNative.nativeSend(
                                        sessionId,
                                        queued.toByteArray(Charsets.UTF_8),
                                    )
                                    if (!sent) {
                                        sessionBroken = true
                                        closed.set(true)
                                        sendFailures.add(queued)
                                    }
                                }
                            }
                            if (sendFailures.isNotEmpty()) {
                                failedPending = sendFailures
                            }
                            false
                        }
                    } else {
                        true
                    }
                } else {
                    true
                }
            }
            if (!failedPending.isNullOrEmpty()) {
                for (queued in failedPending!!) {
                    runCatching {
                        val req = JSONObject(queued)
                        if (req.has("id") && !req.isNull("id")) {
                            val errResp = JSONObject()
                                .put("jsonrpc", "2.0")
                                .put("id", req.get("id"))
                                .put(
                                    "error",
                                    JSONObject()
                                        .put("code", -32016)
                                        .put("message", "Concord web RPC session handshake failed")
                                        .put("data", JSONObject().put("kind", "unavailable")),
                                )
                            onMessage(errResp.toString())
                        }
                    }
                }
                return false
            }
            if (needsForward) {
                return onMessage(rawJson) && !closed.get()
            }
            return !closed.get()
        }

        internal fun bootstrapHello(): Boolean {
            val req = JSONObject()
                .put("jsonrpc", "2.0")
                .put("id", "__prisme_web_hello__")
                .put("method", "core.hello")
                .put(
                    "params",
                    JSONObject()
                        .put("protocol", JSONObject().put("min", 1).put("max", 1))
                        .put(
                            "client",
                            JSONObject()
                                .put("name", "prisme-concord-ui")
                                .put("version", BuildConfig.VERSION_NAME),
                        ),
                )
            return ConcordNative.nativeSend(sessionId, req.toString().toByteArray(Charsets.UTF_8))
        }

        fun isClosed(): Boolean = closed.get()

        fun send(rawJson: String): Boolean {
            if (closed.get()) return false
            val sendNow = synchronized(readyLock) {
                if (closed.get()) {
                    return false
                }
                if (!helloDone) {
                    if (pendingBeforeHello.size >= 64) {
                        return false
                    }
                    pendingBeforeHello.addLast(rawJson)
                    false
                } else {
                    true
                }
            }
            return if (sendNow) {
                ConcordNative.nativeSend(sessionId, rawJson.toByteArray(Charsets.UTF_8))
            } else {
                true
            }
        }

        fun close() {
            if (closed.compareAndSet(false, true)) {
                synchronized(readyLock) {
                    pendingBeforeHello.clear()
                }
                ConcordNative.nativeClose(sessionId)
            }
        }
    }

    data class StreamHandle(
        val requestId: Long,
        val subId: Long,
        val snapshot: JSONObject,
        val sessionGeneration: Long = 0L,
    )

    fun addNotificationListener(listener: (JSONObject) -> Unit) {
        streamListeners.add(listener)
    }

    fun removeNotificationListener(listener: (JSONObject) -> Unit) {
        streamListeners.remove(listener)
    }

    fun addControlSessionResetListener(listener: (Long) -> Unit) {
        controlSessionResetListeners.add(listener)
    }

    fun removeControlSessionResetListener(listener: (Long) -> Unit) {
        controlSessionResetListeners.remove(listener)
    }

    suspend fun ensureInitialized(context: Context): Result<Unit> {
        if (isReady && controlSessionId != 0L) {
            return Result.success(Unit)
        }
        val appContext = context.applicationContext
        val deferred = synchronized(initLock) {
            if (isReady && controlSessionId != 0L) {
                null
            } else {
                inFlightInit?.takeIf { it.isActive } ?: coreScope.async {
                    try {
                        bootstrapCoreLocked(appContext)
                    } finally {
                        synchronized(initLock) {
                            inFlightInit = null
                        }
                    }
                }.also { inFlightInit = it }
            }
        }
        return deferred?.await() ?: Result.success(Unit)
    }

    private suspend fun bootstrapCoreLocked(appContext: Context): Result<Unit> {
        if (isReady && controlSessionId != 0L) {
            return Result.success(Unit)
        }
        // Extract bundled GeoDB assets (geoip.metadb / GeoSite.dat / ASN.mmdb) before core.init
        // so even early compose/config applies before first VPN connect never stall on network.
        runCatching { GeoDbSeeder.seedFromBundledAssets(appContext) }

        val loadResult = ConcordNative.ensureLoaded()
        if (loadResult.isFailure) {
            val err = loadResult.exceptionOrNull()!!
            lastInitError = err.message ?: "Failed to load libconcord.so"
            return Result.failure(err)
        }

        val startRc = ConcordNative.nativeStart()
        if (startRc != 0) {
            val err = IllegalStateException("concord_start failed (rc=$startRc)")
            lastInitError = err.message
            return Result.failure(err)
        }

        if (controlSessionId == 0L) {
            val session = ConcordNative.nativeOpenCallback(object : ConcordNative.RpcMessageCallback {
                override fun onMessage(utf8Bytes: ByteArray): Boolean {
                    return try {
                        handleControlMessage(String(utf8Bytes, Charsets.UTF_8))
                        true
                    } catch (t: Throwable) {
                        Log.e(TAG, "Control session callback error", t)
                        true
                    }
                }
            })
            if (session == 0L) {
                val err = IllegalStateException("concord_open_callback returned 0")
                lastInitError = err.message
                return Result.failure(err)
            }
            controlSessionId = session
            controlSessionGeneration.incrementAndGet()
        }

        return try {
            call(
                method = "core.hello",
                params = JSONObject()
                    .put("protocol", JSONObject().put("min", 1).put("max", 1))
                    .put(
                        "client",
                        JSONObject()
                            .put("name", "prisme-concord-android")
                            .put("version", BuildConfig.VERSION_NAME),
                    ),
            )

            val homeDir = File(appContext.filesDir, "concord").apply { mkdirs() }
            call(
                method = "core.init",
                params = JSONObject()
                    .put("home", homeDir.absolutePath)
                    .put("sdkInt", Build.VERSION.SDK_INT),
            )
            isReady = true
            lastInitError = null
            (appContext as? PrismeApp)?.let { VpnIpcServer.ensureIdleProfileSyncedAfterBootstrap(it) }
            Result.success(Unit)
        } catch (t: Throwable) {
            Log.e(TAG, "Concord core bootstrap failed", t)
            resetControlSession()
            lastInitError = t.message ?: "Concord core initialization failed"
            Result.failure(t)
        }
    }

    private fun resetControlSession() {
        val old = controlSessionId
        controlSessionId = 0L
        isReady = false
        val newGeneration = controlSessionGeneration.incrementAndGet()
        if (old != 0L) {
            runCatching { ConcordNative.nativeClose(old) }
        }
        streamOpenCallbacks.clear()
        val err = IllegalStateException("Concord control session reset")
        for (key in pendingCalls.keys.toList()) {
            pendingCalls.remove(key)?.completeExceptionally(err)
        }
        for (listener in controlSessionResetListeners) {
            runCatching { listener(newGeneration) }
                .onFailure { Log.w(TAG, "Control session reset listener error: ${it.message}") }
        }
    }

    /**
     * Opens an isolated Concord RPC session for the WebView UI and performs `core.hello`.
     * Caller must invoke [WebRpcSession.close] on reload/teardown.
     */
    fun openWebSession(onMessage: (String) -> Boolean): WebRpcSession? {
        if (!isReady) return null
        val holder = AtomicReference<WebRpcSession?>(null)
        val sessionId = ConcordNative.nativeOpenCallback(object : ConcordNative.RpcMessageCallback {
            override fun onMessage(utf8Bytes: ByteArray): Boolean {
                return try {
                    val raw = String(utf8Bytes, Charsets.UTF_8)
                    val session = holder.get() ?: return true
                    session.handleIncoming(raw)
                } catch (t: Throwable) {
                    Log.e(TAG, "WebView session callback error", t)
                    true
                }
            }
        })
        if (sessionId == 0L) {
            return null
        }
        val session = WebRpcSession(sessionId, onMessage)
        holder.set(session)
        if (!session.bootstrapHello()) {
            session.close()
            return null
        }
        return session
    }

    suspend fun call(
        method: String,
        params: JSONObject? = null,
        timeoutMs: Long = DEFAULT_TIMEOUT_MS,
    ): JSONObject {
        currentCoroutineContext().ensureActive()
        val session = controlSessionId
        if (session == 0L) {
            throw IllegalStateException("Concord control session is not open")
        }
        val id = nextRequestId.getAndIncrement()
        val deferred = CompletableDeferred<JSONObject>()
        pendingCalls[id] = deferred

        val req = JSONObject()
            .put("jsonrpc", "2.0")
            .put("id", id)
            .put("method", method)
        if (params != null) {
            req.put("params", params)
        }

        val sent = ConcordNative.nativeSend(session, req.toString().toByteArray(Charsets.UTF_8))
        if (!sent) {
            pendingCalls.remove(id)
            if (controlSessionId == session) {
                resetControlSession()
            }
            throw IllegalStateException("concord_send failed for method=$method")
        }

        return try {
            withTimeout(timeoutMs) {
                deferred.await()
            }
        } catch (e: TimeoutCancellationException) {
            sendCancelNotification(session, id)
            throw ConcordRpcException(
                code = -32015,
                kind = "timeout",
                message = "RPC $method timed out after ${timeoutMs}ms",
            )
        } catch (e: CancellationException) {
            sendCancelNotification(session, id)
            throw e
        } finally {
            pendingCalls.remove(id)
        }
    }

    suspend fun openStream(
        method: String,
        params: JSONObject,
        timeoutMs: Long = DEFAULT_TIMEOUT_MS,
        onSubReady: ((Long) -> Unit)? = null,
    ): StreamHandle {
        currentCoroutineContext().ensureActive()
        val session = controlSessionId
        val sessionGen = controlSessionGeneration.get()
        if (session == 0L) {
            throw IllegalStateException("Concord control session is not open")
        }
        val id = nextRequestId.getAndIncrement()
        val deferred = CompletableDeferred<JSONObject>()
        if (onSubReady != null) {
            streamOpenCallbacks[id] = onSubReady
        }
        pendingCalls[id] = deferred

        val req = JSONObject()
            .put("jsonrpc", "2.0")
            .put("id", id)
            .put("method", method)
            .put("params", params)

        val sent = ConcordNative.nativeSend(session, req.toString().toByteArray(Charsets.UTF_8))
        if (!sent) {
            pendingCalls.remove(id)
            streamOpenCallbacks.remove(id)
            if (controlSessionId == session) {
                resetControlSession()
            }
            throw IllegalStateException("concord_send failed for stream method=$method")
        }

        val result = try {
            withTimeout(timeoutMs) {
                deferred.await()
            }
        } catch (e: TimeoutCancellationException) {
            sendCancelNotification(session, id)
            throw ConcordRpcException(
                code = -32015,
                kind = "timeout",
                message = "Stream RPC $method timed out after ${timeoutMs}ms",
            )
        } catch (e: CancellationException) {
            sendCancelNotification(session, id)
            throw e
        } finally {
            pendingCalls.remove(id)
            streamOpenCallbacks.remove(id)
        }

        val subId = result.optLong("sub", 0L)
        if (subId == 0L) {
            throw IllegalStateException("Stream $method returned invalid sub id")
        }
        val snapshot = result.optJSONObject("snapshot") ?: JSONObject()
        return StreamHandle(
            requestId = id,
            subId = subId,
            snapshot = snapshot,
            sessionGeneration = sessionGen,
        )
    }

    fun sendStreamCredit(subId: Long, n: Int = 1) {
        val session = controlSessionId
        if (session == 0L || subId == 0L || n <= 0) return
        val notif = JSONObject()
            .put("jsonrpc", "2.0")
            .put("method", "$/credit")
            .put("params", JSONObject().put("sub", subId).put("n", n))
        ConcordNative.nativeSend(session, notif.toString().toByteArray(Charsets.UTF_8))
    }

    fun cancelStream(requestId: Long) {
        val session = controlSessionId
        if (session == 0L || requestId == 0L) return
        sendCancelNotification(session, requestId)
    }

    private fun sendCancelNotification(session: Long, requestId: Long) {
        val notif = JSONObject()
            .put("jsonrpc", "2.0")
            .put("method", "$/cancel")
            .put("params", JSONObject().put("id", requestId))
        ConcordNative.nativeSend(session, notif.toString().toByteArray(Charsets.UTF_8))
    }

    private fun handleControlMessage(rawJson: String) {
        val obj = JSONObject(rawJson)
        if (obj.has("id") && !obj.isNull("id")) {
            val id = obj.optLong("id", -1L)
            val deferred = pendingCalls.remove(id)
            val onSubReady = streamOpenCallbacks.remove(id)
            if (deferred != null) {
                if (obj.has("error") && !obj.isNull("error")) {
                    val err = obj.getJSONObject("error")
                    val code = err.optInt("code", -32603)
                    val msg = err.optNullableString("message") ?: "RPC error"
                    val kind = err.optJSONObject("data")?.optNullableString("kind")
                    deferred.completeExceptionally(ConcordRpcException(code, kind, msg, err))
                } else {
                    val result = obj.optJSONObject("result") ?: JSONObject()
                    val subId = result.optLong("sub", 0L)
                    if (subId != 0L && onSubReady != null) {
                        runCatching { onSubReady(subId) }
                    }
                    deferred.complete(result)
                }
            }
            return
        }

        // Stream notification ($/event)
        for (listener in streamListeners) {
            try {
                listener(obj)
            } catch (t: Throwable) {
                Log.w(TAG, "Stream listener error", t)
            }
        }
    }

    suspend fun applyConfig(profilePath: String): JSONObject {
        return configMutex.withLock {
            applyConfigLocked(profilePath)
        }
    }

    internal suspend fun applyConfigLocked(profilePath: String): JSONObject {
        val params = JSONObject().put(
            "source",
            JSONObject().put(
                "whole",
                JSONObject().put("path", profilePath),
            ),
        )
        // First-time config.apply may download GeoIP/GeoSite databases and rule-providers.
        return call("config.apply", params, timeoutMs = 180_000L)
    }

    internal suspend fun applyEmptyFallbackLocked(reason: String = "No active profile"): JSONObject {
        val params = JSONObject().put(
            "source",
            JSONObject().put(
                "fallback",
                JSONObject().put("reason", reason),
            ),
        )
        return call("config.apply", params, timeoutMs = 15_000L)
    }

    /**
     * Applies the active profile YAML either directly (`source.whole` when Tailscale is disabled,
     * ensuring 0 B Go runtime overhead) or via `source.compose` injecting `/mesh/tailscale` when
     * Tailscale is enabled.
     */
    suspend fun applyProfileForSettings(
        profilePath: String,
        settings: VpnSettings,
        tailscaleAuthKey: String?,
    ): JSONObject {
        return configMutex.withLock {
            applyProfileForSettingsLocked(profilePath, settings, tailscaleAuthKey)
        }
    }

    internal suspend fun applyProfileForSettingsLocked(
        profilePath: String,
        settings: VpnSettings,
        tailscaleAuthKey: String?,
    ): JSONObject {
        if (!settings.tailscaleEnabled) {
            return applyConfigLocked(profilePath)
        }
        val emptyCompose = JSONObject()
            .put("source", JSONObject().put("inbounds", true).put("system", true))
            .put("host-effects", true)
            .put("patch", JSONArray())
        return applyComposeLocked(
            profilePath = profilePath,
            composeInput = emptyCompose,
            settings = settings,
            tailscaleAuthKey = tailscaleAuthKey,
        )
    }

    /**
     * Applies a declarative Concord Compose recipe over the active profile YAML via
     * `config.apply` (`ApplySource::Compose`) so profiles loaded as `whole` work without `NoRecipe`.
     */
    suspend fun applyCompose(
        profilePath: String,
        composeInput: JSONObject,
        settings: VpnSettings,
        tailscaleAuthKey: String? = null,
    ): JSONObject {
        return configMutex.withLock {
            applyComposeLocked(profilePath, composeInput, settings, tailscaleAuthKey)
        }
    }

    internal fun buildComposeRecipeJson(
        profilePath: String,
        composeInput: JSONObject,
        settings: VpnSettings,
        tailscaleAuthKey: String? = null,
    ): JSONObject {
        val inSource = composeInput.optJSONObject("source")
        val sourceObj = JSONObject().put("path", profilePath)
        if (inSource != null) {
            if (inSource.has("inbounds") && !inSource.isNull("inbounds")) {
                sourceObj.put("inbounds", inSource.optBoolean("inbounds", true))
            }
            if (inSource.has("system") && !inSource.isNull("system")) {
                sourceObj.put("system", inSource.optBoolean("system", true))
            }
        }

        // Always enforce Concord provider path confinement under home/providers/.
        val recipeObj = JSONObject()
            .put("source", sourceObj)
            .put("providers", "providers")
        val hasKebabHostEffects = composeInput.has("host-effects") && !composeInput.isNull("host-effects")
        val hasCamelHostEffects = composeInput.has("hostEffects") && !composeInput.isNull("hostEffects")
        if (hasKebabHostEffects) {
            recipeObj.put("host-effects", composeInput.optBoolean("host-effects", true))
        } else if (hasCamelHostEffects) {
            recipeObj.put("host-effects", composeInput.optBoolean("hostEffects", true))
        }

        val mergedPatches = JSONArray()
        var hasExplicitTailscalePatch = false
        val patchArr = composeInput.optJSONArray("patch")
        if (patchArr != null) {
            for (i in 0 until patchArr.length()) {
                val entry = patchArr.opt(i) ?: continue
                if (entry is JSONObject && entry.optNullableString("path") == "/mesh/tailscale") {
                    hasExplicitTailscalePatch = true
                }
                mergedPatches.put(entry)
            }
        }
        if (settings.tailscaleEnabled && !hasExplicitTailscalePatch) {
            mergedPatches.put(
                JSONObject()
                    .put("op", "replace")
                    .put("path", "/mesh/tailscale")
                    .put("value", settings.toTailscaleMeshConfigJson(tailscaleAuthKey)),
            )
        }
        if (mergedPatches.length() > 0) {
            recipeObj.put("patch", mergedPatches)
        }
        return recipeObj
    }

    internal suspend fun applyComposeLocked(
        profilePath: String,
        composeInput: JSONObject,
        settings: VpnSettings,
        tailscaleAuthKey: String? = null,
    ): JSONObject {
        val recipeObj = buildComposeRecipeJson(
            profilePath = profilePath,
            composeInput = composeInput,
            settings = settings,
            tailscaleAuthKey = tailscaleAuthKey,
        )

        val composeApply = JSONObject()
            .put("compose", recipeObj)
            .put("options", settings.toCoreOptionsJson())
        if (settings.tailscaleEnabled) {
            composeApply.put(
                "tailscaleInbound",
                JSONObject()
                    .put("tcp", JSONArray())
                    .put("udp", JSONArray()),
            )
        }

        val params = JSONObject().put(
            "source",
            JSONObject().put("compose", composeApply),
        )
        return call("config.apply", params, timeoutMs = 180_000L)
    }

    suspend fun patchMode(mode: String): JSONObject {
        return configMutex.withLock {
            call("config.patch", JSONObject().put("mode", mode))
        }
    }

    suspend fun patchConfig(patch: JSONObject): JSONObject {
        return configMutex.withLock {
            call("config.patch", patch)
        }
    }

    internal suspend fun patchConfigLocked(patch: JSONObject): JSONObject {
        return call("config.patch", patch)
    }

    suspend fun generalConfig(): JSONObject {
        return call("config.general", JSONObject())
    }

    suspend fun engineStateSnapshot(timeoutMs: Long = 4_000L): JSONObject {
        val handle = openStream(
            method = "engine.state",
            params = JSONObject().put("credit", 1),
            timeoutMs = timeoutMs,
        )
        cancelStream(handle.requestId)
        return handle.snapshot
    }

    suspend fun engineStart(): JSONObject {
        return call("engine.start", JSONObject())
    }

    suspend fun engineStop(): JSONObject {
        return call("engine.stop", JSONObject())
    }

    suspend fun tunStart(
        handle: Long,
        mtu: Int,
        addresses: List<String>,
        dns: List<String>,
    ): JSONObject {
        val params = JSONObject()
            .put(
                "source",
                JSONObject()
                    .put("kind", "inherited")
                    .put("handle", handle),
            )
            .put("mtu", mtu)
            .put("address", JSONArray(addresses))
            .put("dns", JSONArray(dns))
        return call("tun.start", params, timeoutMs = 20_000L)
    }

    suspend fun tunStop(): JSONObject {
        return call("tun.stop", JSONObject(), timeoutMs = 8_000L)
    }

    suspend fun setPressure(level: Int): JSONObject {
        val clamped = level.coerceIn(0, 3)
        return call("core.setPressure", JSONObject().put("level", clamped), timeoutMs = 5_000L)
    }

    suspend fun releaseMemory(): JSONObject {
        return call("core.releaseMemory", JSONObject(), timeoutMs = 5_000L)
    }

    suspend fun networkUpdate(dnsServers: List<String>?, interfaceChanged: Boolean): JSONObject {
        val params = JSONObject().put("interfaceChanged", interfaceChanged)
        if (dnsServers != null) {
            params.put("dnsServers", JSONArray(dnsServers))
        }
        return call("network.update", params, timeoutMs = 5_000L)
    }

    suspend fun lastWarnings(): JSONObject {
        return call("core.lastWarnings", JSONObject())
    }

    /**
     * Maps Android [ComponentCallbacks2] trim levels to Concord's 0..=3 memory pressure scale.
     */
    @Suppress("DEPRECATION")
    fun mapTrimMemoryToPressure(trimLevel: Int): Int {
        return when (trimLevel) {
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
            ComponentCallbacks2.TRIM_MEMORY_COMPLETE -> 3
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW,
            ComponentCallbacks2.TRIM_MEMORY_BACKGROUND,
            ComponentCallbacks2.TRIM_MEMORY_MODERATE -> 2
            ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN,
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE -> 1
            else -> 0
        }
    }
}
