package dev.prisme.concord

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.IBinder
import android.os.Process
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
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
    private val bound = AtomicBoolean(false)
    private val hasReadyOnce = AtomicBoolean(false)
    private val connectionGeneration = AtomicInteger(0)
    private val nextCtlId = AtomicLong(1L)
    private val pendingCtl = ConcurrentHashMap<Long, CompletableDeferred<JSONObject>>()

    private val writeLock = Any()
    private val socketLock = Any()

    @Volatile
    private var activeSocket: LocalSocket? = null

    @Volatile
    private var activeOut: DataOutputStream? = null

    @Volatile
    private var connectedSignal = CompletableDeferred<Unit>()

    val cachedVpnState = AtomicReference<JSONObject>(VpnSnapshot().toJson())

    @Volatile
    var cachedRpcReady: Boolean = false
        private set

    @Volatile
    var cachedCoreError: String? = null
        private set

    private val serviceConnectedSignal = CompletableDeferred<Unit>()

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            serviceConnectedSignal.complete(Unit)
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            disconnectSocket()
        }
    }

    fun start() {
        val intent = Intent(appContext, PrismeVpnService::class.java).apply {
            action = PrismeVpnService.ACTION_BIND_IPC
        }
        try {
            val ok = appContext.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
            bound.set(ok)
        } catch (t: Throwable) {
            Log.e(TAG, "bindService(ACTION_BIND_IPC) failed", t)
        }

        clientScope.launch {
            runCatching { withTimeout(3_000L) { serviceConnectedSignal.await() } }
            connectionLoop()
        }
    }

    private suspend fun connectionLoop() {
        var backoffMs = 80L
        while (!closed.get()) {
            var socket: LocalSocket? = null
            try {
                val socketFile = VpnIpcProtocol.resolveSocketFile(appContext)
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
                val input = DataInputStream(BufferedInputStream(socket.inputStream, 32 * 1024))
                val out = DataOutputStream(BufferedOutputStream(socket.outputStream, 32 * 1024))

                connectionGeneration.incrementAndGet()
                synchronized(socketLock) {
                    activeSocket = socket
                    activeOut = out
                    connectedSignal.complete(Unit)
                }
                backoffMs = 80L

                while (!closed.get()) {
                    val frameStr = VpnIpcProtocol.readFrame(input) ?: break
                    handleIncomingFrame(frameStr)
                }
            } catch (t: Throwable) {
                if (!closed.get()) {
                    Log.d(TAG, "IPC socket loop reconnecting: ${t.message}")
                }
            } finally {
                synchronized(socketLock) {
                    if (activeSocket === socket) {
                        activeSocket = null
                        activeOut = null
                        if (connectedSignal.isCompleted) {
                            connectedSignal = CompletableDeferred()
                        }
                    }
                }
                runCatching { socket?.close() }
                failAllPendingCtl("IPC connection to :vpn reset")
            }

            if (!closed.get()) {
                delay(backoffMs)
                backoffMs = (backoffMs * 2).coerceAtMost(2_000L)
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
                        val reconnected = if (cachedRpcReady) {
                            hasReadyOnce.getAndSet(true)
                        } else {
                            false
                        }
                        onCoreReady(cachedRpcReady, cachedCoreError, reconnected, connectionGeneration.get())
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
            return JSONObject().put("error", "IPC client closed").toString()
        }
        val ready = if (activeOut != null) {
            true
        } else {
            runBlocking(Dispatchers.IO) { awaitConnected(3_500L) }
        }
        val out = activeOut
        if (!ready || out == null) {
            return JSONObject().put("error", "VPN core IPC is not connected").toString()
        }
        return try {
            val frame = JSONObject()
                .put("type", "rpc")
                .put("payload", rawJson)
            VpnIpcProtocol.writeFrame(out, writeLock, frame.toString())
            ""
        } catch (t: Throwable) {
            JSONObject().put("error", t.message ?: "IPC send failed").toString()
        }
    }

    fun sendRpcReset() {
        val out = activeOut ?: return
        clientScope.launch {
            runCatching {
                val frame = JSONObject().put("type", "rpcReset")
                VpnIpcProtocol.writeFrame(out, writeLock, frame.toString())
            }
        }
    }

    suspend fun callCtl(
        cmd: String,
        params: JSONObject? = null,
        timeoutMs: Long = 20_000L,
    ): JSONObject {
        if (closed.get()) {
            throw IllegalStateException("IPC client closed")
        }
        if (!awaitConnected(3_500L)) {
            throw IllegalStateException("Unable to connect to :vpn IPC service")
        }
        val out = activeOut ?: throw IllegalStateException("IPC output stream unavailable")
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

        try {
            VpnIpcProtocol.writeFrame(out, writeLock, frame.toString())
            return withTimeout(timeoutMs) {
                deferred.await()
            }
        } finally {
            pendingCtl.remove(id)
        }
    }

    fun callCtlSync(
        cmd: String,
        params: JSONObject? = null,
        timeoutMs: Long = 10_000L,
    ): JSONObject {
        return runBlocking(Dispatchers.IO) {
            callCtl(cmd, params, timeoutMs)
        }
    }

    fun sendMemoryPressureAsync(level: Int, release: Boolean) {
        if (closed.get() || activeOut == null) return
        clientScope.launch {
            runCatching {
                callCtl(
                    "memoryPressure",
                    JSONObject().put("level", level).put("release", release),
                    timeoutMs = 3_000L,
                )
            }
        }
    }

    private fun disconnectSocket() {
        synchronized(socketLock) {
            runCatching { activeSocket?.close() }
            activeSocket = null
            activeOut = null
        }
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
        disconnectSocket()
        failAllPendingCtl("IPC client closed")
        if (bound.compareAndSet(true, false)) {
            runCatching { appContext.unbindService(serviceConnection) }
        }
        clientScope.cancel()
    }

    companion object {
        private const val TAG = "VpnIpcClient"
    }
}
