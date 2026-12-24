package dev.prisme.concord

import android.content.Context
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Process
import android.system.Os
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

data class LocalProxyEndpoint(
    val port: Int = 0,
    val basicAuthHeader: String? = null,
)

/**
 * UID-authenticated LocalServerSocket IPC server hosted inside the `:vpn` process.
 *
 * Security & memory invariants:
 * - Every accepted peer is strictly verified with `socket.peerCredentials.uid == Process.myUid()`
 *   before any byte is read.
 * - Each connected UI client owns an isolated [ConcordCore.WebRpcSession] that is automatically
 *   closed on socket EOF so background `:vpn` immediately stops UI-only telemetry streams and
 *   trims idle pools when the UI closes.
 * - Outbound IPC writes run on a dedicated daemon writer thread backed by a bounded queue so a
 *   stalled/frozen UI process can never block Concord's Tokio JNI callback thread.
 * - All ProfileStore and VpnSettingsStore mutations happen strictly here in `:vpn`.
 */
object VpnIpcServer {
    private const val TAG = "VpnIpcServer"
    private const val SEND_QUEUE_CAPACITY = 256
    private const val MAX_PRE_READY_RPC_QUEUE = 64
    private const val STALE_STAGED_FILE_AGE_MS = 10L * 60L * 1000L
    private const val LOOPBACK_PROXY_PROVISION_ATTEMPTS = 3
    private const val LOOPBACK_TCP_PROBE_TIMEOUT_MS = 500
    private const val MAX_RPC_STRING_ID_CHARS = 512
    private val QUEUE_POISON = ByteArray(0)
    private val VALID_TUNNEL_MODES = setOf("rule", "global", "direct")
    private val STAGED_PROFILE_FILE_REGEX = Regex("^profile_import_[a-fA-F0-9]{16,64}\\.tmp$")
    private val LOOPBACK_IPV4_BYTES = byteArrayOf(127, 0, 0, 1)
    private const val LOOPBACK_IPV4_INT = 0x7F000001L
    private val PERSISTENT_CTL_COMMANDS = setOf(
        "updateVpnSettings",
        "setTailscaleAuthKey",
        "setAiApiKey",
        "applyCompose",
        "importProfileUrl",
        "importProfileYaml",
        "importProfileStaged",
        "refreshProfile",
        "selectProfile",
        "deleteProfile",
        "setBypassPackages",
    )
    private val COMPOSE_YAML_KEY_TO_PATCH_KEY = mapOf(
        "ipv6" to "ipv6",
        "log-level" to "logLevel",
        "find-process-mode" to "findProcessMode",
        "unified-delay" to "unifiedDelay",
        "tcp-concurrent" to "tcpConcurrent",
        "allow-lan" to "allowLan",
        "mixed-port" to "mixedPort",
    )

    private val started = AtomicBoolean(false)
    private val activeClients = AtomicInteger(0)
    private val idleSyncSeq = AtomicLong(0L)
    private val lastBootstrapSyncedGeneration = AtomicLong(0L)
    private val deferredIdleSyncPending = AtomicBoolean(false)
    private val serverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    internal enum class IdleSettingsSyncAction {
        NONE,
        PATCH_CORE,
        REAPPLY_ACTIVE_PROFILE,
        DEFER_UNTIL_STOPPED,
    }

    internal class MemoryPressureController(
        private val isReady: () -> Boolean,
        private val setPressure: suspend (Int) -> Unit,
        private val releaseMemory: suspend () -> Unit,
        private val onError: (String, Throwable) -> Unit = { _, _ -> },
    ) {
        private val mutex = Mutex()
        private val nextSeq = AtomicLong(0L)
        private var lastAppliedSeq = 0L
        private var lastAppliedLevel = -1
        private var lastAppliedReleased = false

        fun allocateSeq(): Long = nextSeq.incrementAndGet()

        suspend fun apply(
            level: Int,
            release: Boolean = false,
            seq: Long = allocateSeq(),
            guard: () -> Boolean = { true },
        ): Boolean {
            val clamped = level.coerceIn(0, 3)
            val willRelease = release || clamped >= 2
            return mutex.withLock {
                if (seq <= 0L || !guard() || !isReady()) {
                    return@withLock false
                }
                if (seq <= lastAppliedSeq) {
                    // Reject duplicate sequences and stale lower/equal severity updates, but never
                    // drop an out-of-order higher-severity pressure or emergency release when a
                    // lower-severity / non-releasing call raced into the mutex first.
                    val escalatesSeverity = seq < lastAppliedSeq && (
                        clamped > lastAppliedLevel || (willRelease && !lastAppliedReleased)
                    )
                    if (!escalatesSeverity) {
                        return@withLock false
                    }
                }
                if (seq > lastAppliedSeq) {
                    lastAppliedSeq = seq
                    lastAppliedLevel = clamped
                    lastAppliedReleased = willRelease
                } else {
                    lastAppliedLevel = maxOf(lastAppliedLevel, clamped)
                    lastAppliedReleased = lastAppliedReleased || willRelease
                }
                runCatchingNonCancellation { setPressure(clamped) }
                    .onFailure { onError("core.setPressure($clamped)", it) }
                if (willRelease) {
                    runCatchingNonCancellation { releaseMemory() }
                        .onFailure { onError("core.releaseMemory()", it) }
                }
                true
            }
        }
    }

    private val pressureController = MemoryPressureController(
        isReady = { ConcordCore.isReady },
        setPressure = { level -> ConcordCore.setPressure(level) },
        releaseMemory = { ConcordCore.releaseMemory() },
        onError = { op, err -> Log.w(TAG, "$op failed: ${err.message}") },
    )

    internal suspend fun applyMemoryPressure(
        level: Int,
        release: Boolean = false,
        seq: Long = pressureController.allocateSeq(),
        guard: () -> Boolean = { true },
    ): Boolean {
        return pressureController.apply(
            level = level,
            release = release,
            seq = seq,
            guard = guard,
        )
    }

    internal fun submitMemoryPressureAsync(
        level: Int,
        release: Boolean = false,
        guard: () -> Boolean = { true },
    ) {
        if (!ConcordCore.isReady) return
        val seq = pressureController.allocateSeq()
        serverScope.launch {
            pressureController.apply(
                level = level,
                release = release,
                seq = seq,
                guard = guard,
            )
        }
    }

    private val autoProvisionLock = Any()
    private var autoProvisionedMixedPort: Int = 0
    private var preAutoProvisionBindAddress: String? = null
    private val hostCredentialLock = Any()

    @Volatile
    private var hostCredentialPair: Pair<String, String>? = null

    @Volatile
    private var installedHostCredentialGeneration: Long = -1L

    @Volatile
    private var serverSocket: LocalServerSocket? = null

    @Volatile
    private var boundServerSocket: LocalSocket? = null

    fun ensureStarted(context: Context) {
        val app = context.applicationContext as PrismeApp
        if (!app.isVpnProcess) {
            Log.w(TAG, "Ignoring VpnIpcServer.ensureStarted outside :vpn process")
            return
        }
        if (!started.compareAndSet(false, true)) {
            return
        }
        cleanupStaleStagedProfileFiles(app)

        val acceptThread = Thread({
            var restartBackoffMs = 500L
            try {
                while (true) {
                    var rawSock: LocalSocket? = null
                    var boundOk = false
                    try {
                        val socketFile = VpnIpcProtocol.resolveSocketFile(app)
                        if (socketFile.exists()) {
                            socketFile.delete()
                        }
                        rawSock = LocalSocket(LocalSocket.SOCKET_STREAM)
                        rawSock.bind(
                            LocalSocketAddress(
                                socketFile.absolutePath,
                                LocalSocketAddress.Namespace.FILESYSTEM,
                            ),
                        )
                        runCatching { Os.chmod(socketFile.absolutePath, 0x180) } // 0600 owner-only
                        val srv = LocalServerSocket(rawSock.fileDescriptor)
                        boundServerSocket = rawSock
                        serverSocket = srv
                        boundOk = true
                        restartBackoffMs = 500L
                        Log.i(TAG, "IPC server listening on filesystem:${socketFile.absolutePath}")
                        while (true) {
                            val client = try {
                                srv.accept()
                            } catch (t: Throwable) {
                                Log.w(TAG, "LocalServerSocket.accept stopped: ${t.message}")
                                break
                            }
                            handleAcceptedSocket(app, client)
                        }
                    } catch (t: Throwable) {
                        Log.e(TAG, "VpnIpcServer accept loop error", t)
                    } finally {
                        runCatching { serverSocket?.close() }
                        runCatching { rawSock?.close() }
                        boundServerSocket = null
                        serverSocket = null
                    }
                    try {
                        Thread.sleep(if (boundOk) 500L else restartBackoffMs)
                    } catch (_: InterruptedException) {
                        break
                    }
                    restartBackoffMs = (restartBackoffMs * 2).coerceAtMost(5_000L)
                }
            } finally {
                started.set(false)
            }
        }, "prisme-vpn-ipc-accept")
        acceptThread.isDaemon = true
        acceptThread.start()
    }

