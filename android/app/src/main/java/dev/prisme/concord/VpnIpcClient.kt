package dev.prisme.concord

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.IBinder
import android.os.Process
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * UI-process client communicating with `:vpn` over a mutually UID-authenticated app-private
 * filesystem LocalSocket (`noBackupFilesDir/vpn.ipc.sock`).
 *
 * Uses `bindService(ACTION_BIND_IPC, BIND_AUTO_CREATE)` purely as a zero-byte lifecycle wake
 * handle so `:vpn` can serve queries even while VPN is OFF, while transferring all JSON-RPC 2.0
 * traffic and control requests over the length-prefixed LocalSocket (no 1 MiB Binder ceiling).
 */
class VpnIpcClient(
    private val context: Context,
    private val onRpcMessage: (String) -> Unit,
    private val onVpnState: (JSONObject) -> Unit,
    private val onCoreReady: (Boolean, String?, Boolean, Int) -> Unit = { _, _, _, _ -> },
) {
    private val appContext = context.applicationContext
    private val clientScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val closed = AtomicBoolean(false)
    private val hasReadyOnce = AtomicBoolean(false)
    private val pendingRpcReset = AtomicBoolean(false)
    private val connectionGeneration = AtomicInteger(0)
    private val nextCtlId = AtomicLong(1L)
    private val pendingCtl = ConcurrentHashMap<Long, CompletableDeferred<JSONObject>>()

    private val writeLock = Any()
    private val socketLock = Any()
    private val pauseLock = Any()

    internal enum class BackgroundPauseState {
        ACTIVE,
        DRAINING,
        PAUSED,
        CLOSED,
    }

    /**
     * Coordinates `onStop()` background pause while protecting in-flight `pendingCtl` requests
     * (such as AI chat, subscription refresh, or settings apply) up to a bounded grace window.
     * When no control requests are pending, disconnects and unbinds immediately.
     */
    internal class BackgroundPauseController(
        private val hasPendingCtl: () -> Boolean,
        private val onEnterPauseOrDrain: () -> Unit = {},
        private val onDisconnectAndUnbind: () -> Unit,
        private val onFailPendingCtl: (String) -> Unit,
        private val onEnsureBound: () -> Unit,
        private val onResumeWakeup: () -> Unit,
        private val scheduleGraceTimeout: (Long, () -> Unit) -> Job,
        private val graceTimeoutMs: Long = BACKGROUND_PAUSE_GRACE_MS,
    ) {
        private val lock = Any()
        private var state: BackgroundPauseState = BackgroundPauseState.ACTIVE
        private var pauseGeneration: Long = 0L
        private var drainTimerJob: Job? = null

        fun currentState(): BackgroundPauseState = synchronized(lock) { state }

        fun isPausedOrDraining(): Boolean = synchronized(lock) {
            state == BackgroundPauseState.PAUSED || state == BackgroundPauseState.DRAINING
        }

        fun isHardPaused(): Boolean = synchronized(lock) {
            state == BackgroundPauseState.PAUSED
        }

        fun isDraining(): Boolean = synchronized(lock) {
            state == BackgroundPauseState.DRAINING
        }

        fun isClosed(): Boolean = synchronized(lock) {
            state == BackgroundPauseState.CLOSED
        }

        fun requestPause() {
            val immediate: Boolean
            val gen: Long
            synchronized(lock) {
                if (state != BackgroundPauseState.ACTIVE) return
                gen = ++pauseGeneration
                onEnterPauseOrDrain()
                if (hasPendingCtl()) {
                    state = BackgroundPauseState.DRAINING
                    immediate = false
                } else {
                    state = BackgroundPauseState.PAUSED
                    immediate = true
                }
            }
            if (immediate) {
                onDisconnectAndUnbind()
                onFailPendingCtl("UI process paused in background")
                return
            }
            val timer = scheduleGraceTimeout(graceTimeoutMs) {
                finalizePause(expectedGen = gen, failReason = "UI process paused in background")
            }
            var cancelTimer = false
            var drainAlreadyEmpty = false
            synchronized(lock) {
                if (state == BackgroundPauseState.DRAINING && pauseGeneration == gen) {
                    drainTimerJob = timer
                    if (!hasPendingCtl()) {
                        drainAlreadyEmpty = true
                    }
                } else {
                    cancelTimer = true
                }
            }
            if (cancelTimer) {
                timer.cancel()
            } else if (drainAlreadyEmpty) {
                finalizePause(expectedGen = gen, failReason = null)
            }
        }

        fun onPendingCtlDrained() {
            val gen = synchronized(lock) {
                if (state == BackgroundPauseState.DRAINING && !hasPendingCtl()) {
                    pauseGeneration
                } else {
                    -1L
                }
            }
            if (gen >= 0L) {
                finalizePause(expectedGen = gen, failReason = null)
            }
        }

        fun onSocketResetWhileDraining() {
            val gen = synchronized(lock) {
                if (state == BackgroundPauseState.DRAINING) pauseGeneration else -1L
            }
            if (gen >= 0L) {
                finalizePause(expectedGen = gen, failReason = "UI process paused in background")
            }
        }

        private fun finalizePause(expectedGen: Long, failReason: String?) {
            val timerToCancel: Job?
            val shouldFinalize: Boolean
            synchronized(lock) {
                if (state == BackgroundPauseState.DRAINING && pauseGeneration == expectedGen) {
                    state = BackgroundPauseState.PAUSED
                    timerToCancel = drainTimerJob
                    drainTimerJob = null
                    shouldFinalize = true
                } else {
                    timerToCancel = null
                    shouldFinalize = false
                }
            }
            if (!shouldFinalize) return
            timerToCancel?.cancel()
            onDisconnectAndUnbind()
            if (failReason != null) {
                onFailPendingCtl(failReason)
            }
        }

        fun resume(): Boolean {
            val timerToCancel: Job?
            val wasPausedOrDraining: Boolean
            synchronized(lock) {
                if (state == BackgroundPauseState.CLOSED || state == BackgroundPauseState.ACTIVE) {
                    return false
                }
                wasPausedOrDraining = true
                state = BackgroundPauseState.ACTIVE
                pauseGeneration++
                timerToCancel = drainTimerJob
                drainTimerJob = null
            }
            timerToCancel?.cancel()
            onEnsureBound()
            onResumeWakeup()
            return wasPausedOrDraining
        }

        fun close() {
            val timerToCancel: Job?
            synchronized(lock) {
                if (state == BackgroundPauseState.CLOSED) return
                state = BackgroundPauseState.CLOSED
                pauseGeneration++
                timerToCancel = drainTimerJob
                drainTimerJob = null
            }
            timerToCancel?.cancel()
        }
    }

    @Volatile
    private var activeSocket: LocalSocket? = null

    @Volatile
    private var activeOut: DataOutputStream? = null

    @Volatile
    private var stableConnectionAchieved: Boolean = false

    @Volatile
    private var connectedSignal = CompletableDeferred<Unit>()

    @Volatile
    private var resumeSignal = CompletableDeferred<Unit>()

    val cachedVpnState = AtomicReference<JSONObject>(VpnSnapshot().toJson())

    @Volatile
    var cachedRpcReady: Boolean = false
        private set

    @Volatile
    var cachedCoreError: String? = null
        private set

    @Volatile
    var lastReadyGeneration: Int = 0
        private set

    /**
     * Generation-guarded `ServiceConnection` lifecycle coordinator.
     *
     * Uses a distinct `ServiceConnection` per bind attempt and checks both connection identity and
     * bind generation so late `onServiceConnected`/`onServiceDisconnected`/`onBindingDied` callbacks
     * arriving after `unbindService()` can never complete a newer binding's signal, corrupt an
     * active socket, or leak a `BIND_AUTO_CREATE` hold while backgrounded.
     */
    internal class ServiceBindController(
        private val bindFn: (ServiceConnection) -> Boolean,
        private val unbindFn: (ServiceConnection) -> Unit,
        private val onDisconnected: () -> Unit,
        private val onBindingDiedWhileActive: () -> Unit,
    ) {
        private val lock = Any()
        private var bound: Boolean = false
        private var bindGeneration: Long = 0L
        private var activeConnection: ServiceConnection? = null
        private var connectedSignal: CompletableDeferred<Unit> = CompletableDeferred()

        fun isBound(): Boolean = synchronized(lock) { bound }

        fun currentBindGeneration(): Long = synchronized(lock) { bindGeneration }

        fun currentConnectedSignal(): CompletableDeferred<Unit> = synchronized(lock) { connectedSignal }

        fun ensureBound(canBind: () -> Boolean): Boolean {
            val conn: ServiceConnection
            val gen: Long
            synchronized(lock) {
                if (bound) return true
                if (!canBind()) return false
                gen = ++bindGeneration
                val signal = CompletableDeferred<Unit>()
                conn = object : ServiceConnection {
                    override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                        var staleToUnbind: ServiceConnection? = null
                        synchronized(lock) {
                            if (activeConnection === this && bindGeneration == gen && bound && canBind()) {
                                signal.complete(Unit)
                            } else if (activeConnection === this) {
                                bound = false
                                activeConnection = null
                                bindGeneration++
                                connectedSignal.complete(Unit)
                                staleToUnbind = this
                            }
                        }
                        if (staleToUnbind != null) {
                            runCatching { unbindFn(staleToUnbind) }
                        }
                    }

                    override fun onServiceDisconnected(name: ComponentName?) {
                        val isCurrent = synchronized(lock) {
                            activeConnection === this && bindGeneration == gen && bound
                        }
                        if (isCurrent) {
                            onDisconnected()
                        }
                    }

                    override fun onBindingDied(name: ComponentName?) {
                        var connToUnbind: ServiceConnection? = null
                        val shouldNotifyDisconnected: Boolean
                        val shouldRebind: Boolean
                        synchronized(lock) {
                            if (activeConnection === this && bindGeneration == gen && bound) {
                                bound = false
                                activeConnection = null
                                bindGeneration++
                                connToUnbind = this
                                connectedSignal.complete(Unit)
                                shouldNotifyDisconnected = true
                                shouldRebind = canBind()
                            } else {
                                shouldNotifyDisconnected = false
                                shouldRebind = false
                            }
                        }
                        if (shouldNotifyDisconnected) {
                            onDisconnected()
                        }
                        if (connToUnbind != null) {
                            runCatching { unbindFn(connToUnbind) }
                        }
                        if (shouldRebind) {
                            onBindingDiedWhileActive()
                        }
                    }
                }
                activeConnection = conn
                connectedSignal = signal
                bound = true
            }

            val ok = try {
                bindFn(conn)
            } catch (_: Throwable) {
                false
            }
            if (!ok) {
                synchronized(lock) {
                    if (activeConnection === conn && bindGeneration == gen) {
                        bound = false
                        activeConnection = null
                        bindGeneration++
                        connectedSignal.complete(Unit)
                    }
                }
                runCatching { unbindFn(conn) }
                return false
            }

            // Guard against pauseForBackground()/close() racing while bindFn(conn) was in flight.
            var shouldUnbindStale = false
            synchronized(lock) {
                if (activeConnection !== conn || bindGeneration != gen) {
                    shouldUnbindStale = true
                } else if (!canBind()) {
                    bound = false
                    activeConnection = null
                    bindGeneration++
                    connectedSignal.complete(Unit)
                    shouldUnbindStale = true
                }
            }
            if (shouldUnbindStale) {
                runCatching { unbindFn(conn) }
                return false
            }
            return true
        }

        fun unbind(): Boolean {
            val connToUnbind: ServiceConnection?
            synchronized(lock) {
                if (!bound) return false
                bound = false
                connToUnbind = activeConnection
                activeConnection = null
                bindGeneration++
                connectedSignal.complete(Unit)
            }
            if (connToUnbind != null) {
                runCatching { unbindFn(connToUnbind) }
                return true
            }
            return false
        }
    }

    private val bindController: ServiceBindController = ServiceBindController(
        bindFn = { conn ->
            val intent = Intent(appContext, PrismeVpnService::class.java).apply {
                action = PrismeVpnService.ACTION_BIND_IPC
            }
            try {
                appContext.bindService(intent, conn, Context.BIND_AUTO_CREATE)
            } catch (t: Throwable) {
                Log.e(TAG, "bindService(ACTION_BIND_IPC) failed", t)
                false
            }
        },
        unbindFn = { conn ->
            appContext.unbindService(conn)
        },
        onDisconnected = {
            disconnectSocket()
            notifyVpnProcessDisconnected()
        },
        onBindingDiedWhileActive = {
            if (!closed.get() && !pauseController.isPausedOrDraining()) {
                bindVpnService()
            } else {
                pauseController.onSocketResetWhileDraining()
            }
        },
    )

    private val pauseController: BackgroundPauseController = BackgroundPauseController(
        hasPendingCtl = { pendingCtl.isNotEmpty() },
        onEnterPauseOrDrain = {
            synchronized(pauseLock) {
                resumeSignal = CompletableDeferred()
            }
        },
        onDisconnectAndUnbind = {
            disconnectSocket()
            bindController.unbind()
        },
        onFailPendingCtl = { reason ->
            failAllPendingCtl(reason)
        },
        onEnsureBound = {
            if (!bindController.isBound()) {
                bindVpnService()
            }
        },
        onResumeWakeup = {
            val sig = synchronized(pauseLock) { resumeSignal }
            sig.complete(Unit)
        },
        scheduleGraceTimeout = { timeoutMs, onTimeout ->
            clientScope.launch {
                delay(timeoutMs)
                onTimeout()
            }
        },
    )

    private fun notifyVpnProcessDisconnected() {
        if (closed.get() || pauseController.isPausedOrDraining()) return
        val prev = cachedVpnState.get()
        val prevState = prev.optNullableString("state") ?: "OFF"
        if (prevState == "CONNECTED" || prevState == "STARTING" || prevState == "STOPPING") {
            val offline = JSONObject(prev.toString())
                .put("state", "OFF")
                .put("error", "VPN service disconnected")
                .put("uptimeSec", 0)
            cachedVpnState.set(offline)
            onVpnState(offline)
        }
    }

    private fun bindVpnService() {
        bindController.ensureBound(canBind = { !closed.get() && !pauseController.isHardPaused() })
    }

    private suspend fun awaitServiceBound(timeoutMs: Long) {
        if (closed.get() || pauseController.isPausedOrDraining()) return
        val signal = bindController.currentConnectedSignal()
        runCatching { withTimeout(timeoutMs) { signal.await() } }
    }

    fun start() {
        bindVpnService()

        clientScope.launch {
            val socketFile = VpnIpcProtocol.resolveSocketFile(appContext)
            if (!shouldSkipServiceBindWait(socketFile, priorConnectFailed = false)) {
                awaitServiceBound(SERVICE_CONNECT_TIMEOUT_MS)
            }
            connectionLoop()
        }
    }

    /**
     * Releases the LocalSocket and unbinds `ACTION_BIND_IPC` while the UI Activity is backgrounded
     * so Android Cached App Freezer cannot freeze an active socket reader, `:vpn` can trim memory
     * while VPN is active, and `:vpn` is free to exit cleanly when VPN is OFF.
     *
     * When control requests (`pendingCtl`) are actively in flight, delays teardown until they
     * finish (or up to [BACKGROUND_PAUSE_GRACE_MS]) so brief screen-offs or app switches do not
     * turn long-running operations into spurious errors.
     */
    fun pauseForBackground() {
        if (closed.get()) return
        pauseController.requestPause()
    }

    /**
     * Re-binds `ACTION_BIND_IPC` and re-enables the LocalSocket reconnect loop when the UI
     * Activity returns to foreground.
     */
    fun resumeFromBackground() {
        if (closed.get()) return
        pauseController.resume()
    }

    internal fun isBound(): Boolean = bindController.isBound()

    private suspend fun connectionLoop() {
        var backoffMs = INITIAL_BACKOFF_MS
        var priorConnectFailed = false
        while (!closed.get()) {
            if (pauseController.isPausedOrDraining()) {
                val sig = synchronized(pauseLock) {
                    if (!pauseController.isPausedOrDraining() || closed.get()) null else resumeSignal
                }
                if (sig != null) {
                    runCatching { sig.await() }
                }
                backoffMs = INITIAL_BACKOFF_MS
                priorConnectFailed = false
                if (!closed.get() && !pauseController.isPausedOrDraining()) {
                    if (!bindController.isBound()) {
                        bindVpnService()
                    }
                    val socketFile = VpnIpcProtocol.resolveSocketFile(appContext)
                    if (!shouldSkipServiceBindWait(socketFile, priorConnectFailed = false)) {
                        awaitServiceBound(SERVICE_REBIND_WAIT_MS)
                    }
                }
                continue
            }

            val socketFile = VpnIpcProtocol.resolveSocketFile(appContext)
            if (!bindController.isBound()) {
                bindVpnService()
                if (!shouldSkipServiceBindWait(socketFile, priorConnectFailed = priorConnectFailed)) {
                    awaitServiceBound(SERVICE_REBIND_WAIT_MS)
                }
                if (closed.get() || pauseController.isPausedOrDraining()) continue
            }

            var socket: LocalSocket? = null
            var connectedAtMs = 0L
            stableConnectionAchieved = false
            var connectedOk = false
            try {
                socket = LocalSocket()
                socket.connect(
                    LocalSocketAddress(
                        socketFile.absolutePath,
                        LocalSocketAddress.Namespace.FILESYSTEM,
                    ),
                )
                val peerCreds = socket.peerCredentials
                if (peerCreds == null || peerCreds.uid != Process.myUid()) {
                    throw SecurityException("Rejected unauthorized IPC server UID: ${peerCreds?.uid}")
                }
                if (closed.get() || pauseController.isPausedOrDraining()) {
                    runCatching { socket.close() }
                    continue
                }
                val input = DataInputStream(BufferedInputStream(socket.inputStream, 32 * 1024))
                val out = DataOutputStream(BufferedOutputStream(socket.outputStream, 32 * 1024))

                connectionGeneration.incrementAndGet()
                val accepted = synchronized(socketLock) {
                    if (closed.get() || pauseController.isPausedOrDraining()) {
                        false
                    } else {
                        activeSocket = socket
                        activeOut = out
                        connectedAtMs = SystemClock.elapsedRealtime()
                        connectedSignal.complete(Unit)
                        true
                    }
                }
                if (!accepted) {
                    runCatching { socket.close() }
                    continue
                }
                connectedOk = true
                priorConnectFailed = false

                while (!closed.get() && !pauseController.isHardPaused()) {
                    val frameStr = VpnIpcProtocol.readFrame(input) ?: break
                    handleIncomingFrame(frameStr)
                    if (stableConnectionAchieved) {
                        backoffMs = INITIAL_BACKOFF_MS
                    }
                }
            } catch (t: Throwable) {
                if (!connectedOk) {
                    priorConnectFailed = true
                }
                if (!closed.get() && !pauseController.isPausedOrDraining()) {
                    Log.d(TAG, "IPC socket loop reconnecting: ${t.message}")
                }
            } finally {
                val stayedHealthy = stableConnectionAchieved ||
                    (connectedAtMs > 0L && SystemClock.elapsedRealtime() - connectedAtMs >= STABLE_CONNECTION_MS)
                if (stayedHealthy) {
                    backoffMs = INITIAL_BACKOFF_MS
                }
                val sockToClose = socket
                synchronized(socketLock) {
                    if (activeSocket === sockToClose) {
                        activeSocket = null
                        activeOut = null
                        cachedRpcReady = false
                        pendingRpcReset.set(false)
                        if (connectedSignal.isCompleted) {
                            connectedSignal = CompletableDeferred()
                        }
                    }
                }
                closeSocketGracefully(sockToClose)
                failAllPendingCtl("IPC connection to :vpn reset")
                if (pauseController.isDraining()) {
                    pauseController.onSocketResetWhileDraining()
                }
            }

            if (!closed.get() && !pauseController.isPausedOrDraining()) {
                if (!connectedOk && !bindController.currentConnectedSignal().isCompleted) {
                    awaitServiceBound(SERVICE_REBIND_WAIT_MS)
                } else {
                    delay(backoffMs)
                    backoffMs = (backoffMs * 2).coerceAtMost(MAX_BACKOFF_MS)
                }
            }
        }
    }

    private fun handleIncomingFrame(frameStr: String) {
        val env = try {
            JSONObject(frameStr)
        } catch (_: Throwable) {
            return
        }
        when (env.optNullableString("type")) {
            "rpc" -> {
                val payload = env.optNullableString("payload") ?: return
                onRpcMessage(payload)
            }
            "event" -> {
                val name = env.optNullableString("name")
                val data = env.optJSONObject("data") ?: return
                when (name) {
                    "vpnState" -> {
                        cachedVpnState.set(data)
                        onVpnState(data)
                    }
                    "coreReady" -> {
                        cachedRpcReady = data.optBoolean("ready", false)
                        cachedCoreError = data.optNullableString("error")
                        val gen = connectionGeneration.get()
                        if (cachedRpcReady) {
                            stableConnectionAchieved = true
                            lastReadyGeneration = maxOf(lastReadyGeneration, gen)
                        }
                        val reconnected = if (cachedRpcReady) {
                            hasReadyOnce.getAndSet(true)
                        } else {
                            false
                        }
                        onCoreReady(cachedRpcReady, cachedCoreError, reconnected, gen)
                    }
                }
            }
            "ctlReply" -> {
                val id = env.optLong("id", 0L)
                val deferred = pendingCtl.remove(id) ?: return
                if (env.optBoolean("ok", false)) {
                    deferred.complete(env.optJSONObject("data") ?: JSONObject())
                } else {
                    val errMsg = env.optNullableString("error") ?: "IPC control error"
                    deferred.completeExceptionally(IllegalStateException(errMsg))
                }
            }
        }
    }

    fun isConnected(): Boolean = activeOut != null

    fun isPaused(): Boolean = pauseController.isPausedOrDraining()

    fun isClosed(): Boolean = closed.get()

    suspend fun awaitConnected(timeoutMs: Long = 3_500L): Boolean {
        if (activeOut != null) return true
        return try {
            withTimeout(timeoutMs) {
                connectedSignal.await()
            }
            activeOut != null
        } catch (_: Throwable) {
            false
        }
    }

    fun sendRpcSync(rawJson: String): String {
        if (closed.get()) {
            return JSONObject()
                .put("error", "IPC client closed")
                .put("code", "ipc_closed")
                .toString()
        }
        if (pauseController.isPausedOrDraining()) {
            return JSONObject()
                .put("error", "IPC client paused in background")
                .put("code", "ipc_paused")
                .put("transient", true)
                .toString()
        }
        if (activeOut == null) {
            return JSONObject()
                .put("error", "VPN core IPC is connecting")
                .put("code", "ipc_connecting")
                .put("transient", true)
                .toString()
        }
        return try {
            // Acquire and validate activeOut strictly inside writeLock so a concurrent reconnect
            // can never lose pendingRpcReset onto a stale output stream.
            synchronized(writeLock) {
                val out = activeOut ?: return JSONObject()
                    .put("error", "VPN core IPC is connecting")
                    .put("code", "ipc_connecting")
                    .put("transient", true)
                    .toString()
                if (pendingRpcReset.compareAndSet(true, false)) {
                    val resetFrame = JSONObject().put("type", "rpcReset")
                    VpnIpcProtocol.writeFrame(out, writeLock, resetFrame.toString())
                }
                val frame = JSONObject()
                    .put("type", "rpc")
                    .put("payload", rawJson)
                VpnIpcProtocol.writeFrame(out, writeLock, frame.toString())
            }
            ""
        } catch (ioe: IOException) {
            if (ioe.message?.contains("exceeds 20 MiB") != true) {
                disconnectSocket()
            }
            JSONObject()
                .put("error", ioe.message ?: "IPC send failed")
                .put("code", "ipc_io_error")
                .put("transient", true)
                .toString()
        } catch (t: Throwable) {
            JSONObject()
                .put("error", t.message ?: "IPC send failed")
                .toString()
        }
    }

    fun sendRpcReset() {
        if (activeOut == null) return
        pendingRpcReset.set(true)
        clientScope.launch {
            runCatching {
                synchronized(writeLock) {
                    val out = activeOut ?: return@synchronized
                    if (pendingRpcReset.compareAndSet(true, false)) {
                        val frame = JSONObject().put("type", "rpcReset")
                        VpnIpcProtocol.writeFrame(out, writeLock, frame.toString())
                    }
                }
            }
        }
    }

    suspend fun callCtl(
        cmd: String,
        params: JSONObject? = null,
        timeoutMs: Long = 20_000L,
        connectTimeoutMs: Long = 3_500L,
    ): JSONObject {
        if (closed.get()) {
            throw IllegalStateException("IPC client closed")
        }
        if (pauseController.isPausedOrDraining()) {
            throw IllegalStateException("IPC client paused in background")
        }
        if (!awaitConnected(connectTimeoutMs)) {
            throw IllegalStateException("Unable to connect to :vpn IPC service")
        }
        val id = nextCtlId.getAndIncrement()
        val deferred = CompletableDeferred<JSONObject>()
        pendingCtl[id] = deferred

        val frame = JSONObject()
            .put("type", "ctl")
            .put("id", id)
            .put("cmd", cmd)
        if (params != null) {
            frame.put("params", params)
        }

        val encodedFrame = frame.toString()
        val callGen = try {
            synchronized(writeLock) {
                if (closed.get()) {
                    throw IllegalStateException("IPC client closed")
                }
                if (pauseController.isPausedOrDraining()) {
                    throw IllegalStateException("IPC client paused in background")
                }
                val out = activeOut ?: throw IllegalStateException("IPC output stream unavailable")
                val gen = connectionGeneration.get()
                VpnIpcProtocol.writeFrame(out, writeLock, encodedFrame)
                gen
            }
        } catch (ioe: IOException) {
            pendingCtl.remove(id)
            if (ioe.message?.contains("exceeds 20 MiB") != true) {
                disconnectSocket()
            }
            throw ioe
        } catch (t: Throwable) {
            pendingCtl.remove(id)
            throw t
        }

        try {
            val result = withTimeout(timeoutMs) {
                deferred.await()
            }
            if (cmd == "getStatus") {
                val rpcReady = result.optBoolean("rpcReady", false)
                if (rpcReady && callGen > 0 && connectionGeneration.get() == callGen) {
                    cachedRpcReady = true
                    cachedCoreError = result.optNullableString("coreError")
                    lastReadyGeneration = maxOf(lastReadyGeneration, callGen)
                    stableConnectionAchieved = true
                    hasReadyOnce.set(true)
                }
            }
            return result
        } finally {
            pendingCtl.remove(id)
            if (pauseController.isDraining() && pendingCtl.isEmpty()) {
                pauseController.onPendingCtlDrained()
            }
        }
    }

    fun callCtlSync(
        cmd: String,
        params: JSONObject? = null,
        timeoutMs: Long = 10_000L,
        connectTimeoutMs: Long = 3_500L,
    ): JSONObject {
        return runBlocking(Dispatchers.IO) {
            callCtl(cmd, params, timeoutMs, connectTimeoutMs)
        }
    }

    fun sendMemoryPressureAsync(level: Int, release: Boolean, fromUiTrim: Boolean = false) {
        if (closed.get() || pauseController.isPausedOrDraining() || activeOut == null) return
        clientScope.launch {
            runCatching {
                callCtl(
                    "memoryPressure",
                    JSONObject()
                        .put("level", level)
                        .put("release", release)
                        .put("fromUiTrim", fromUiTrim),
                    timeoutMs = 3_000L,
                )
            }
        }
    }

    private fun closeSocketGracefully(sock: LocalSocket?) {
        if (sock == null) return
        // On Linux AF_UNIX LocalSocket, close() alone does not unblock a thread blocked in
        // readFrame()/recvmsg; shutdownInput + shutdownOutput must run before close().
        runCatching { sock.shutdownInput() }
        runCatching { sock.shutdownOutput() }
        runCatching { sock.close() }
    }

    private fun disconnectSocket() {
        val sock: LocalSocket?
        synchronized(socketLock) {
            sock = activeSocket
            activeSocket = null
            activeOut = null
            cachedRpcReady = false
            pendingRpcReset.set(false)
            if (connectedSignal.isCompleted) {
                connectedSignal = CompletableDeferred()
            }
        }
        closeSocketGracefully(sock)
    }

    private fun failAllPendingCtl(reason: String) {
        val err = IllegalStateException(reason)
        val keys = pendingCtl.keys.toList()
        for (key in keys) {
            pendingCtl.remove(key)?.completeExceptionally(err)
        }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        pauseController.close()
        synchronized(pauseLock) {
            resumeSignal.complete(Unit)
        }
        disconnectSocket()
        failAllPendingCtl("IPC client closed")
        bindController.unbind()
        clientScope.cancel()
    }

    companion object {
        private const val TAG = "VpnIpcClient"
        private const val INITIAL_BACKOFF_MS = 80L
        private const val MAX_BACKOFF_MS = 2_000L
        private const val STABLE_CONNECTION_MS = 3_000L
        private const val SERVICE_CONNECT_TIMEOUT_MS = 3_000L
        private const val SERVICE_REBIND_WAIT_MS = 1_500L
        internal const val BACKGROUND_PAUSE_GRACE_MS = 45_000L

        internal fun shouldSkipServiceBindWait(
            socketFile: File,
            priorConnectFailed: Boolean = false,
        ): Boolean {
            return !priorConnectFailed && socketFile.exists() && !socketFile.isDirectory
        }
    }
}
