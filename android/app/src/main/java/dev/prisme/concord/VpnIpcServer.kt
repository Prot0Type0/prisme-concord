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
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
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
 * - All ProfileStore and VpnSettingsStore mutations happen strictly here in `:vpn`.
 */
object VpnIpcServer {
    private const val TAG = "VpnIpcServer"
    private val VALID_TUNNEL_MODES = setOf("rule", "global", "direct")

    private val started = AtomicBoolean(false)
    private val activeClients = AtomicInteger(0)
    private val serverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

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
        val writeLock = Any()
        val sessionLock = Any()
        var webSession: ConcordCore.WebRpcSession? = null

        val input = DataInputStream(BufferedInputStream(client.inputStream, 32 * 1024))
        val output = DataOutputStream(BufferedOutputStream(client.outputStream, 32 * 1024))

        fun sendEnvelope(obj: JSONObject): Boolean {
            return try {
                VpnIpcProtocol.writeFrame(output, writeLock, obj.toString())
                true
            } catch (_: Throwable) {
                false
            }
        }

        fun openOrGetSession(): ConcordCore.WebRpcSession? {
            if (!ConcordCore.isReady) return null
            synchronized(sessionLock) {
                webSession?.let { return it }
                val created = ConcordCore.openWebSession { rawJson ->
                    val frame = JSONObject()
                        .put("type", "rpc")
                        .put("payload", rawJson)
                    sendEnvelope(frame)
                }
                webSession = created
                return created
            }
        }

        fun resetSession() {
            synchronized(sessionLock) {
                webSession?.close()
                webSession = null
            }
            if (ConcordCore.isReady) {
                openOrGetSession()
            }
        }

        val statePushJob = serverScope.launch {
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

        val coreReadyPushJob = serverScope.launch {
            val initResult = ConcordCore.ensureInitialized(app)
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
            if (initResult.isSuccess) {
                openOrGetSession()
            }
        }

        try {
            while (true) {
                val frameStr = VpnIpcProtocol.readFrame(input) ?: break
                val env = try {
                    JSONObject(frameStr)
                } catch (_: Throwable) {
                    continue
                }
                when (env.optNullableString("type")) {
                    "rpc" -> {
                        val payload = env.optNullableString("payload") ?: continue
                        handleRpcForward(app, payload, ::openOrGetSession, ::sendEnvelope)
                    }
                    "rpcReset" -> {
                        resetSession()
                    }
                    "ctl" -> {
                        val id = env.optLong("id", 0L)
                        val cmd = env.optNullableString("cmd") ?: continue
                        val params = env.optJSONObject("params") ?: JSONObject()
                        serverScope.launch {
                            val reply = handleControlCommand(app, id, cmd, params)
                            sendEnvelope(reply)
                        }
                    }
                }
            }
        } catch (t: Throwable) {
            Log.d(TAG, "IPC client disconnected: ${t.message}")
        } finally {
            statePushJob.cancel()
            coreReadyPushJob.cancel()
            synchronized(sessionLock) {
                webSession?.close()
                webSession = null
            }
            runCatching { client.close() }

            if (activeClients.decrementAndGet() <= 0) {
                activeClients.set(0)
                onAllUiClientsDisconnected(app)
            }
        }
    }