    private fun cleanupStaleStagedProfileFiles(app: PrismeApp, excludeFileName: String? = null) {
        serverScope.launch {
            runCatching {
                val cutoff = System.currentTimeMillis() - STALE_STAGED_FILE_AGE_MS
                app.cacheDir.listFiles()?.forEach { file ->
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
    }

    private fun handleAcceptedSocket(app: PrismeApp, client: LocalSocket) {
        val authorized = try {
            val creds = client.peerCredentials
            creds != null && creds.uid == Process.myUid()
        } catch (t: Throwable) {
            Log.w(TAG, "Failed reading peerCredentials: ${t.message}")
            false
        }
        if (!authorized) {
            Log.w(TAG, "Rejected unauthorized IPC peer connection")
            runCatching { client.close() }
            return
        }

        val worker = Thread({
            serveClient(app, client)
        }, "prisme-vpn-ipc-client")
        worker.isDaemon = true
        worker.start()
    }

    private fun serveClient(app: PrismeApp, client: LocalSocket) {
        activeClients.incrementAndGet()
        val clientScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val clientClosed = AtomicBoolean(false)
        val writeLock = Any()
        val sessionLock = Any()
        val preReadyLock = Any()
        val preReadyQueue = ArrayDeque<String>()
        var preReadyDraining = false
        var preReadyDrainJob: Job? = null
        val pendingModePatches = ConcurrentHashMap<String, String>()
        var webSession: ConcordCore.WebRpcSession? = null
        val sendQueue = LinkedBlockingQueue<ByteArray>(SEND_QUEUE_CAPACITY)
        var writerThread: Thread? = null
        var statePushJob: Job? = null
        var coreReadyPushJob: Job? = null

        try {
            val input = DataInputStream(BufferedInputStream(client.inputStream, 32 * 1024))
            val output = DataOutputStream(BufferedOutputStream(client.outputStream, 32 * 1024))

            writerThread = Thread({
                try {
                    while (!clientClosed.get()) {
                        val frameBytes = sendQueue.take()
                        if (frameBytes === QUEUE_POISON || clientClosed.get()) break
                        VpnIpcProtocol.writeFrameBytes(output, writeLock, frameBytes)
                    }
                } catch (_: Throwable) {
                    clientClosed.set(true)
                    runCatching { client.shutdownInput() }
                    runCatching { client.shutdownOutput() }
                    runCatching { client.close() }
                }
            }, "prisme-vpn-ipc-writer").apply {
                isDaemon = true
                start()
            }

            fun sendEnvelope(obj: JSONObject): Boolean {
                if (clientClosed.get()) return false
                val encodedBytes = encodeBoundedFrameBytes(obj) ?: return true
                if (!sendQueue.offer(encodedBytes)) {
                    Log.w(TAG, "IPC send queue saturated ($SEND_QUEUE_CAPACITY frames); disconnecting stalled peer")
                    if (clientClosed.compareAndSet(false, true)) {
                        sendQueue.clear()
                        sendQueue.offer(QUEUE_POISON)
                        runCatching { client.shutdownInput() }
                        runCatching { client.shutdownOutput() }
                        runCatching { client.close() }
                    }
                    return false
                }
                return true
            }

            fun openOrGetSession(): ConcordCore.WebRpcSession? {
                if (!ConcordCore.isReady || clientClosed.get()) return null
                synchronized(sessionLock) {
                    if (clientClosed.get()) return null
                    webSession?.let { existing ->
                        if (!existing.isClosed()) return existing
                        webSession = null
                    }
                    val created = ConcordCore.openWebSession { rawJson ->
                        if (clientClosed.get()) {
                            false
                        } else {
                            // Confirm mode snapshot update only after Concord accepts config.patch.
                            if (pendingModePatches.isNotEmpty()) {
                                runCatching {
                                    val resp = JSONObject(rawJson)
                                    if (resp.has("id") && !resp.isNull("id")) {
                                        val idKey = resp.get("id").toString()
                                        val pendingMode = pendingModePatches.remove(idKey)
                                        if (pendingMode != null && (!resp.has("error") || resp.isNull("error"))) {
                                            PrismeVpnService.updateMode(pendingMode)
                                        }
                                    }
                                }
                            }
                            val frame = JSONObject()
                                .put("type", "rpc")
                                .put("payload", rawJson)
                            sendEnvelope(frame)
                        }
                    }
                    webSession = created
                    return created
                }
            }

            fun resetSession() {
                pendingModePatches.clear()
                synchronized(preReadyLock) {
                    preReadyQueue.clear()
                }
                synchronized(sessionLock) {
                    webSession?.close()
                    webSession = null
                }
                if (!clientClosed.get() && ConcordCore.isReady) {
                    openOrGetSession()
                }
            }

            fun dispatchToSession(rawJson: String) {
                trackPendingModePatch(rawJson, pendingModePatches)
                val session = openOrGetSession()
                if (session == null) {
                    replySyntheticRpcError(
                        rawJson,
                        ConcordCore.lastInitError ?: "Concord core is not ready",
                        ::sendEnvelope,
                    )
                    return
                }
                if (!session.send(rawJson)) {
                    if (session.isClosed()) {
                        resetSession()
                        val retrySession = openOrGetSession()
                        if (retrySession == null || !retrySession.send(rawJson)) {
                            replySyntheticRpcError(rawJson, "Failed to enqueue message onto Concord session", ::sendEnvelope)
                        }
                    } else {
                        replySyntheticRpcError(rawJson, "Concord session handshake queue is full", ::sendEnvelope)
                    }
                }
            }

            var schedulePreReadyDrain: (() -> Unit)? = null
            schedulePreReadyDrain = {
                preReadyDrainJob = clientScope.launch {
                    try {
                        val init = runCatchingNonCancellation { ConcordCore.ensureInitialized(app) }
                            .getOrElse { Result.failure(it) }
                        while (!clientClosed.get()) {
                            val next = synchronized(preReadyLock) {
                                if (preReadyQueue.isEmpty()) {
                                    null
                                } else {
                                    preReadyQueue.removeFirst()
                                }
                            } ?: break
                            runCatchingNonCancellation {
                                if (init.isSuccess) {
                                    dispatchToSession(next)
                                } else {
                                    replySyntheticRpcError(
                                        next,
                                        ConcordCore.lastInitError ?: "Concord core is not ready",
                                        ::sendEnvelope,
                                    )
                                }
                            }.onFailure { t ->
                                Log.w(TAG, "Pre-ready RPC dispatch error: ${t.message}")
                            }
                        }
                    } finally {
                        val shouldReschedule = synchronized(preReadyLock) {
                            if (!clientClosed.get() && clientScope.isActive && preReadyQueue.isNotEmpty()) {
                                true
                            } else {
                                preReadyDraining = false
                                false
                            }
                        }
                        if (shouldReschedule) {
                            try {
                                schedulePreReadyDrain?.invoke()
                            } catch (t: Throwable) {
                                synchronized(preReadyLock) {
                                    preReadyDraining = false
                                }
                                throw t
                            }
                        }
                    }
                }
            }

            fun enqueuePreReadyRpc(rawJson: String) {
                var accepted = true
                var startDrain = false
                synchronized(preReadyLock) {
                    if (preReadyQueue.size >= MAX_PRE_READY_RPC_QUEUE) {
                        accepted = false
                    } else {
                        preReadyQueue.addLast(rawJson)
                        if (!preReadyDraining) {
                            preReadyDraining = true
                            startDrain = true
                        }
                    }
                }
                if (!accepted) {
                    replySyntheticRpcError(rawJson, "Concord core initialization queue is full", ::sendEnvelope)
                    return
                }
                if (startDrain) {
                    try {
                        schedulePreReadyDrain?.invoke()
                    } catch (t: Throwable) {
                        synchronized(preReadyLock) {
                            preReadyDraining = false
                        }
                        throw t
                    }
                }
            }

            statePushJob = clientScope.launch {
                PrismeVpnService.stateFlow.collect { snapshot ->
                    val enriched = enrichSnapshot(app, snapshot)
                    sendEnvelope(
                        JSONObject()
                            .put("type", "event")
                            .put("name", "vpnState")
                            .put("data", enriched.toJson()),
                    )
                }
            }

            coreReadyPushJob = clientScope.launch {
                val initResult = ConcordCore.ensureInitialized(app)
                if (clientClosed.get()) return@launch
                if (initResult.isSuccess) {
                    openOrGetSession()
                    ensureIdleProfileSyncedAfterBootstrap(app)
                }
                sendEnvelope(
                    JSONObject()
                        .put("type", "event")
                        .put("name", "coreReady")
                        .put(
                            "data",
                            JSONObject()
                                .put("ready", initResult.isSuccess)
                                .put("error", ConcordCore.lastInitError ?: JSONObject.NULL),
                        ),
                )
            }

            while (!clientClosed.get()) {
                val frameStr = VpnIpcProtocol.readFrame(input) ?: break
                val env = try {
                    JSONObject(frameStr)
                } catch (_: Throwable) {
                    continue
                }
                when (env.optNullableString("type")) {
                    "rpc" -> {
                        val payload = env.optNullableString("payload") ?: continue
                        val dispatchDirect = synchronized(preReadyLock) {
                            !preReadyDraining && preReadyQueue.isEmpty() && ConcordCore.isReady
                        }
                        if (dispatchDirect) {
                            dispatchToSession(payload)
                        } else {
                            enqueuePreReadyRpc(payload)
                        }
                    }
                    "rpcReset" -> {
                        resetSession()
                    }
                    "ctl" -> {
                        val id = env.optLong("id", 0L)
                        val cmd = env.optNullableString("cmd") ?: continue
                        val params = env.optJSONObject("params") ?: JSONObject()
                        val execScope = if (cmd in PERSISTENT_CTL_COMMANDS) serverScope else clientScope
                        execScope.launch {
                            val reply = handleControlCommand(app, id, cmd, params)
                            if (!clientClosed.get()) {
                                sendEnvelope(reply)
                            }
                        }
                    }
                }
            }
        } catch (t: Throwable) {
            Log.d(TAG, "IPC client disconnected: ${t.message}")
        } finally {
            clientClosed.set(true)
            sendQueue.clear()
            sendQueue.offer(QUEUE_POISON)
            runCatching { client.shutdownInput() }
            runCatching { client.shutdownOutput() }
            writerThread?.interrupt()
            statePushJob?.cancel()
            coreReadyPushJob?.cancel()
            preReadyDrainJob?.cancel()
            clientScope.cancel()
            pendingModePatches.clear()
            synchronized(sessionLock) {
                webSession?.close()
                webSession = null
            }
            runCatching { client.close() }

            if (activeClients.updateAndGet { (it - 1).coerceAtLeast(0) } == 0) {
                onAllUiClientsDisconnected(app)
            }
        }
    }

    private fun trackPendingModePatch(rawJson: String, pendingModePatches: ConcurrentHashMap<String, String>) {
        runCatching {
            val parsed = JSONObject(rawJson)
            if (parsed.optNullableString("method") == "config.patch" &&
                parsed.has("id") && !parsed.isNull("id")
            ) {
                val mode = parsed.optJSONObject("params")?.optNullableString("mode")
                if (mode != null && mode in VALID_TUNNEL_MODES) {
                    if (pendingModePatches.size >= 64) {
                        pendingModePatches.clear()
                    }
                    pendingModePatches[parsed.get("id").toString()] = mode
                }
            }
        }
    }

    private fun replySyntheticRpcError(
        rawJson: String,
        errorMessage: String,
        sendEnvelope: (JSONObject) -> Boolean,
    ) {
        runCatching {
            val req = JSONObject(rawJson)
            if (!req.has("id") || req.isNull("id")) return
            val errResp = JSONObject()
                .put("jsonrpc", "2.0")
                .put("id", req.get("id"))
                .put(
                    "error",
                    JSONObject()
                        .put("code", -32016)
                        .put("message", errorMessage)
                        .put("data", JSONObject().put("kind", "unavailable")),
                )
            sendEnvelope(JSONObject().put("type", "rpc").put("payload", errResp.toString()))
        }
    }

    private suspend fun handleControlCommand(
        app: PrismeApp,
        id: Long,
        cmd: String,
        params: JSONObject,
    ): JSONObject {
        val profileStore = app.profileStore
        val settingsStore = app.vpnSettingsStore
        return try {
            val data: JSONObject = when (cmd) {
                "getStatus" -> {
                    if (!ConcordCore.isReady && ConcordCore.lastInitError == null) {
                        ConcordCore.ensureInitialized(app)
                    }
                    if (ConcordCore.isReady) {
                        ensureIdleProfileSyncedAfterBootstrap(app)
                    }
                    val enriched = enrichSnapshot(app, PrismeVpnService.stateFlow.value)
                    JSONObject()
                        .put("rpcReady", ConcordCore.isReady)
                        .put("coreError", ConcordCore.lastInitError ?: JSONObject.NULL)
                        .put("vpn", enriched.toJson())
                        .put("activeProfileId", enriched.activeProfileId ?: JSONObject.NULL)
                }
                "listProfiles" -> {
                    JSONObject().put("profiles", profileStore.listProfilesJson())
                }
                "importProfileUrl" -> {
                    val name = params.optNullableString("name") ?: ""
                    val url = params.optNullableString("url")
                        ?: throw IllegalArgumentException("URL is required")
                    val failClosed = isVpnActiveOrTransitioning()
                    val proxyEndpoint = resolveActiveLocalProxyEndpoint(settingsStore.getSettings())
                    val profile = profileStore.importFromUrl(
                        name = name,
                        rawUrl = url,
                        localHttpProxyPort = proxyEndpoint.port,
                        failClosedWhenProxyUnavailable = failClosed,
                        localProxyBasicAuth = proxyEndpoint.basicAuthHeader,
                    )
                    if (profile.active) {
                        notifyOrSyncActiveProfile(app)
                    }
                    JSONObject().put("profile", profile.toJson())
                }
                "importProfileYaml" -> {
                    val name = params.optNullableString("name") ?: "Profile"
                    val yaml = params.optNullableString("yaml")
                        ?: throw IllegalArgumentException("YAML content is empty")
                    val sourceType = params.optNullableString("sourceType") ?: "yaml"
                    val profile = profileStore.saveProfile(
                        name = name,
                        yamlContent = yaml.toByteArray(Charsets.UTF_8),
                        sourceType = sourceType,
                    )
                    if (profile.active) {
                        notifyOrSyncActiveProfile(app)
                    }
                    JSONObject().put("profile", profile.toJson())
                }
                "importProfileStaged" -> {
                    val name = params.optNullableString("name") ?: "Imported Profile"
                    val stagedFileName = params.optNullableString("stagedFileName")?.trim()
                        ?: throw IllegalArgumentException("Staged profile file name is required")
                    val sourceType = params.optNullableString("sourceType") ?: "file"
                    if (!STAGED_PROFILE_FILE_REGEX.matches(stagedFileName)) {
                        throw SecurityException("Invalid staged profile file name")
                    }
                    cleanupStaleStagedProfileFiles(app, excludeFileName = stagedFileName)
                    val cacheRoot = app.cacheDir.canonicalFile
                    val stagedFile = File(cacheRoot, stagedFileName).canonicalFile
                    if (!stagedFile.path.startsWith(cacheRoot.path + File.separator)) {
                        throw SecurityException("Staged profile path escapes cacheDir")
                    }
                    val profile = try {
                        profileStore.importFromStagedFile(
                            stagedFile = stagedFile,
                            name = name,
                            sourceType = sourceType,
                        )
                    } finally {
                        runCatching { stagedFile.delete() }
                    }
                    if (profile.active) {
                        notifyOrSyncActiveProfile(app)
                    }
                    JSONObject().put("profile", profile.toJson())
                }
                "selectProfile" -> {
                    val profileId = params.optNullableString("id")
                        ?: throw IllegalArgumentException("Profile id is required")
                    val selected = profileStore.selectProfile(profileId)
                    notifyOrSyncActiveProfile(app)
                    JSONObject().put("profile", selected.toJson())
                }
                "refreshProfile" -> {
                    val profileId = params.optNullableString("id")
                        ?: throw IllegalArgumentException("Profile id is required")
                    val failClosed = isVpnActiveOrTransitioning()
                    val proxyEndpoint = resolveActiveLocalProxyEndpoint(settingsStore.getSettings())
                    val updated = profileStore.refreshProfile(
                        id = profileId,
                        localHttpProxyPort = proxyEndpoint.port,
                        failClosedWhenProxyUnavailable = failClosed,
                        localProxyBasicAuth = proxyEndpoint.basicAuthHeader,
                    )
                    if (updated.active) {
                        notifyOrSyncActiveProfile(app)
                    }
                    JSONObject().put("profile", updated.toJson())
                }
                "deleteProfile" -> {
                    val profileId = params.optNullableString("id")
                        ?: throw IllegalArgumentException("Profile id is required")
                    val deleted = profileStore.deleteProfileDetailed(profileId)
                    if (deleted.removed && deleted.wasActive) {
                        val vpnState = PrismeVpnService.stateFlow.value.state
                        if (vpnState == VpnState.CONNECTED || vpnState == VpnState.STARTING) {
                            if (deleted.nextActiveId != null) {
                                PrismeVpnService.notifyActiveProfileChanged(app)
                            } else {
                                PrismeVpnService.requestStop(app)
                            }
                        } else {
                            if (deleted.nextActiveId == null) {
                                PrismeVpnService.updateState { cur ->
                                    if (!isVpnActiveState(cur.state)) {
                                        cur.copy(activeProfileId = null, activeProfileName = null)
                                    } else {
                                        cur
                                    }
                                }
                            }
                            syncActiveProfileWhenIdleAsync(app)
                        }
                    }
                    JSONObject()
                        .put("ok", deleted.removed)
                        .put("wasActive", deleted.wasActive)
                        .put("nextActiveId", deleted.nextActiveId ?: JSONObject.NULL)
                }
                "getBypassPackages" -> {
                    JSONObject().put("packages", JSONArray(profileStore.getBypassPackages()))
                }
                "setBypassPackages" -> {
                    val arr = params.optJSONArray("packages") ?: JSONArray()
                    val list = ArrayList<String>(arr.length())
                    for (i in 0 until arr.length()) {
                        if (arr.isNull(i)) continue
                        val pkg = arr.optString(i).trim()
                        if (pkg.isNotEmpty()) list.add(pkg)
                    }
                    val saved = profileStore.setBypassPackages(list)
                    val vpnState = PrismeVpnService.stateFlow.value.state
                    val restartRequired = vpnState == VpnState.CONNECTED || vpnState == VpnState.STARTING
                    JSONObject()
                        .put("ok", true)
                        .put("count", saved.size)
                        .put("restartRequired", restartRequired)
                }
                "getVpnSettings" -> {
                    JSONObject().put("settings", settingsStore.getSettingsJson())
                }
                "updateVpnSettings" -> {
                    val patch = params.optJSONObject("settings") ?: params
                    ConcordCore.configMutex.withLock {
                        val (previous, updated) = settingsStore.updateSettings(patch)
                        val vpnState = PrismeVpnService.stateFlow.value.state
                        val isConnected = vpnState == VpnState.CONNECTED
                        val isActiveOrStarting = vpnState == VpnState.CONNECTED || vpnState == VpnState.STARTING
                        val clearedMixedPortOverride = previous.mixedPort > 0 && updated.mixedPort == 0
                        val clearedTestUrl = previous.testUrl.isNotEmpty() && updated.testUrl.isEmpty()
                        val restartRequired = isActiveOrStarting && (
                            updated.tunDiffersFrom(previous) ||
                                clearedMixedPortOverride ||
                                clearedTestUrl ||
                                (vpnState == VpnState.STARTING && (updated.coreDiffersFrom(previous) || updated.tailscaleDiffersFrom(previous)))
                            )
                        if (isConnected && ConcordCore.isReady) {
                            if (updated.tailscaleDiffersFrom(previous)) {
                                val activePair = profileStore.getActiveProfile()
                                if (activePair != null) {
                                    val preApplyMode = PrismeVpnService.stateFlow.value.mode
                                    try {
                                        ConcordCore.applyProfileForSettingsLocked(
                                            profilePath = activePair.second.absolutePath,
                                            settings = updated,
                                            tailscaleAuthKey = settingsStore.readTailscaleAuthKey(),
                                        )
                                        resetAutoProvisionedPort()
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (t: Throwable) {
                                        // Serialized under configMutex so rollback cannot clobber concurrent edits.
                                        runCatching { settingsStore.updateSettings(previous.toPersistedJson()) }
                                        throw t
                                    }
                                    val postPatch = updated.toCorePatchJson().apply {
                                        if (preApplyMode in VALID_TUNNEL_MODES) {
                                            put("mode", preApplyMode)
                                        }
                                    }
                                    runCatchingNonCancellation { ConcordCore.patchConfigLocked(postPatch) }
                                        .onFailure { Log.w(TAG, "Post-tailscale settings config.patch failed: ${it.message}") }
                                    runCatchingNonCancellation {
                                        ConcordCore.generalConfig().optNullableString("mode")?.let { mode ->
                                            if (mode in VALID_TUNNEL_MODES) {
                                                PrismeVpnService.updateMode(mode)
                                            }
                                        }
                                    }
                                }
                            } else if (updated.coreDiffersFrom(previous)) {
                                val (activeAutoPort, savedBind) = synchronized(autoProvisionLock) {
                                    autoProvisionedMixedPort to preAutoProvisionBindAddress
                                }
                                val (guardedPatch, clearAutoAfterCommit) = applyAutoProvisionedPortGuard(
                                    patch = updated.toCorePatchJson(),
                                    settings = updated,
                                    activeAutoProvisionedPort = activeAutoPort,
                                    savedBindAddress = savedBind,
                                )
                                try {
                                    ConcordCore.patchConfigLocked(guardedPatch)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (t: Throwable) {
                                    Log.w(TAG, "Live settings config.patch failed: ${t.message}")
                                    runCatching { settingsStore.updateSettings(previous.toPersistedJson()) }
                                    throw t
                                }
                                if (clearAutoAfterCommit) {
                                    resetAutoProvisionedPort()
                                }
                            }
                        } else {
                            when (
                                determineIdleSettingsSyncAction(
                                    vpnState = vpnState,
                                    coreReady = ConcordCore.isReady,
                                    previous = previous,
                                    updated = updated,
                                    hasActiveProfile = profileStore.getActiveProfile() != null,
                                )
                            ) {
                                IdleSettingsSyncAction.PATCH_CORE -> {
                                    val patched = runCatchingNonCancellation {
                                        ConcordCore.patchConfigLocked(updated.toCorePatchJson())
                                    }
                                    if (patched.isFailure) {
                                        Log.w(TAG, "Idle settings config.patch warning: ${patched.exceptionOrNull()?.message}")
                                        syncActiveProfileWhenIdleAsync(app)
                                    }
                                }
                                IdleSettingsSyncAction.REAPPLY_ACTIVE_PROFILE -> {
                                    syncActiveProfileWhenIdleAsync(app)
                                }
                                IdleSettingsSyncAction.DEFER_UNTIL_STOPPED -> {
                                    deferredIdleSyncPending.set(true)
                                }
                                IdleSettingsSyncAction.NONE -> Unit
                            }
                        }
                        if (updated.showNotificationSpeed != previous.showNotificationSpeed) {
                            PrismeVpnService.notifySpeedSettingChanged(updated.showNotificationSpeed)
                        }
                        JSONObject()
                            .put("ok", true)
                            .put("settings", settingsStore.getSettingsJson())
                            .put("restartRequired", restartRequired)
                    }
                }
                "setTailscaleAuthKey" -> {
                    val key = params.optNullableString("key") ?: ""
                    ConcordCore.configMutex.withLock {
                        val previousKey = settingsStore.readTailscaleAuthKey()
                        val hasKey = settingsStore.setTailscaleAuthKey(key)
                        val vpnState = PrismeVpnService.stateFlow.value.state
                        val isConnected = vpnState == VpnState.CONNECTED
                        val settings = settingsStore.getSettings()
                        if (isConnected && settings.tailscaleEnabled && ConcordCore.isReady) {
                            val activePair = profileStore.getActiveProfile()
                            if (activePair != null) {
                                val preApplyMode = PrismeVpnService.stateFlow.value.mode
                                try {
                                    ConcordCore.applyProfileForSettingsLocked(
                                        profilePath = activePair.second.absolutePath,
                                        settings = settings,
                                        tailscaleAuthKey = settingsStore.readTailscaleAuthKey(),
                                    )
                                    resetAutoProvisionedPort()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (t: Throwable) {
                                    runCatching { settingsStore.setTailscaleAuthKey(previousKey) }
                                    throw t
                                }
                                val postPatch = settings.toCorePatchJson().apply {
                                    if (preApplyMode in VALID_TUNNEL_MODES) {
                                        put("mode", preApplyMode)
                                    }
                                }
                                runCatchingNonCancellation { ConcordCore.patchConfigLocked(postPatch) }
                                runCatchingNonCancellation {
                                    ConcordCore.generalConfig().optNullableString("mode")?.let { mode ->
                                        if (mode in VALID_TUNNEL_MODES) {
                                            PrismeVpnService.updateMode(mode)
                                        }
                                    }
                                }
                            }
                        } else if (settings.tailscaleEnabled && profileStore.getActiveProfile() != null) {
                            if (vpnState == VpnState.STOPPING) {
                                deferredIdleSyncPending.set(true)
                            } else if (!isVpnActiveState(vpnState) && ConcordCore.isReady) {
                                syncActiveProfileWhenIdleAsync(app)
                            }
                        }
                        JSONObject()
                            .put("ok", true)
                            .put("hasAuthKey", hasKey)
                            .put("tailscaleHasAuthKey", hasKey)
                    }
                }
                "setAiApiKey" -> {
                    val key = params.optNullableString("key") ?: ""
                    val hasKey = settingsStore.setAiApiKey(key)
                    JSONObject()
                        .put("ok", true)
                        .put("aiHasApiKey", hasKey)
                        .put("hasApiKey", hasKey)
                }
                "aiCompanionChat" -> {
                    val payload = params.optJSONObject("payload") ?: params
                    val settings = settingsStore.getSettings()
                    val apiKey = settingsStore.readAiApiKey()
                    val failClosed = isVpnActiveOrTransitioning()
                    val proxyEndpoint = resolveActiveLocalProxyEndpoint(settings)
                    AiCompanionClient.chat(
                        settings = settings,
                        apiKey = apiKey,
                        payload = payload,
                        localHttpProxyPort = proxyEndpoint.port,
                        failClosedWhenProxyUnavailable = failClosed,
                        localProxyBasicAuth = proxyEndpoint.basicAuthHeader,
                    )
                }
                "listAiModels" -> {
                    val settings = settingsStore.getSettings()
                    val apiKey = settingsStore.readAiApiKey()
                    val failClosed = isVpnActiveOrTransitioning()
                    val proxyEndpoint = resolveActiveLocalProxyEndpoint(settings)
                    AiCompanionClient.listModels(
                        settings = settings,
                        apiKey = apiKey,
                        localHttpProxyPort = proxyEndpoint.port,
                        failClosedWhenProxyUnavailable = failClosed,
                        localProxyBasicAuth = proxyEndpoint.basicAuthHeader,
                    )
                }
                "checkForUpdates" -> {
                    val currentVersion = params.optNullableString("currentVersion") ?: BuildConfig.VERSION_NAME
                    val githubRepo = params.optNullableString("githubRepo") ?: BuildConfig.GITHUB_REPO
                    val settings = settingsStore.getSettings()
                    val failClosed = isVpnActiveOrTransitioning()
                    val proxyEndpoint = resolveActiveLocalProxyEndpoint(settings)
                    GitHubReleaseChecker.checkLatestRelease(
                        currentVersion = currentVersion,
                        rawGithubRepo = githubRepo,
                        localHttpProxyPort = proxyEndpoint.port,
                        failClosedWhenProxyUnavailable = failClosed,
                        localProxyBasicAuth = proxyEndpoint.basicAuthHeader,
                    )
                }
                "applyCompose" -> {
                    val initResult = ConcordCore.ensureInitialized(app)
                    if (initResult.isFailure) {
                        throw initResult.exceptionOrNull()
                            ?: IllegalStateException("Concord core failed to initialize")
                    }
                    val activePair = profileStore.getActiveProfile()
                        ?: throw IllegalStateException("No active profile selected. Import a YAML profile first.")
                    val composePayload = params.optJSONObject("compose") ?: params
                    val failClosed = isVpnActiveOrTransitioning()
                    GeoDbSeeder.ensureGeoDatabasesForProfile(
                        context = app,
                        profileFile = activePair.second,
                        failClosedWhenProxyUnavailable = failClosed,
                        proxyResolver = { resolveActiveLocalProxyEndpoint(settingsStore.getSettings()) },
                    )
                    ConcordCore.configMutex.withLock {
                        val settings = settingsStore.getSettings()
                        val result = ConcordCore.applyComposeLocked(
                            profilePath = activePair.second.absolutePath,
                            composeInput = composePayload,
                            settings = settings,
                            tailscaleAuthKey = settingsStore.readTailscaleAuthKey(),
                        )
                        resetAutoProvisionedPort()
                        val filteredPatch = filterCorePatchExcludingComposeKeys(
                            basePatch = settings.toCorePatchJson(),
                            composePayload = composePayload,
                        )
                        if (filteredPatch.length() > 0) {
                            runCatchingNonCancellation { ConcordCore.patchConfigLocked(filteredPatch) }
                                .onFailure { Log.w(TAG, "Post-compose settings config.patch warning: ${it.message}") }
                        }
                        runCatchingNonCancellation {
                            ConcordCore.generalConfig().optNullableString("mode")?.let { mode ->
                                if (mode in VALID_TUNNEL_MODES) {
                                    PrismeVpnService.updateMode(mode)
                                }
                            }
                        }
                        result
                    }
                }
                "stopVpn" -> {
                    PrismeVpnService.requestStop(app)
                    JSONObject().put("ok", true)
                }
                "restartVpn" -> {
                    PrismeVpnService.requestRestart(app)
                    JSONObject().put("ok", true)
                }
                "reportPermissionDenied" -> {
                    PrismeVpnService.reportPermissionDenied(app)
                    JSONObject().put("ok", true)
                }
                "memoryPressure" -> {
                    val level = params.optInt("level", 1).coerceIn(0, 3)
                    val release = params.optBoolean("release", false)
                    val fromUiTrim = params.optBoolean("fromUiTrim", false)
                    val allowTrim = !fromUiTrim || level == 0 || settingsStore.getSettings().backgroundMemoryTrim
                    if (!allowTrim || (level == 0 && !release)) {
                        JSONObject().put("ok", true).put("skipped", true)
                    } else {
                        applyMemoryPressure(level = level, release = release || level >= 2)
                        JSONObject().put("ok", true)
                    }
                }
                "getVpnMemory" -> {
                    VpnIpcProtocol.collectCurrentProcessMemory(includeGraphics = false)
                }
                else -> throw IllegalArgumentException("Unknown IPC control command: $cmd")
            }
            JSONObject()
                .put("type", "ctlReply")
                .put("id", id)
                .put("ok", true)
                .put("data", data)
        } catch (e: CancellationException) {
            throw e
        } catch (t: Throwable) {
            JSONObject()
                .put("type", "ctlReply")
                .put("id", id)
                .put("ok", false)
                .put("error", t.message ?: "IPC command failed")
        }
    }

    internal fun resetAutoProvisionedPort() {
        synchronized(autoProvisionLock) {
            autoProvisionedMixedPort = 0
            preAutoProvisionBindAddress = null
        }
    }

    internal fun isVpnActiveState(state: VpnState): Boolean {
        return state == VpnState.CONNECTED || state == VpnState.STARTING || state == VpnState.STOPPING
    }

    private fun isVpnActiveOrTransitioning(): Boolean {
        return isVpnActiveState(PrismeVpnService.stateFlow.value.state)
    }

    internal fun isLoopbackReachableBindAddress(general: JSONObject?): Boolean {
        if (general == null) return false
        val allowLan = general.optBoolean("allowLan", false)
        if (!allowLan) return true
        val bindAddress = general.optNullableString("bindAddress")?.trim().orEmpty()
        return bindAddress.isEmpty() ||
            bindAddress == "*" ||
            bindAddress.equals("localhost", ignoreCase = true) ||
            bindAddress == "127.0.0.1" ||
            bindAddress == "0.0.0.0" ||
            bindAddress == "::" ||
            bindAddress == "[::]"
    }

    internal fun hasListenerFault(engineState: JSONObject?, serviceName: String): Boolean {
        val faults = engineState?.optJSONArray("faults") ?: return false
        for (i in 0 until faults.length()) {
            val fault = faults.optJSONObject(i) ?: continue
            if (fault.optNullableString("service").equals(serviceName, ignoreCase = true)) {
                return true
            }
        }
        return false
    }

    internal fun extractReachableLocalHttpPort(
        general: JSONObject?,
        engineState: JSONObject? = null,
    ): Int {
        if (!isLoopbackReachableBindAddress(general)) return 0
        if (engineState != null) {
            val state = engineState.optNullableString("state")
            if (!state.isNullOrEmpty() && !state.equals("running", ignoreCase = true)) {
                return 0
            }
        }
        val safeGeneral = general ?: return 0
        val mixedPort = safeGeneral.optInt("mixedPort", 0)
        if (mixedPort in 1..65535 && !hasListenerFault(engineState, "mixed")) {
            return mixedPort
        }
        val httpPort = safeGeneral.optInt("port", 0)
        if (httpPort in 1..65535 && !hasListenerFault(engineState, "http")) {
            return httpPort
        }
        return 0
    }

    internal fun isLoopbackCoveredBySkipAuth(skipAuthPrefixes: JSONArray?): Boolean {
        if (skipAuthPrefixes == null || skipAuthPrefixes.length() == 0) return false
        for (i in 0 until skipAuthPrefixes.length()) {
            val raw = skipAuthPrefixes.optString(i, "").trim()
            if (raw.isEmpty()) continue
            val slashIdx = raw.indexOf('/')
            val ipPart = if (slashIdx >= 0) raw.substring(0, slashIdx).trim() else raw
            val prefixLen = if (slashIdx >= 0) {
                raw.substring(slashIdx + 1).trim().toIntOrNull() ?: continue
            } else {
                32
            }
            if (prefixLen !in 0..32) continue
            val ipBits = parseStrictIpv4ToLong(ipPart) ?: continue
            val mask = if (prefixLen == 0) 0L else (0xFFFFFFFFL shl (32 - prefixLen)) and 0xFFFFFFFFL
            if ((ipBits and mask) == (LOOPBACK_IPV4_INT and mask)) {
                return true
            }
        }
        return false
    }

    private fun parseStrictIpv4ToLong(text: String): Long? {
        val parts = text.split('.')
        if (parts.size != 4) return null
        var acc = 0L
        for (part in parts) {
            if (part.isEmpty() || part.length > 3 || !part.all { it in '0'..'9' }) return null
            if (part.length > 1 && part[0] == '0') return null
            val v = part.toIntOrNull() ?: return null
            if (v !in 0..255) return null
            acc = (acc shl 8) or v.toLong()
        }
        return acc
    }

    internal fun requiresLoopbackProxyAuth(general: JSONObject?): Boolean {
        if (general == null) return false
        val authArr = general.optJSONArray("authentication") ?: return false
        if (authArr.length() == 0) return false
        return !isLoopbackCoveredBySkipAuth(general.optJSONArray("skipAuthPrefixes"))
    }

    /**
     * Guards live `config.patch` payloads when an internal ephemeral `autoProvisionedMixedPort`
     * is active:
     * - If `settings.mixedPort == 0`, pins `bindAddress` to `127.0.0.1` so toggling `allowLan` or
     *   updating unrelated core settings (`logLevel`, etc.) never exposes the ephemeral port to LAN.
     * - If `settings.mixedPort > 0`, restores `savedBindAddress` (default `*`) and signals the
     *   caller to clear `autoProvisionedMixedPort` once the patch commits.
     */
    internal fun applyAutoProvisionedPortGuard(
        patch: JSONObject,
        settings: VpnSettings,
        activeAutoProvisionedPort: Int,
        savedBindAddress: String?,
    ): Pair<JSONObject, Boolean> {
        val copy = JSONObject(patch.toString())
        if (activeAutoProvisionedPort !in 1..65535) {
            return copy to false
        }
        if (settings.mixedPort in 1..65535) {
            copy.put("bindAddress", savedBindAddress?.ifBlank { "*" } ?: "*")
            return copy to true
        }
        copy.put("bindAddress", "127.0.0.1")
        return copy to false
    }

    private fun getOrCreateHostCredential(): Pair<String, String> {
        hostCredentialPair?.let { return it }
        synchronized(hostCredentialLock) {
            hostCredentialPair?.let { return it }
            val bytes = ByteArray(16)
            SecureRandom().nextBytes(bytes)
            val hex = StringBuilder(32)
            for (b in bytes) {
                hex.append(String.format(Locale.US, "%02x", b.toInt() and 0xFF))
            }
            val created = "prisme_host" to hex.toString()
            hostCredentialPair = created
            return created
        }
    }

    internal fun formatBasicProxyAuthHeader(user: String, pass: String): String {
        val encoded = Base64.getEncoder().encodeToString("$user:$pass".toByteArray(Charsets.UTF_8))
        return "Basic $encoded"
    }

    private suspend fun ensureHostCredentialPatchedLocked(): String? {
        val gen = ConcordCore.currentControlSessionGeneration
        val existing = hostCredentialPair
        if (installedHostCredentialGeneration == gen && existing != null) {
            return formatBasicProxyAuthHeader(existing.first, existing.second)
        }
        val (user, pass) = getOrCreateHostCredential()
        val ok = runCatchingNonCancellation {
            ConcordCore.patchConfigLocked(JSONObject().put("hostCredential", "$user:$pass"))
        }.isSuccess
        return if (ok) {
            installedHostCredentialGeneration = gen
            formatBasicProxyAuthHeader(user, pass)
        } else {
            Log.w(TAG, "Failed to install Concord loopback hostCredential for authenticated proxy")
            null
        }
    }

    private fun allocateFreeLoopbackPort(): Int? {
        return runCatching {
            ServerSocket(0, 1, InetAddress.getByAddress(LOOPBACK_IPV4_BYTES)).use { sock ->
                sock.reuseAddress = true
                sock.localPort.takeIf { it in 1024..65535 }
            }
        }.getOrNull()
    }

    private fun probeLoopbackTcpPort(port: Int, timeoutMs: Int = LOOPBACK_TCP_PROBE_TIMEOUT_MS): Boolean {
        if (port !in 1..65535) return false
        return runCatching {
            Socket().use { sock ->
                sock.connect(InetSocketAddress(InetAddress.getByAddress(LOOPBACK_IPV4_BYTES), port), timeoutMs)
            }
            true
        }.getOrDefault(false)
    }

    internal suspend fun resolveActiveLocalProxyPort(settings: VpnSettings): Int {
        return resolveActiveLocalProxyEndpoint(settings).port
    }

    internal suspend fun resolveActiveLocalProxyEndpoint(settings: VpnSettings): LocalProxyEndpoint {
        val state = PrismeVpnService.stateFlow.value.state
        if (!isVpnActiveState(state) || !ConcordCore.isReady) {
            return LocalProxyEndpoint()
        }
        val initialGeneral = runCatchingNonCancellation { ConcordCore.generalConfig() }.getOrNull()
        val initialEngine = runCatchingNonCancellation { ConcordCore.engineStateSnapshot() }.getOrNull()
        val existingPort = extractReachableLocalHttpPort(initialGeneral, initialEngine)
        if (existingPort in 1..65535 && initialEngine != null && probeLoopbackTcpPort(existingPort)) {
            if (requiresLoopbackProxyAuth(initialGeneral)) {
                val authHeader = ConcordCore.configMutex.withLock {
                    if (PrismeVpnService.stateFlow.value.state != VpnState.CONNECTED || !ConcordCore.isReady) {
                        null
                    } else {
                        ensureHostCredentialPatchedLocked()
                    }
                } ?: return LocalProxyEndpoint()
                return LocalProxyEndpoint(port = existingPort, basicAuthHeader = authHeader)
            }
            return LocalProxyEndpoint(port = existingPort, basicAuthHeader = null)
        }
        // During STARTING / STOPPING, do not mutate listeners; callers receive failClosed=true.
        if (state != VpnState.CONNECTED) {
            return LocalProxyEndpoint()
        }

        // VPN is CONNECTED with no healthy loopback-reachable HTTP/mixed listener:
        // Auto-provision a loopback-bound (127.0.0.1) local mixed port via config.patch while
        // preserving any custom non-loopback LAN bindAddress and verifying listener faults.
        return ConcordCore.configMutex.withLock {
            if (PrismeVpnService.stateFlow.value.state != VpnState.CONNECTED || !ConcordCore.isReady) {
                return@withLock LocalProxyEndpoint()
            }
            val recheckGeneral = runCatchingNonCancellation { ConcordCore.generalConfig() }.getOrNull()
                ?: return@withLock LocalProxyEndpoint()
            val recheckEngine = runCatchingNonCancellation { ConcordCore.engineStateSnapshot() }.getOrNull()
                ?: return@withLock LocalProxyEndpoint()

            // Never clobber an explicit user LAN allowLan=true + custom non-loopback bindAddress.
            if (!isLoopbackReachableBindAddress(recheckGeneral)) {
                Log.w(
                    TAG,
                    "Refusing to override custom non-loopback bindAddress (${recheckGeneral.optNullableString("bindAddress")}) while allowLan=true",
                )
                return@withLock LocalProxyEndpoint()
            }

            val recheckPort = extractReachableLocalHttpPort(recheckGeneral, recheckEngine)
            if (recheckPort in 1..65535 && probeLoopbackTcpPort(recheckPort)) {
                if (requiresLoopbackProxyAuth(recheckGeneral)) {
                    val authHeader = ensureHostCredentialPatchedLocked() ?: return@withLock LocalProxyEndpoint()
                    return@withLock LocalProxyEndpoint(port = recheckPort, basicAuthHeader = authHeader)
                }
                return@withLock LocalProxyEndpoint(port = recheckPort, basicAuthHeader = null)
            }

            val needsAuth = requiresLoopbackProxyAuth(recheckGeneral)
            val credPair = if (needsAuth) getOrCreateHostCredential() else null
            val credLine = credPair?.let { "${it.first}:${it.second}" }
            val authHeader = credPair?.let { formatBasicProxyAuthHeader(it.first, it.second) }
            val origBindAddress = recheckGeneral.optNullableString("bindAddress")?.ifBlank { "*" } ?: "*"
            val origMixedPort = recheckGeneral.optInt("mixedPort", 0)
            val triedPorts = HashSet<Int>()
            var mutatedListener = false

            // Try user's explicit settings.mixedPort first if it isn't already the faulted port.
            if (settings.mixedPort in 1024..65535 && settings.mixedPort != origMixedPort) {
                val preferred = settings.mixedPort
                triedPorts.add(preferred)
                val patch = JSONObject().put("mixedPort", preferred)
                if (credLine != null) {
                    patch.put("hostCredential", credLine)
                }
                if (runCatchingNonCancellation { ConcordCore.patchConfigLocked(patch) }.isSuccess) {
                    mutatedListener = true
                    val verifiedGeneral = runCatchingNonCancellation { ConcordCore.generalConfig() }.getOrNull()
                    val verifiedEngine = runCatchingNonCancellation { ConcordCore.engineStateSnapshot() }.getOrNull()
                    if (extractReachableLocalHttpPort(verifiedGeneral, verifiedEngine) == preferred &&
                        probeLoopbackTcpPort(preferred)
                    ) {
                        synchronized(autoProvisionLock) {
                            autoProvisionedMixedPort = 0
                            preAutoProvisionBindAddress = null
                        }
                        if (authHeader != null) {
                            installedHostCredentialGeneration = ConcordCore.currentControlSessionGeneration
                        }
                        return@withLock LocalProxyEndpoint(port = preferred, basicAuthHeader = authHeader)
                    }
                }
            }

            // Allocate a fresh ephemeral loopback port inside each attempt to minimize TOCTOU races
            // and verify both engine.state listener faults and live TCP loopback reachability.
            for (attempt in 0 until LOOPBACK_PROXY_PROVISION_ATTEMPTS) {
                val candidate = allocateFreeLoopbackPort() ?: continue
                if (!triedPorts.add(candidate)) continue
                val patch = JSONObject()
                    .put("mixedPort", candidate)
                    .put("bindAddress", "127.0.0.1")
                if (credLine != null) {
                    patch.put("hostCredential", credLine)
                }
                val patched = runCatchingNonCancellation { ConcordCore.patchConfigLocked(patch) }.isSuccess
                if (!patched) continue
                mutatedListener = true
                val verifiedGeneral = runCatchingNonCancellation { ConcordCore.generalConfig() }.getOrNull()
                val verifiedEngine = runCatchingNonCancellation { ConcordCore.engineStateSnapshot() }.getOrNull()
                if (extractReachableLocalHttpPort(verifiedGeneral, verifiedEngine) == candidate &&
                    probeLoopbackTcpPort(candidate)
                ) {
                    synchronized(autoProvisionLock) {
                        if (autoProvisionedMixedPort == 0) {
                            preAutoProvisionBindAddress = origBindAddress
                        }
                        autoProvisionedMixedPort = candidate
                    }
                    if (authHeader != null) {
                        installedHostCredentialGeneration = ConcordCore.currentControlSessionGeneration
                    }
                    Log.i(TAG, "Auto-provisioned loopback-only local mixed proxy on 127.0.0.1:$candidate (attempt=${attempt + 1})")
                    return@withLock LocalProxyEndpoint(port = candidate, basicAuthHeader = authHeader)
                }
                Log.w(TAG, "Auto-provisioned candidate port $candidate failed bind/probe verification (attempt=${attempt + 1})")
            }

            if (mutatedListener) {
                runCatchingNonCancellation {
                    ConcordCore.patchConfigLocked(
                        JSONObject()
                            .put("mixedPort", origMixedPort)
                            .put("bindAddress", origBindAddress),
                    )
                }
            }
            LocalProxyEndpoint()
        }
    }

    internal fun filterCorePatchExcludingComposeKeys(
        basePatch: JSONObject,
        composePayload: JSONObject,
    ): JSONObject {
        val filtered = JSONObject(basePatch.toString())
        val patchArr = composePayload.optJSONArray("patch") ?: return filtered
        for (i in 0 until patchArr.length()) {
            val entry = patchArr.optJSONObject(i) ?: continue
            val path = entry.optNullableString("path")?.trim().orEmpty()
            if (path.isEmpty()) {
                val rootObj = entry.optJSONObject("value") ?: continue
                val keys = rootObj.keys()
                while (keys.hasNext()) {
                    val yamlKey = keys.next()
                    COMPOSE_YAML_KEY_TO_PATCH_KEY[yamlKey]?.let { filtered.remove(it) }
                }
            } else if (path.startsWith("/")) {
                val topKey = path.removePrefix("/").substringBefore("/")
                COMPOSE_YAML_KEY_TO_PATCH_KEY[topKey]?.let { filtered.remove(it) }
            }
        }
        return filtered
    }

    internal fun encodeBoundedFrameBytes(
        obj: JSONObject,
        maxBytes: Int = VpnIpcProtocol.MAX_FRAME_BYTES,
    ): ByteArray? {
        val encodedBytes = obj.toString().toByteArray(Charsets.UTF_8)
        if (encodedBytes.size <= maxBytes) {
            return encodedBytes
        }
        runCatching {
            Log.w(TAG, "IPC frame exceeded $maxBytes bytes; returning compact error frame without closing socket")
        }
        val fallback = when (obj.optNullableString("type")) {
            "ctlReply" -> JSONObject()
                .put("type", "ctlReply")
                .put("id", obj.optLong("id", 0L))
                .put("ok", false)
                .put("error", "IPC response exceeds 20 MiB frame limit")
                .toString()
            "rpc" -> {
                val payload = obj.optNullableString("payload").orEmpty()
                val parsedId = extractTopLevelRpcResponseId(payload) ?: return null
                val errResp = JSONObject()
                    .put("jsonrpc", "2.0")
                    .put("id", parsedId)
                    .put(
                        "error",
                        JSONObject()
                            .put("code", -32016)
                            .put("message", "RPC response exceeds 20 MiB IPC frame limit")
                            .put("data", JSONObject().put("kind", "payload_too_large")),
                    )
                JSONObject()
                    .put("type", "rpc")
                    .put("payload", errResp.toString())
                    .toString()
            }
            else -> null
        } ?: return null
        val fallbackBytes = fallback.toByteArray(Charsets.UTF_8)
        return if (fallbackBytes.size <= VpnIpcProtocol.MAX_FRAME_BYTES) fallbackBytes else null
    }

    internal fun encodeBoundedFrame(
        obj: JSONObject,
        maxBytes: Int = VpnIpcProtocol.MAX_FRAME_BYTES,
    ): String? = encodeBoundedFrameBytes(obj, maxBytes)?.toString(Charsets.UTF_8)

    /**
     * Strict single-pass depth-1 JSON scanner that extracts ONLY a top-level `"id"` (string or
     * integer) when top-level `"method"` is absent. Nested objects/arrays (e.g., `$/event` arrays
     * or large `result` payloads containing `"id"` fields) are skipped without allocations so an
     * oversized stream notification or nested item can never synthesize an error for another RPC.
     */
    internal fun extractTopLevelRpcResponseId(payload: String): Any? {
        val len = payload.length
        var i = skipJsonWhitespace(payload, 0)
        if (i >= len || payload[i] != '{') return null
        i++ // consume '{'

        var topLevelId: Any? = null
        while (true) {
            i = skipJsonWhitespace(payload, i)
            if (i >= len) return null
            if (payload[i] == '}') {
                return topLevelId
            }
            if (payload[i] != '"') return null
            val (key, afterKey) = parseJsonStringToken(payload, i, maxChars = 64) ?: return null
            i = skipJsonWhitespace(payload, afterKey)
            if (i >= len || payload[i] != ':') return null
            i = skipJsonWhitespace(payload, i + 1)
            if (i >= len) return null

            when (key) {
                "method" -> {
                    // Any JSON-RPC frame carrying a top-level "method" is a notification or
                    // request (such as $/event), never an RPC response.
                    return null
                }
                "id" -> {
                    val ch = payload[i]
                    if (ch == '"') {
                        val (strId, afterVal) = parseJsonStringToken(payload, i, maxChars = MAX_RPC_STRING_ID_CHARS)
                            ?: return null
                        topLevelId = strId
                        i = afterVal
                    } else if (ch == '-' || ch in '0'..'9') {
                        val start = i
                        if (ch == '-') i++
                        while (i < len && payload[i] in '0'..'9') i++
                        // Reject non-integer JSON numbers (fractional/exponent) as RPC IDs.
                        if (i < len && (payload[i] == '.' || payload[i] == 'e' || payload[i] == 'E')) {
                            i = skipJsonPrimitiveTail(payload, i)
                            topLevelId = null
                        } else {
                            topLevelId = payload.substring(start, i).toLongOrNull()
                        }
                    } else {
                        i = skipJsonValue(payload, i)
                        if (i < 0) return null
                        topLevelId = null
                    }
                }
                else -> {
                    i = skipJsonValue(payload, i)
                    if (i < 0) return null
                }
            }

            i = skipJsonWhitespace(payload, i)
            if (i >= len) return null
            when (payload[i]) {
                ',' -> i++
                '}' -> return topLevelId
                else -> return null
            }
        }
    }

    private fun skipJsonWhitespace(s: String, start: Int): Int {
        var i = start
        val len = s.length
        while (i < len) {
            when (s[i]) {
                ' ', '\t', '\r', '\n' -> i++
                else -> return i
            }
        }
        return i
    }

    private fun parseJsonStringToken(s: String, start: Int, maxChars: Int): Pair<String, Int>? {
        val len = s.length
        if (start >= len || s[start] != '"') return null
        val sb = StringBuilder()
        var i = start + 1
        while (i < len) {
            val ch = s[i]
            if (ch == '"') {
                return sb.toString() to (i + 1)
            }
            if (sb.length >= maxChars) return null
            if (ch == '\\') {
                if (i + 1 >= len) return null
                val esc = s[i + 1]
                when (esc) {
                    '"', '\\', '/' -> {
                        sb.append(esc)
                        i += 2
                    }
                    'b' -> {
                        sb.append('\b')
                        i += 2
                    }
                    'f' -> {
                        sb.append('\u000C')
                        i += 2
                    }
                    'n' -> {
                        sb.append('\n')
                        i += 2
                    }
                    'r' -> {
                        sb.append('\r')
                        i += 2
                    }
                    't' -> {
                        sb.append('\t')
                        i += 2
                    }
                    'u' -> {
                        if (i + 5 >= len) return null
                        val code = s.substring(i + 2, i + 6).toIntOrNull(16) ?: return null
                        sb.append(Char(code))
                        i += 6
                    }
                    else -> return null
                }
            } else {
                sb.append(ch)
                i++
            }
        }
        return null
    }

    private fun skipJsonString(s: String, start: Int): Int {
        val len = s.length
        var i = start + 1
        while (i < len) {
            val ch = s[i]
            if (ch == '"') return i + 1
            if (ch == '\\') {
                i += 2
            } else {
                i++
            }
        }
        return -1
    }

    private fun skipJsonPrimitiveTail(s: String, start: Int): Int {
        val len = s.length
        var i = start
        while (i < len) {
            when (s[i]) {
                ',', '}', ']', ' ', '\t', '\r', '\n' -> return i
                else -> i++
            }
        }
        return i
    }

    private fun skipJsonValue(s: String, start: Int): Int {
        val len = s.length
        if (start >= len) return -1
        return when (s[start]) {
            '"' -> skipJsonString(s, start)
            '{', '[' -> {
                var depth = 1
                var i = start + 1
                while (i < len && depth > 0) {
                    when (s[i]) {
                        '"' -> {
                            i = skipJsonString(s, i)
                            if (i < 0) return -1
                        }
                        '{', '[' -> {
                            depth++
                            i++
                        }
                        '}', ']' -> {
                            depth--
                            i++
                        }
                        else -> i++
                    }
                }
                if (depth == 0) i else -1
            }
            else -> skipJsonPrimitiveTail(s, start)
        }
    }

    internal fun determineIdleSettingsSyncAction(
        vpnState: VpnState,
        coreReady: Boolean,
        previous: VpnSettings,
        updated: VpnSettings,
        hasActiveProfile: Boolean,
    ): IdleSettingsSyncAction {
        val coreChanged = updated.coreDiffersFrom(previous)
        val tailscaleChanged = updated.tailscaleDiffersFrom(previous)
        if (!coreChanged && !tailscaleChanged) return IdleSettingsSyncAction.NONE
        if (vpnState == VpnState.STOPPING) return IdleSettingsSyncAction.DEFER_UNTIL_STOPPED
        if (isVpnActiveState(vpnState) || !coreReady || !hasActiveProfile) {
            return IdleSettingsSyncAction.NONE
        }
        val clearedMixedPortOverride = previous.mixedPort > 0 && updated.mixedPort == 0
        val clearedTestUrl = previous.testUrl.isNotEmpty() && updated.testUrl.isEmpty()
        return if (tailscaleChanged || clearedMixedPortOverride || clearedTestUrl) {
            IdleSettingsSyncAction.REAPPLY_ACTIVE_PROFILE
        } else {
            IdleSettingsSyncAction.PATCH_CORE
        }
    }

    internal fun shouldSyncIdleProfileAfterStop(
        prevState: VpnState,
        prevActiveProfileId: String?,
        currentActiveProfileId: String?,
        deferredSyncPending: Boolean,
    ): Boolean {
        if (deferredSyncPending) return true
        if (prevState == VpnState.STARTING && currentActiveProfileId != null) return true
        return prevActiveProfileId != currentActiveProfileId
    }

    internal fun ensureIdleProfileSyncedAfterBootstrap(app: PrismeApp) {
        if (!ConcordCore.isReady) return
        val gen = ConcordCore.currentControlSessionGeneration
        if (gen <= 0L) return
        val state = PrismeVpnService.stateFlow.value.state
        if (isVpnActiveState(state)) return
        val needsBootstrapSync = lastBootstrapSyncedGeneration.get() != gen
        val hadPendingSync = deferredIdleSyncPending.get()
        if (!needsBootstrapSync && !hadPendingSync) return
        val claimedBootstrap = lastBootstrapSyncedGeneration.getAndSet(gen) != gen
        val claimedPending = deferredIdleSyncPending.getAndSet(false)
        if (claimedBootstrap || claimedPending) {
            syncActiveProfileWhenIdleAsync(app)
        }
    }

    internal fun onVpnStopped(
        app: PrismeApp,
        prevState: VpnState,
        prevActiveProfileId: String?,
        currentActiveProfileId: String?,
    ) {
        val hadPending = deferredIdleSyncPending.getAndSet(false)
        if (shouldSyncIdleProfileAfterStop(
                prevState = prevState,
                prevActiveProfileId = prevActiveProfileId,
                currentActiveProfileId = currentActiveProfileId,
                deferredSyncPending = hadPending,
            )
        ) {
            syncActiveProfileWhenIdleAsync(app)
        }
    }

    private fun notifyOrSyncActiveProfile(app: PrismeApp) {
        val state = PrismeVpnService.stateFlow.value.state
        if (state == VpnState.CONNECTED || state == VpnState.STARTING) {
            PrismeVpnService.notifyActiveProfileChanged(app)
        } else {
            syncActiveProfileWhenIdleAsync(app)
        }
    }

    internal fun syncActiveProfileWhenIdleAsync(app: PrismeApp) {
        val initialState = PrismeVpnService.stateFlow.value.state
        if (initialState == VpnState.STOPPING) {
            deferredIdleSyncPending.set(true)
            return
        }
        if (!ConcordCore.isReady) {
            deferredIdleSyncPending.set(true)
            return
        }
        if (isVpnActiveState(initialState)) return
        deferredIdleSyncPending.set(false)
        val seq = idleSyncSeq.incrementAndGet()
        serverScope.launch {
            runCatchingNonCancellation {
                val state = PrismeVpnService.stateFlow.value.state
                if (state == VpnState.STOPPING) {
                    deferredIdleSyncPending.set(true)
                    return@runCatchingNonCancellation
                }
                if (isVpnActiveState(state) || !ConcordCore.isReady) {
                    return@runCatchingNonCancellation
                }
                val activePair = app.profileStore.getActiveProfile()
                if (activePair != null) {
                    GeoDbSeeder.ensureGeoDatabasesForProfile(app, activePair.second)
                }
                if (idleSyncSeq.get() != seq) return@runCatchingNonCancellation
                ConcordCore.configMutex.withLock {
                    val stateNow = PrismeVpnService.stateFlow.value.state
                    if (stateNow == VpnState.STOPPING) {
                        deferredIdleSyncPending.set(true)
                        return@withLock
                    }
                    if (isVpnActiveState(stateNow) || !ConcordCore.isReady) {
                        return@withLock
                    }
                    if (idleSyncSeq.get() != seq) return@withLock
                    val latestActive = app.profileStore.getActiveProfile()
                    if (latestActive == null) {
                        ConcordCore.applyEmptyFallbackLocked("No active profile")
                        resetAutoProvisionedPort()
                        lastBootstrapSyncedGeneration.set(ConcordCore.currentControlSessionGeneration)
                        return@withLock
                    }
                    val settings = app.vpnSettingsStore.getSettings()
                    ConcordCore.applyProfileForSettingsLocked(
                        profilePath = latestActive.second.absolutePath,
                        settings = settings,
                        tailscaleAuthKey = app.vpnSettingsStore.readTailscaleAuthKey(),
                    )
                    resetAutoProvisionedPort()
                    runCatchingNonCancellation { ConcordCore.patchConfigLocked(settings.toCorePatchJson()) }
                    lastBootstrapSyncedGeneration.set(ConcordCore.currentControlSessionGeneration)
                }
            }.onFailure {
                Log.w(TAG, "Idle active profile sync warning: ${it.message}")
            }
        }
    }

    private fun enrichSnapshot(app: PrismeApp, snapshot: VpnSnapshot): VpnSnapshot {
        val active = app.profileStore.getActiveProfile()?.first
        val isActiveTunnel = snapshot.state == VpnState.CONNECTED || snapshot.state == VpnState.STARTING
        return if (isActiveTunnel) {
            snapshot.copy(
                activeProfileId = snapshot.activeProfileId ?: active?.id,
                activeProfileName = snapshot.activeProfileName ?: active?.name,
            )
        } else {
            snapshot.copy(
                activeProfileId = active?.id,
                activeProfileName = active?.name,
            )
        }
    }

    private fun onAllUiClientsDisconnected(app: PrismeApp) {
        if (!ConcordCore.isReady) return
        val shouldTrim = runCatching { app.vpnSettingsStore.getSettings().backgroundMemoryTrim }
            .getOrDefault(true)
        if (!shouldTrim) return
        submitMemoryPressureAsync(
            level = 1,
            release = true,
            guard = { activeClients.get() == 0 },
        )
    }
}
