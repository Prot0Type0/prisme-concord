package dev.prisme.concord

import android.content.Context
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Process
import android.system.Os
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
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
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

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
    private val QUEUE_POISON = String(charArrayOf('\u0000'))
    private val VALID_TUNNEL_MODES = setOf("rule", "global", "direct")
    private val STAGED_PROFILE_FILE_REGEX = Regex("^profile_import_[a-fA-F0-9]{16,64}\\.tmp$")

    private val started = AtomicBoolean(false)
    private val activeClients = AtomicInteger(0)
    private val serverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val pressureMutex = Mutex()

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

        val acceptThread = Thread({
            var rawSock: LocalSocket? = null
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
                Log.e(TAG, "Failed to start VpnIpcServer", t)
            } finally {
                runCatching { serverSocket?.close() }
                runCatching { rawSock?.close() }
                boundServerSocket = null
                serverSocket = null
                started.set(false)
            }
        }, "prisme-vpn-ipc-accept")
        acceptThread.isDaemon = true
        acceptThread.start()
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
        var preReadyDrainJob: Job? = null
        val pendingModePatches = ConcurrentHashMap<String, String>()
        var webSession: ConcordCore.WebRpcSession? = null
        val sendQueue = LinkedBlockingQueue<String>(SEND_QUEUE_CAPACITY)
        var writerThread: Thread? = null
        var statePushJob: Job? = null
        var coreReadyPushJob: Job? = null

        try {
            val input = DataInputStream(BufferedInputStream(client.inputStream, 32 * 1024))
            val output = DataOutputStream(BufferedOutputStream(client.outputStream, 32 * 1024))

            writerThread = Thread({
                try {
                    while (!clientClosed.get()) {
                        val frameStr = sendQueue.take()
                        if (frameStr === QUEUE_POISON || clientClosed.get()) break
                        VpnIpcProtocol.writeFrame(output, writeLock, frameStr)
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
                val encoded = obj.toString()
                if (!sendQueue.offer(encoded)) {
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

            fun enqueuePreReadyRpc(rawJson: String) {
                var accepted = true
                var startDrain = false
                synchronized(preReadyLock) {
                    if (preReadyQueue.size >= MAX_PRE_READY_RPC_QUEUE) {
                        accepted = false
                    } else {
                        preReadyQueue.addLast(rawJson)
                        if (preReadyDrainJob == null || preReadyDrainJob?.isActive != true) {
                            startDrain = true
                        }
                    }
                }
                if (!accepted) {
                    replySyntheticRpcError(rawJson, "Concord core initialization queue is full", ::sendEnvelope)
                    return
                }
                if (startDrain) {
                    preReadyDrainJob = clientScope.launch {
                        val init = ConcordCore.ensureInitialized(app)
                        while (!clientClosed.get()) {
                            val next = synchronized(preReadyLock) {
                                if (preReadyQueue.isEmpty()) null else preReadyQueue.removeFirst()
                            } ?: break
                            if (init.isSuccess) {
                                dispatchToSession(next)
                            } else {
                                replySyntheticRpcError(
                                    next,
                                    ConcordCore.lastInitError ?: "Concord core is not ready",
                                    ::sendEnvelope,
                                )
                            }
                        }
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
                    pressureMutex.withLock {
                        if (!clientClosed.get() && activeClients.get() > 0 && ConcordCore.isReady) {
                            runCatching { ConcordCore.setPressure(0) }
                        }
                    }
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
                        val hasPreReady = synchronized(preReadyLock) { preReadyQueue.isNotEmpty() }
                        if (!hasPreReady && ConcordCore.isReady) {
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
                        clientScope.launch {
                            val reply = handleControlCommand(app, id, cmd, params)
                            sendEnvelope(reply)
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
                    val localProxyPort = resolveActiveLocalProxyPort(settingsStore.getSettings())
                    val profile = profileStore.importFromUrl(
                        name = name,
                        rawUrl = url,
                        localHttpProxyPort = localProxyPort,
                    )
                    if (profile.active) {
                        PrismeVpnService.notifyActiveProfileChanged(app)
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
                        PrismeVpnService.notifyActiveProfileChanged(app)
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
                        PrismeVpnService.notifyActiveProfileChanged(app)
                    }
                    JSONObject().put("profile", profile.toJson())
                }
                "selectProfile" -> {
                    val profileId = params.optNullableString("id")
                        ?: throw IllegalArgumentException("Profile id is required")
                    val selected = profileStore.selectProfile(profileId)
                    PrismeVpnService.notifyActiveProfileChanged(app)
                    JSONObject().put("profile", selected.toJson())
                }
                "refreshProfile" -> {
                    val profileId = params.optNullableString("id")
                        ?: throw IllegalArgumentException("Profile id is required")
                    val localProxyPort = resolveActiveLocalProxyPort(settingsStore.getSettings())
                    val updated = profileStore.refreshProfile(
                        id = profileId,
                        localHttpProxyPort = localProxyPort,
                    )
                    if (updated.active) {
                        PrismeVpnService.notifyActiveProfileChanged(app)
                    }
                    JSONObject().put("profile", updated.toJson())
                }
                "deleteProfile" -> {
                    val profileId = params.optNullableString("id")
                        ?: throw IllegalArgumentException("Profile id is required")
                    val wasActive = profileStore.getActiveProfile()?.first?.id == profileId
                    val removed = profileStore.deleteProfile(profileId)
                    if (removed && wasActive) {
                        val vpnState = PrismeVpnService.stateFlow.value.state
                        if (vpnState == VpnState.CONNECTED || vpnState == VpnState.STARTING) {
                            if (profileStore.getActiveProfile() != null) {
                                PrismeVpnService.notifyActiveProfileChanged(app)
                            } else {
                                PrismeVpnService.requestStop(app)
                            }
                        }
                    }
                    JSONObject().put("ok", removed)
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
                    val restartRequired = PrismeVpnService.stateFlow.value.state == VpnState.CONNECTED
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
                        val isConnected = PrismeVpnService.stateFlow.value.state == VpnState.CONNECTED
                        val clearedMixedPortOverride = previous.mixedPort > 0 && updated.mixedPort == 0
                        val clearedTestUrl = previous.testUrl.isNotEmpty() && updated.testUrl.isEmpty()
                        val restartRequired = isConnected &&
                            (updated.tunDiffersFrom(previous) || clearedMixedPortOverride || clearedTestUrl)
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
                                    runCatching { ConcordCore.patchConfigLocked(postPatch) }
                                        .onFailure { Log.w(TAG, "Post-tailscale settings config.patch failed: ${it.message}") }
                                    runCatching {
                                        ConcordCore.generalConfig().optNullableString("mode")?.let { mode ->
                                            if (mode in VALID_TUNNEL_MODES) {
                                                PrismeVpnService.updateMode(mode)
                                            }
                                        }
                                    }
                                }
                            } else if (updated.coreDiffersFrom(previous)) {
                                try {
                                    ConcordCore.patchConfigLocked(updated.toCorePatchJson())
                                } catch (t: Throwable) {
                                    Log.w(TAG, "Live settings config.patch failed: ${t.message}")
                                    runCatching { settingsStore.updateSettings(previous.toPersistedJson()) }
                                    throw t
                                }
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
                        val isConnected = PrismeVpnService.stateFlow.value.state == VpnState.CONNECTED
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
                                } catch (t: Throwable) {
                                    runCatching { settingsStore.setTailscaleAuthKey(previousKey) }
                                    throw t
                                }
                                val postPatch = settings.toCorePatchJson().apply {
                                    if (preApplyMode in VALID_TUNNEL_MODES) {
                                        put("mode", preApplyMode)
                                    }
                                }
                                runCatching { ConcordCore.patchConfigLocked(postPatch) }
                                runCatching {
                                    ConcordCore.generalConfig().optNullableString("mode")?.let { mode ->
                                        if (mode in VALID_TUNNEL_MODES) {
                                            PrismeVpnService.updateMode(mode)
                                        }
                                    }
                                }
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
                    AiCompanionClient.chat(
                        settings = settings,
                        apiKey = apiKey,
                        payload = payload,
                        localHttpProxyPort = resolveActiveLocalProxyPort(settings),
                    )
                }
                "listAiModels" -> {
                    val settings = settingsStore.getSettings()
                    val apiKey = settingsStore.readAiApiKey()
                    AiCompanionClient.listModels(
                        settings = settings,
                        apiKey = apiKey,
                        localHttpProxyPort = resolveActiveLocalProxyPort(settings),
                    )
                }
                "checkForUpdates" -> {
                    val currentVersion = params.optNullableString("currentVersion") ?: BuildConfig.VERSION_NAME
                    val githubRepo = params.optNullableString("githubRepo") ?: BuildConfig.GITHUB_REPO
                    val settings = settingsStore.getSettings()
                    GitHubReleaseChecker.checkLatestRelease(
                        currentVersion = currentVersion,
                        rawGithubRepo = githubRepo,
                        localHttpProxyPort = resolveActiveLocalProxyPort(settings),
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
                    ConcordCore.configMutex.withLock {
                        val settings = settingsStore.getSettings()
                        val result = ConcordCore.applyComposeLocked(
                            profilePath = activePair.second.absolutePath,
                            composeInput = composePayload,
                            settings = settings,
                            tailscaleAuthKey = settingsStore.readTailscaleAuthKey(),
                        )
                        runCatching { ConcordCore.patchConfigLocked(settings.toCorePatchJson()) }
                            .onFailure { Log.w(TAG, "Post-compose settings config.patch warning: ${it.message}") }
                        runCatching {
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
                    PrismeVpnService.reportPermissionDenied()
                    JSONObject().put("ok", true)
                }
                "memoryPressure" -> {
                    val level = params.optInt("level", 1).coerceIn(0, 3)
                    val release = params.optBoolean("release", false)
                    val fromUiTrim = params.optBoolean("fromUiTrim", false)
                    val allowTrim = !fromUiTrim || level == 0 || settingsStore.getSettings().backgroundMemoryTrim
                    if (!allowTrim) {
                        JSONObject().put("ok", true).put("skipped", true)
                    } else {
                        pressureMutex.withLock {
                            if (ConcordCore.isReady) {
                                runCatching { ConcordCore.setPressure(level) }
                                if (release || level >= 2) {
                                    runCatching { ConcordCore.releaseMemory() }
                                }
                            }
                        }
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
        } catch (t: Throwable) {
            JSONObject()
                .put("type", "ctlReply")
                .put("id", id)
                .put("ok", false)
                .put("error", t.message ?: "IPC command failed")
        }
    }

    private suspend fun resolveActiveLocalProxyPort(settings: VpnSettings): Int {
        if (PrismeVpnService.stateFlow.value.state != VpnState.CONNECTED || !ConcordCore.isReady) {
            return 0
        }
        val general = runCatching { ConcordCore.generalConfig() }.getOrNull()
        val corePort = general?.optInt("mixedPort", 0)?.takeIf { it in 1..65535 }
            ?: general?.optInt("port", 0)?.takeIf { it in 1..65535 }
            ?: 0
        return when {
            corePort in 1..65535 -> corePort
            settings.mixedPort in 1..65535 -> settings.mixedPort
            else -> 0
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
        serverScope.launch {
            pressureMutex.withLock {
                if (activeClients.get() > 0 || !ConcordCore.isReady) return@withLock
                runCatching { ConcordCore.setPressure(1) }
                runCatching { ConcordCore.releaseMemory() }
            }
        }
    }
}