    private fun handleRpcForward(
        app: PrismeApp,
        rawJson: String,
        openOrGetSession: () -> ConcordCore.WebRpcSession?,
        sendEnvelope: (JSONObject) -> Boolean,
    ) {
        // Sync VPN snapshot mode when UI patches tunnel mode over JSON-RPC.
        runCatching {
            val parsed = JSONObject(rawJson)
            if (parsed.optNullableString("method") == "config.patch") {
                val mode = parsed.optJSONObject("params")?.optNullableString("mode")
                if (mode != null && mode in VALID_TUNNEL_MODES) {
                    PrismeVpnService.updateMode(mode)
                }
            }
        }

        val session = openOrGetSession()
        if (session == null) {
            serverScope.launch {
                val init = ConcordCore.ensureInitialized(app)
                val readySession = if (init.isSuccess) openOrGetSession() else null
                if (readySession != null) {
                    readySession.send(rawJson)
                } else {
                    replySyntheticRpcError(
                        rawJson,
                        ConcordCore.lastInitError ?: "Concord core is not ready",
                        sendEnvelope,
                    )
                }
            }
            return
        }
        if (!session.send(rawJson)) {
            replySyntheticRpcError(rawJson, "Failed to enqueue message onto Concord session", sendEnvelope)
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
                    val profile = profileStore.importFromUrl(name, url)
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
                    val updated = profileStore.refreshProfile(profileId)
                    if (updated.active) {
                        PrismeVpnService.notifyActiveProfileChanged(app)
                    }
                    JSONObject().put("profile", updated.toJson())
                }
                "deleteProfile" -> {
                    val profileId = params.optNullableString("id")
                        ?: throw IllegalArgumentException("Profile id is required")
                    val removed = profileStore.deleteProfile(profileId)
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
                    val (previous, updated) = settingsStore.updateSettings(patch)
                    val isConnected = PrismeVpnService.stateFlow.value.state == VpnState.CONNECTED
                    val clearedMixedPortOverride = previous.mixedPort > 0 && updated.mixedPort == 0
                    val restartRequired = isConnected && (updated.tunDiffersFrom(previous) || clearedMixedPortOverride)
                    if (isConnected && ConcordCore.isReady) {
                        if (updated.tailscaleDiffersFrom(previous)) {
                            val activePair = profileStore.getActiveProfile()
                            if (activePair != null) {
                                try {
                                    ConcordCore.applyProfileForSettings(
                                        profilePath = activePair.second.absolutePath,
                                        settings = updated,
                                        tailscaleAuthKey = settingsStore.readTailscaleAuthKey(),
                                    )
                                } catch (t: Throwable) {
                                    // Roll back persisted settings so UI and :vpn never diverge on live apply failure.
                                    runCatching { settingsStore.updateSettings(previous.toPersistedJson()) }
                                    throw t
                                }
                                runCatching { ConcordCore.patchConfig(updated.toCorePatchJson()) }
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
                            runCatching { ConcordCore.patchConfig(updated.toCorePatchJson()) }
                                .onFailure { Log.w(TAG, "Live settings config.patch failed: ${it.message}") }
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
                "setTailscaleAuthKey" -> {
                    val key = params.optNullableString("key") ?: ""
                    val previousKey = settingsStore.readTailscaleAuthKey()
                    val hasKey = settingsStore.setTailscaleAuthKey(key)
                    val isConnected = PrismeVpnService.stateFlow.value.state == VpnState.CONNECTED
                    val settings = settingsStore.getSettings()
                    if (isConnected && settings.tailscaleEnabled && ConcordCore.isReady) {
                        val activePair = profileStore.getActiveProfile()
                        if (activePair != null) {
                            try {
                                ConcordCore.applyProfileForSettings(
                                    profilePath = activePair.second.absolutePath,
                                    settings = settings,
                                    tailscaleAuthKey = settingsStore.readTailscaleAuthKey(),
                                )
                            } catch (t: Throwable) {
                                runCatching { settingsStore.setTailscaleAuthKey(previousKey) }
                                throw t
                            }
                            runCatching { ConcordCore.patchConfig(settings.toCorePatchJson()) }
                        }
                    }
                    JSONObject()
                        .put("ok", true)
                        .put("hasAuthKey", hasKey)
                        .put("tailscaleHasAuthKey", hasKey)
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
                "applyCompose" -> {
                    val initResult = ConcordCore.ensureInitialized(app)
                    if (initResult.isFailure) {
                        throw initResult.exceptionOrNull()
                            ?: IllegalStateException("Concord core failed to initialize")
                    }
                    val activePair = profileStore.getActiveProfile()
                        ?: throw IllegalStateException("No active profile selected. Import a YAML profile first.")
                    val composePayload = params.optJSONObject("compose") ?: params
                    val settings = settingsStore.getSettings()
                    val result = ConcordCore.applyCompose(
                        profilePath = activePair.second.absolutePath,
                        composeInput = composePayload,
                        settings = settings,
                        tailscaleAuthKey = settingsStore.readTailscaleAuthKey(),
                    )
                    runCatching { ConcordCore.patchConfig(settings.toCorePatchJson()) }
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
                    if (ConcordCore.isReady) {
                        runCatching { ConcordCore.setPressure(level) }
                        if (release || level >= 2) {
                            runCatching { ConcordCore.releaseMemory() }
                        }
                    }
                    JSONObject().put("ok", true)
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
        val corePort = runCatching {
            ConcordCore.generalConfig().optInt("mixedPort", 0)
        }.getOrDefault(0)
        return when {
            corePort in 1..65535 -> corePort
            settings.mixedPort in 1..65535 -> settings.mixedPort
            else -> 0
        }
    }

    private fun enrichSnapshot(app: PrismeApp, snapshot: VpnSnapshot): VpnSnapshot {
        val active = app.profileStore.getActiveProfile()?.first
        return snapshot.copy(
            activeProfileId = snapshot.activeProfileId ?: active?.id,
            activeProfileName = snapshot.activeProfileName ?: active?.name,
        )
    }

    private fun onAllUiClientsDisconnected(app: PrismeApp) {
        if (!ConcordCore.isReady) return
        val shouldTrim = runCatching { app.vpnSettingsStore.getSettings().backgroundMemoryTrim }
            .getOrDefault(true)
        if (!shouldTrim) return
        serverScope.launch {
            runCatching { ConcordCore.setPressure(1) }
            runCatching { ConcordCore.releaseMemory() }
        }
    }
}
