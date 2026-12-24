package dev.prisme.concord

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.InetAddresses
import android.net.IpPrefix
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.VpnService
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.collection.LruCache
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.math.BigInteger
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicLong

enum class VpnState {
    OFF,
    STARTING,
    CONNECTED,
    STOPPING,
    ERROR,
}

data class VpnSnapshot(
    val state: VpnState = VpnState.OFF,
    val error: String? = null,
    val activeProfileId: String? = null,
    val activeProfileName: String? = null,
    val mode: String = "rule",
    val startedAtElapsedMs: Long? = null,
) {
    fun uptimeSec(): Long {
        val started = startedAtElapsedMs ?: return 0L
        if (state != VpnState.CONNECTED) return 0L
        return ((SystemClock.elapsedRealtime() - started) / 1000L).coerceAtLeast(0L)
    }

    fun toJson(): JSONObject = JSONObject()
        .put("state", state.name)
        .put("error", error ?: JSONObject.NULL)
        .put("activeProfileId", activeProfileId ?: JSONObject.NULL)
        .put("activeProfileName", activeProfileName ?: JSONObject.NULL)
        .put("mode", mode)
        .put("uptimeSec", uptimeSec())
}

/**
 * Isolated `:vpn` process Android VpnService driving Concord's embedded Rust userspace TUN stack.
 *
 * Critical safety invariants:
 * - Runs in `android:process=":vpn"` with zero WebView overhead so background resident memory
 *   remains minimal after the UI Activity exits.
 * - `VpnService.Builder.establish()!!.detachFd()` transfers raw fd ownership directly to
 *   `concord_adopt_fd`. `ParcelFileDescriptor.close()` and `close(rawFd)` are NEVER called.
 * - `concord_set_platform_host` is registered BEFORE `tun.start` and cleared (`null`) on stop /
 *   `onRevoke()` / error rollback so no JNI global reference to this Service ever leaks.
 * - Per-app `blacklist` (`addDisallowedApplication`) and `whitelist` (`addAllowedApplication`)
 *   are strictly mutually exclusive and always prevent self-routing loops.
 */
class PrismeVpnService : VpnService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lifecycleMutex = Mutex()
    private val speedWatchMutex = Mutex()
    private val uidPackageCache = createUidPackageCache()
    private val networkLock = Any()
    private val ipcBinder = Binder()

    private data class TrackedNetwork(
        val capabilities: NetworkCapabilities? = null,
        val linkProperties: LinkProperties? = null,
    )

    private val trackedNetworks = LinkedHashMap<Network, TrackedNetwork>()
    private var activePrimaryNetwork: Network? = null
    private var lastDnsSignature: String? = null
    private var hadOfflineGap = false
    private var pendingNetworkUpdate = false
    private var pendingNetworkDns: List<String>? = null
    private var pendingNetworkInterfaceChanged = false
    private var networkUpdateJob: Job? = null

    @Volatile
    private var activeTunDnsIp: String = DEFAULT_TUN_DNS_IP

    @Volatile
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    internal data class StartTokens(
        val opSeq: Long,
        val startGeneration: Long,
        val startId: Int,
    )

    internal data class StopTokens(
        val opSeq: Long,
        val startId: Int,
    )

    /**
     * Thread-safe lifecycle generation gate preventing out-of-order `STOP`/`onRevoke`/`START`/
     * `APPLY_ACTIVE_PROFILE` races from tearing down a newer active tunnel or leaving zombie FGS.
     */
    internal class LifecycleFsm {
        private val lock = Any()
        private var desiredRunning = false
        private var opSeq = 0L
        private var startGeneration = 0L
        private var latestStartId = -1
        private var destroyed = false

        fun isDesiredRunning(): Boolean = synchronized(lock) { desiredRunning }
        fun isDestroyed(): Boolean = synchronized(lock) { destroyed }
        fun currentOpSeq(): Long = synchronized(lock) { opSeq }
        fun currentStartGeneration(): Long = synchronized(lock) { startGeneration }
        fun currentLatestStartId(): Int = synchronized(lock) { latestStartId }

        fun onStartRequested(startId: Int): StartTokens = synchronized(lock) {
            if (startId >= 0) latestStartId = startId
            desiredRunning = true
            val seq = ++opSeq
            val sGen = ++startGeneration
            StartTokens(opSeq = seq, startGeneration = sGen, startId = startId)
        }

        fun onStopRequested(startId: Int): StopTokens = synchronized(lock) {
            if (startId >= 0) latestStartId = startId
            desiredRunning = false
            val seq = ++opSeq
            StopTokens(opSeq = seq, startId = startId)
        }

        fun onRevoked(): StopTokens = synchronized(lock) {
            desiredRunning = false
            val seq = ++opSeq
            StopTokens(opSeq = seq, startId = latestStartId)
        }

        fun onApplyProfileRequested(startId: Int): Boolean = synchronized(lock) {
            if (startId >= 0) latestStartId = startId
            desiredRunning && !destroyed
        }

        fun onDestroyed() = synchronized(lock) {
            destroyed = true
            desiredRunning = false
            opSeq++
        }

        fun canProceedWithStart(tokens: StartTokens): Boolean = synchronized(lock) {
            !destroyed && desiredRunning && opSeq == tokens.opSeq && startGeneration == tokens.startGeneration
        }

        fun canProceedWithStop(tokens: StopTokens): Boolean = synchronized(lock) {
            !destroyed && !desiredRunning && opSeq == tokens.opSeq
        }

        fun canFinalizeStop(tokens: StopTokens): Boolean = synchronized(lock) {
            !desiredRunning && opSeq == tokens.opSeq
        }

        fun canProceedWithApplyProfile(): Boolean = synchronized(lock) {
            !destroyed && desiredRunning
        }

        fun resolveStopSelfIdIfIdle(expectedStartId: Int, expectedOpSeq: Long? = null): Int? = synchronized(lock) {
            if (desiredRunning) return null
            if (expectedOpSeq != null) {
                if (opSeq != expectedOpSeq) return null
                return latestStartId
            }
            if (expectedStartId < 0 || expectedStartId == latestStartId) {
                return expectedStartId
            }
            return null
        }

        fun consumeStartErrorAndResolveStopSelfId(tokens: StartTokens): Int? = synchronized(lock) {
            if (startGeneration == tokens.startGeneration && opSeq == tokens.opSeq) {
                desiredRunning = false
                return latestStartId
            }
            return null
        }
    }

    internal val fsm = LifecycleFsm()

    @Volatile
    private var platformHostRegistered = false

    @Volatile
    private var startJob: Job? = null

    @Volatile
    private var stopJob: Job? = null

    @Volatile
    private var applyProfileJob: Job? = null

    @Volatile
    private var screenInteractive = true

    @Volatile
    private var screenReceiverRegistered = false

    @Volatile
    private var activeTrafficStream: ConcordCore.StreamHandle? = null
    private var trafficStreamListener: ((JSONObject) -> Unit)? = null
    private val controlResetListener: (Long) -> Unit = { _ ->
        if (!fsm.isDestroyed()) {
            serviceScope.launch {
                stopSpeedWatcher(resetNotification = false)
                reconcileSpeedWatcher()
            }
        }
    }
    @Volatile
    private var lastSpeedNotifAtMs: Long = 0L
    @Volatile
    private var lastSpeedNotifSignature: String? = null

    private val notificationManager: NotificationManager by lazy {
        getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    }

    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> {
                    screenInteractive = false
                    serviceScope.launch {
                        reconcileSpeedWatcher()
                    }
                }
                Intent.ACTION_SCREEN_ON -> {
                    screenInteractive = true
                    serviceScope.launch {
                        reconcileSpeedWatcher()
                    }
                }
            }
        }
    }

    private val connectivityManager: ConnectivityManager by lazy {
        getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    }

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        ensureNotificationChannel()
        VpnIpcServer.ensureStarted(applicationContext)
        screenInteractive = (getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isInteractive ?: true
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
        }
        ContextCompat.registerReceiver(this, screenStateReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        screenReceiverRegistered = true
        ConcordCore.addControlSessionResetListener(controlResetListener)
    }

    override fun onBind(intent: Intent?): IBinder? {
        if (intent?.action == ACTION_BIND_IPC) {
            VpnIpcServer.ensureStarted(applicationContext)
            return ipcBinder
        }
        return super.onBind(intent)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: ACTION_START
        when (action) {
            ACTION_STOP -> {
                val tokens = fsm.onStopRequested(startId)
                startJob?.cancel()
                startJob = null
                applyProfileJob?.cancel()
                applyProfileJob = null
                stopJob?.cancel()
                stopJob = serviceScope.launch {
                    stopTunnelInternal(errorMessage = null, tokens = tokens)
                }
            }
            ACTION_RESTART -> {
                val tokens = fsm.onStartRequested(startId)
                promoteToForeground(getString(R.string.vpn_notif_starting))
                updateState { it.copy(state = VpnState.STARTING, error = null, startedAtElapsedMs = null) }
                PrismeTileService.requestSync(applicationContext)
                stopJob?.cancel()
                stopJob = null
                startJob?.cancel()
                applyProfileJob?.cancel()
                applyProfileJob = null
                startJob = serviceScope.launch {
                    startTunnelInternal(forceRestart = true, tokens = tokens)
                }
            }
            ACTION_APPLY_ACTIVE_PROFILE -> {
                val shouldRun = fsm.onApplyProfileRequested(startId)
                applyProfileJob?.cancel()
                applyProfileJob = null
                if (!shouldRun) {
                    if (stopJob?.isActive != true) {
                        val stopId = fsm.resolveStopSelfIdIfIdle(expectedStartId = startId)
                        if (stopId != null) {
                            stopForegroundCompat()
                            if (stopId >= 0) stopSelf(stopId) else stopSelf()
                        }
                    }
                } else {
                    applyProfileJob = serviceScope.launch {
                        applyActiveProfileLive(expectedStartId = startId)
                    }
                }
            }
            else -> {
                val tokens = fsm.onStartRequested(startId)
                promoteToForeground(getString(R.string.vpn_notif_starting))
                var transitionedToStarting = false
                updateState { cur ->
                    if (cur.state != VpnState.CONNECTED) {
                        transitionedToStarting = true
                        cur.copy(state = VpnState.STARTING, error = null, startedAtElapsedMs = null)
                    } else {
                        cur
                    }
                }
                if (transitionedToStarting) {
                    PrismeTileService.requestSync(applicationContext)
                }
                stopJob?.cancel()
                stopJob = null
                startJob?.cancel()
                val interruptedLiveApply = applyProfileJob?.isActive == true
                applyProfileJob?.cancel()
                applyProfileJob = null
                startJob = serviceScope.launch {
                    startTunnelInternal(
                        forceRestart = false,
                        tokens = tokens,
                        interruptedLiveApply = interruptedLiveApply,
                    )
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onRevoke() {
        Log.i(TAG, "VPN permission revoked by system")
        val tokens = fsm.onRevoked()
        // Immediately leave CONNECTED so a rapid subsequent ACTION_START never assumes the
        // system-revoked TUN descriptor is still alive.
        updateState { cur ->
            if (cur.state == VpnState.CONNECTED || cur.state == VpnState.STARTING) {
                cur.copy(state = VpnState.STOPPING, startedAtElapsedMs = null)
            } else {
                cur
            }
        }
        PrismeTileService.requestSync(applicationContext)
        // Cancel any in-flight startup or live profile apply immediately so teardown does not wait.
        startJob?.cancel()
        startJob = null
        applyProfileJob?.cancel()
        applyProfileJob = null
        stopJob?.cancel()
        // Do NOT call super.onRevoke(): it calls stopSelf() immediately before
        // stopTunnelInternal() completes tun.stop and clears the JNI platform host.
        stopJob = serviceScope.launch {
            stopTunnelInternal(errorMessage = null, tokens = tokens)
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (shouldTrimUidPackageCache(level)) {
            uidPackageCache.evictAll()
        }
    }

    override fun onLowMemory() {
        super.onLowMemory()
        uidPackageCache.evictAll()
    }

    override fun onDestroy() {
        fsm.onDestroyed()
        uidPackageCache.evictAll()
        startJob?.cancel()
        startJob = null
        stopJob?.cancel()
        stopJob = null
        applyProfileJob?.cancel()
        applyProfileJob = null
        ConcordCore.removeControlSessionResetListener(controlResetListener)
        if (activeInstance === this) {
            activeInstance = null
        }
        if (screenReceiverRegistered) {
            screenReceiverRegistered = false
            runCatching { unregisterReceiver(screenStateReceiver) }
        }
        serviceScope.cancel()
        runBlocking(Dispatchers.IO) {
            withTimeoutOrNull(1_000L) {
                stopSpeedWatcher(resetNotification = false)
            }
        }
        unregisterUnderlyingNetworkCallback()
        val state = _stateFlow.value.state
        if (platformHostRegistered || state != VpnState.OFF) {
            runBlocking(Dispatchers.IO) {
                withTimeoutOrNull(1_500L) {
                    runCatchingNonCancellation { ConcordCore.tunStop() }
                }
            }
            VpnIpcServer.resetAutoProvisionedPort()
            clearPlatformHostSafe()
            updateState { cur ->
                if (cur.state != VpnState.ERROR) {
                    cur.copy(
                        state = VpnState.OFF,
                        startedAtElapsedMs = null,
                    )
                } else {
                    cur
                }
            }
            PrismeTileService.requestSync(applicationContext)
        }
        super.onDestroy()
    }

    internal fun requestTileSyncAsync() {
        if (fsm.isDestroyed()) return
        serviceScope.launch {
            PrismeTileService.requestSync(applicationContext)
        }
    }

    private suspend fun startTunnelInternal(
        forceRestart: Boolean,
        tokens: StartTokens,
        interruptedLiveApply: Boolean = false,
    ) {
        lifecycleMutex.withLock {
            if (!fsm.canProceedWithStart(tokens)) {
                return
            }
            val app = applicationContext as PrismeApp
            val profileStore = app.profileStore
            val activePair = profileStore.getActiveProfile()
            val current = _stateFlow.value
            if (shouldReuseConnectedTunnel(
                    currentState = current.state,
                    forceRestart = forceRestart,
                    runningProfileId = current.activeProfileId,
                    desiredProfileId = activePair?.first?.id,
                    interruptedLiveApply = interruptedLiveApply,
                )
            ) {
                val label = staticConnectedText(current.activeProfileName)
                promoteToForeground(label)
                return
            }

            if (forceRestart || current.state == VpnState.CONNECTED || platformHostRegistered) {
                stopSpeedWatcher(resetNotification = false)
                unregisterUnderlyingNetworkCallback()
                try {
                    runCatchingNonCancellation { ConcordCore.tunStop() }
                } finally {
                    VpnIpcServer.resetAutoProvisionedPort()
                    clearPlatformHostSafe()
                }
            }

            updateState { cur ->
                cur.copy(
                    state = VpnState.STARTING,
                    error = null,
                    activeProfileId = activePair?.first?.id,
                    activeProfileName = activePair?.first?.name,
                    startedAtElapsedMs = null,
                )
            }
            PrismeTileService.requestSync(applicationContext)

            try {
                if (activePair == null) {
                    throw IllegalStateException("No active profile selected. Import a YAML profile first.")
                }
                val (profileMeta, profileFile) = activePair

                val initResult = ConcordCore.ensureInitialized(applicationContext)
                if (initResult.isFailure) {
                    throw initResult.exceptionOrNull()
                        ?: IllegalStateException("Concord core failed to initialize")
                }

                // Sync activeTunDnsIp before seeding DNS / registering NetworkCallback so custom
                // tunDns values are excluded from initial system DNS updates immediately.
                activeTunDnsIp = app.vpnSettingsStore.getSettings().tunDns

                // Register underlying non-VPN NetworkCallback and seed system DNS BEFORE
                // config.apply so any rule-provider or fallback downloads can resolve hostnames.
                seedInitialSystemDns()
                registerUnderlyingNetworkCallback()

                // Extract bundled GeoIP/GeoSite/ASN assets offline (< 200 ms), falling back to
                // parallel on-demand mirrors only when an asset was not bundled into the APK.
                currentCoroutineContext().ensureActive()
                GeoDbSeeder.ensureGeoDatabasesForProfile(applicationContext, profileFile)

                // Read settings, bypass packages, and Tailscale auth key atomically inside
                // ConcordCore.configMutex right before config apply & Builder creation so
                // concurrent edits during STARTING can never invert per-app routing or drift.
                currentCoroutineContext().ensureActive()
                val (settings, bypassPackages, currentMode) = ConcordCore.configMutex.withLock {
                    currentCoroutineContext().ensureActive()
                    if (!fsm.canProceedWithStart(tokens)) {
                        throw CancellationException("VPN start superseded before config apply")
                    }
                    val latestSettings = app.vpnSettingsStore.getSettings()
                    val latestBypass = profileStore.getBypassPackages()
                    val latestTsKey = app.vpnSettingsStore.readTailscaleAuthKey()
                    activeTunDnsIp = latestSettings.tunDns

                    ConcordCore.applyProfileForSettingsLocked(
                        profilePath = profileFile.absolutePath,
                        settings = latestSettings,
                        tailscaleAuthKey = latestTsKey,
                    )
                    VpnIpcServer.resetAutoProvisionedPort()

                    // Apply persisted core preferences (log level, ipv6, unifiedDelay, etc.) on top.
                    runCatchingNonCancellation { ConcordCore.patchConfigLocked(latestSettings.toCorePatchJson()) }
                        .onFailure { Log.w(TAG, "Post-apply settings config.patch warning: ${it.message}") }

                    val resolvedMode = runCatchingNonCancellation {
                        ConcordCore.generalConfig().optNullableString("mode") ?: "rule"
                    }.getOrDefault("rule")

                    Triple(latestSettings, latestBypass, resolvedMode)
                }

                currentCoroutineContext().ensureActive()
                if (!fsm.canProceedWithStart(tokens)) {
                    throw CancellationException("VPN start superseded before TUN setup")
                }
                val hostCallback = createPlatformHostCallback()
                val setHostRc = ConcordNative.nativeSetPlatformHost(hostCallback)
                if (setHostRc != 0) {
                    throw IllegalStateException("concord_set_platform_host failed (rc=$setHostRc)")
                }
                platformHostRegistered = true

                val builder = Builder()
                    .setSession(getString(R.string.app_name))
                    .setMtu(settings.mtu)
                    .addAddress(TUN_ADDRESS_IP, TUN_ADDRESS_PREFIX)
                    .addDnsServer(settings.tunDns)

                configureRoutes(builder, settings)

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    builder.setMetered(false)
                }

                configurePerAppRouting(builder, settings.bypassMode, bypassPackages)

                currentCoroutineContext().ensureActive()
                if (!fsm.canProceedWithStart(tokens)) {
                    throw CancellationException("VPN start superseded before establish")
                }
                val pfd = builder.establish()
                    ?: throw IllegalStateException("VPN permission denied or system refused tunnel establishment")

                if (!fsm.canProceedWithStart(tokens) || !currentCoroutineContext().isActive) {
                    runCatching { pfd.close() }
                    throw CancellationException("VPN start cancelled after establish")
                }

                // Single-ownership handoff: detachFd transfers the raw OS descriptor out of
                // ParcelFileDescriptor. Never call pfd.close() or close(rawFd) after this point.
                val rawFd = pfd.detachFd()

                val handle = ConcordNative.nativeAdoptFd(rawFd)
                if (handle == 0L) {
                    // Even on handle == 0, Rust wrapped rawFd in OwnedFd and closed it.
                    throw IllegalStateException("concord_adopt_fd failed (core not running)")
                }

                val tunAddresses = if (settings.ipv6) {
                    listOf("$TUN_ADDRESS_IP/$TUN_ADDRESS_PREFIX", "$TUN_IPV6_ADDRESS/$TUN_IPV6_PREFIX")
                } else {
                    listOf("$TUN_ADDRESS_IP/$TUN_ADDRESS_PREFIX")
                }

                currentCoroutineContext().ensureActive()
                ConcordCore.tunStart(
                    handle = handle,
                    mtu = settings.mtu,
                    addresses = tunAddresses,
                    dns = listOf(settings.tunDns),
                )

                if (!fsm.canProceedWithStart(tokens)) {
                    throw CancellationException("VPN start superseded right after tun.start")
                }

                // Serialize the final CONNECTED state transition and promoteToForeground on Main
                // with onStartCommand / onRevoke / onDestroy so a stopped or destroyed Service can
                // never stick in CONNECTED or invoke startForeground after teardown.
                withContext(Dispatchers.Main.immediate) {
                    if (!fsm.canProceedWithStart(tokens)) {
                        throw CancellationException("VPN start superseded before CONNECTED transition")
                    }
                    updateState {
                        VpnSnapshot(
                            state = VpnState.CONNECTED,
                            error = null,
                            activeProfileId = profileMeta.id,
                            activeProfileName = profileMeta.name,
                            mode = currentMode,
                            startedAtElapsedMs = SystemClock.elapsedRealtime(),
                        )
                    }
                    promoteToForeground(staticConnectedText(profileMeta.name))
                }
                reconcileSpeedWatcher()
                PrismeTileService.requestSync(applicationContext)
            } catch (e: CancellationException) {
                Log.i(TAG, "Concord VPN tunnel startup cancelled")
                withContext(NonCancellable) {
                    stopSpeedWatcher(resetNotification = false)
                    unregisterUnderlyingNetworkCallback()
                    try {
                        runCatchingNonCancellation { ConcordCore.tunStop() }
                    } finally {
                        VpnIpcServer.resetAutoProvisionedPort()
                        clearPlatformHostSafe()
                    }
                }
                throw e
            } catch (t: Throwable) {
                Log.e(TAG, "Failed to start Concord VPN tunnel", t)
                withContext(NonCancellable) {
                    stopSpeedWatcher(resetNotification = false)
                    unregisterUnderlyingNetworkCallback()
                    try {
                        runCatchingNonCancellation { ConcordCore.tunStop() }
                    } finally {
                        VpnIpcServer.resetAutoProvisionedPort()
                        clearPlatformHostSafe()
                    }
                }
                val errorMessage = t.message ?: "VPN start failed"
                if (stopServiceOnStartError(tokens, errorMessage)) {
                    PrismeTileService.requestSync(applicationContext)
                }
            }
        }
    }

    private fun configureRoutes(builder: Builder, settings: VpnSettings) {
        if (!settings.bypassLan) {
            builder.addRoute("0.0.0.0", 0)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            builder.addRoute("0.0.0.0", 0)
            for ((cidrIp, prefixLen) in lanExcludeCidrsV4(settings.tailscaleEnabled)) {
                runCatching {
                    builder.excludeRoute(IpPrefix(InetAddress.getByName(cidrIp), prefixLen))
                }.onFailure {
                    Log.w(TAG, "excludeRoute($cidrIp/$prefixLen) skipped: ${it.message}")
                }
            }
            // Ensure configured TUN DNS is always routed into TUN even if customized.
            runCatching { builder.addRoute(settings.tunDns, 32) }
        } else {
            // API 26-32 fallback: mathematically exact IPv4 complement routes excluding LAN/private
            // blocks while keeping 172.19.0.0/16 (TUN/DNS), 198.18.0.0/15 (Fake-IP), and (when
            // Tailscale is enabled) 100.64.0.0/10 inside VPN.
            for ((cidrIp, prefixLen) in lanComplementRoutesV4(settings.tailscaleEnabled)) {
                builder.addRoute(cidrIp, prefixLen)
            }
            runCatching { builder.addRoute(settings.tunDns, 32) }
        }

        if (settings.ipv6) {
            builder.addAddress(TUN_IPV6_ADDRESS, TUN_IPV6_PREFIX)
            if (!settings.bypassLan) {
                builder.addRoute("::", 0)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                builder.addRoute("::", 0)
                for ((cidrIp, prefixLen) in lanExcludeCidrsV6(settings.tailscaleEnabled)) {
                    runCatching {
                        builder.excludeRoute(IpPrefix(InetAddress.getByName(cidrIp), prefixLen))
                    }.onFailure {
                        Log.w(TAG, "excludeRoute($cidrIp/$prefixLen) skipped: ${it.message}")
                    }
                }
            } else {
                // API 26-32 fallback: mathematically exact IPv6 complement routes excluding LAN ULA,
                // link-local, and multicast while keeping Mihomo/Concord Fake-IP (fc00::/18,
                // fdfe:dcba:9876::/64) and (when Tailscale is enabled) fd7a:115c:a1e0::/48 in TUN.
                for ((cidrIp, prefixLen) in lanComplementRoutesV6(settings.tailscaleEnabled)) {
                    runCatching {
                        builder.addRoute(cidrIp, prefixLen)
                    }.onFailure {
                        Log.w(TAG, "addRoute($cidrIp/$prefixLen) skipped: ${it.message}")
                    }
                }
            }
        }
    }

    /**
     * Applies per-app VPN routing with strict mutual exclusion between `addAllowedApplication`
     * (`whitelist`) and `addDisallowedApplication` (`blacklist`) to avoid Android framework
     * `UnsupportedOperationException` and self-routing loops.
     */
    private fun configurePerAppRouting(
        builder: Builder,
        bypassMode: String,
        configuredPackages: List<String>,
    ) {
        val sanitized = configuredPackages.filter { it.isNotEmpty() && it != packageName }
        if (bypassMode == "whitelist") {
            var addedCount = 0
            for (pkg in sanitized) {
                runCatching {
                    builder.addAllowedApplication(pkg)
                    addedCount++
                }.onFailure {
                    Log.w(TAG, "Skip whitelist package $pkg: ${it.message}")
                }
            }
            // If whitelist is empty (or none installed), fall back to self-exclusion only
            // so we never leave the VPN unrestricted with self included.
            if (addedCount == 0) {
                Log.w(TAG, "Whitelist has 0 valid apps; falling back to self-exclusion guard")
                runCatching { builder.addDisallowedApplication(packageName) }
            }
            return
        }

        // Default blacklist mode: always exclude ourselves plus user-selected bypassed apps.
        runCatching { builder.addDisallowedApplication(packageName) }
            .onFailure { Log.w(TAG, "Self-exclusion failed: ${it.message}") }
        for (pkg in sanitized) {
            runCatching { builder.addDisallowedApplication(pkg) }
                .onFailure { Log.w(TAG, "Skip bypass package $pkg: ${it.message}") }
        }
    }

    private suspend fun applyActiveProfileLive(expectedStartId: Int) {
        lifecycleMutex.withLock {
            if (!fsm.canProceedWithApplyProfile() || _stateFlow.value.state != VpnState.CONNECTED) {
                stopServiceIfIdle(expectedStartId = expectedStartId, expectedOpSeq = null)
                return
            }
            val app = applicationContext as PrismeApp
            val activePair = app.profileStore.getActiveProfile() ?: return
            val (meta, file) = activePair
            try {
                currentCoroutineContext().ensureActive()
                GeoDbSeeder.ensureGeoDatabasesForProfile(
                    context = applicationContext,
                    profileFile = file,
                    failClosedWhenProxyUnavailable = true,
                    proxyResolver = {
                        VpnIpcServer.resolveActiveLocalProxyEndpoint(app.vpnSettingsStore.getSettings())
                    },
                )
                currentCoroutineContext().ensureActive()
                val mode = ConcordCore.configMutex.withLock {
                    currentCoroutineContext().ensureActive()
                    if (!fsm.canProceedWithApplyProfile() || _stateFlow.value.state != VpnState.CONNECTED) {
                        throw CancellationException("Live profile apply superseded")
                    }
                    val settings = app.vpnSettingsStore.getSettings()
                    val tailscaleAuthKey = app.vpnSettingsStore.readTailscaleAuthKey()
                    ConcordCore.applyProfileForSettingsLocked(
                        profilePath = file.absolutePath,
                        settings = settings,
                        tailscaleAuthKey = tailscaleAuthKey,
                    )
                    VpnIpcServer.resetAutoProvisionedPort()
                    runCatchingNonCancellation { ConcordCore.patchConfigLocked(settings.toCorePatchJson()) }
                    runCatchingNonCancellation {
                        ConcordCore.generalConfig().optNullableString("mode") ?: _stateFlow.value.mode
                    }.getOrDefault(_stateFlow.value.mode)
                }
                val applied = withContext(Dispatchers.Main.immediate) {
                    if (!fsm.canProceedWithApplyProfile() || _stateFlow.value.state != VpnState.CONNECTED) {
                        return@withContext false
                    }
                    updateState { cur ->
                        cur.copy(
                            activeProfileId = meta.id,
                            activeProfileName = meta.name,
                            mode = mode,
                            error = null,
                        )
                    }
                    if (activeTrafficStream == null) {
                        promoteToForeground(staticConnectedText(meta.name))
                    }
                    true
                }
                if (applied) {
                    PrismeTileService.requestSync(applicationContext)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                Log.e(TAG, "Live config.apply failed", t)
                if (fsm.canProceedWithApplyProfile()) {
                    updateState { cur ->
                        cur.copy(
                            error = t.message ?: "Failed to apply active profile",
                        )
                    }
                    PrismeTileService.requestSync(applicationContext)
                }
            }
        }
    }

    private suspend fun stopTunnelInternal(errorMessage: String?, tokens: StopTokens) {
        lifecycleMutex.withLock {
            if (!fsm.canProceedWithStop(tokens)) {
                return
            }
            val prev = _stateFlow.value
            if (prev.state == VpnState.OFF && !platformHostRegistered) {
                stopServiceIfIdle(expectedStartId = tokens.startId, expectedOpSeq = tokens.opSeq)
                return
            }

            updateState { cur -> cur.copy(state = VpnState.STOPPING, startedAtElapsedMs = null) }
            PrismeTileService.requestSync(applicationContext)

            withContext(NonCancellable) {
                stopSpeedWatcher(resetNotification = false)
                unregisterUnderlyingNetworkCallback()
                try {
                    runCatchingNonCancellation { ConcordCore.tunStop() }
                        .onFailure { Log.w(TAG, "tun.stop returned error during shutdown: ${it.message}") }
                } finally {
                    VpnIpcServer.resetAutoProvisionedPort()
                    clearPlatformHostSafe()
                }
            }

            if (!fsm.canFinalizeStop(tokens)) {
                // A newer START/RESTART superseded this teardown while tun.stop was running.
                return
            }

            val app = applicationContext as PrismeApp
            if (ConcordCore.isReady && app.profileStore.getActiveProfile() == null) {
                runCatchingNonCancellation {
                    ConcordCore.configMutex.withLock {
                        if (ConcordCore.isReady && app.profileStore.getActiveProfile() == null) {
                            ConcordCore.applyEmptyFallbackLocked("No active profile")
                            VpnIpcServer.resetAutoProvisionedPort()
                        }
                    }
                }.onFailure {
                    Log.w(TAG, "Failed to clear core profile on zero-profile stop: ${it.message}")
                }
            }

            if (!fsm.canFinalizeStop(tokens)) {
                return
            }

            val activeAfterStop = app.profileStore.getActiveProfile()?.first
            updateState { cur ->
                cur.copy(
                    state = if (errorMessage != null) VpnState.ERROR else VpnState.OFF,
                    error = errorMessage,
                    activeProfileId = activeAfterStop?.id,
                    activeProfileName = activeAfterStop?.name,
                    startedAtElapsedMs = null,
                )
            }
            PrismeTileService.requestSync(applicationContext)
            VpnIpcServer.onVpnStopped(
                app = app,
                prevState = prev.state,
                prevActiveProfileId = prev.activeProfileId,
                currentActiveProfileId = activeAfterStop?.id,
            )
            stopServiceIfIdle(expectedStartId = tokens.startId, expectedOpSeq = tokens.opSeq)
        }
    }

    /**
     * Serializes the final FGS removal and `stopSelf` on the main thread with `onStartCommand`
     * so a late IO teardown can never strip foreground status from a newer `ACTION_START`/`RESTART`.
     */
    private suspend fun stopServiceIfIdle(expectedStartId: Int, expectedOpSeq: Long?) {
        withContext(Dispatchers.Main.immediate) {
            val stopId = fsm.resolveStopSelfIdIfIdle(
                expectedStartId = expectedStartId,
                expectedOpSeq = expectedOpSeq,
            ) ?: return@withContext
            stopForegroundCompat()
            if (stopId >= 0) {
                stopSelf(stopId)
            } else {
                stopSelf()
            }
        }
    }

    private suspend fun stopServiceOnStartError(tokens: StartTokens, errorMessage: String): Boolean {
        return withContext(Dispatchers.Main.immediate) {
            val stopId = fsm.consumeStartErrorAndResolveStopSelfId(tokens) ?: return@withContext false
            updateState { cur ->
                cur.copy(
                    state = VpnState.ERROR,
                    error = errorMessage,
                    startedAtElapsedMs = null,
                )
            }
            applyProfileJob?.cancel()
            applyProfileJob = null
            stopForegroundCompat()
            if (stopId >= 0) {
                stopSelf(stopId)
            } else {
                stopSelf()
            }
            true
        }
    }

    private fun clearPlatformHostSafe() {
        if (platformHostRegistered) {
            runCatching { ConcordNative.nativeSetPlatformHost(null) }
                .onFailure { Log.w(TAG, "Clearing platform host failed: ${it.message}") }
            platformHostRegistered = false
        }
    }

    private fun createPlatformHostCallback(): ConcordNative.PlatformHostCallback {
        return object : ConcordNative.PlatformHostCallback {
            override fun protect(fd: Int): Boolean {
                return try {
                    this@PrismeVpnService.protect(fd)
                } catch (t: Throwable) {
                    Log.w(TAG, "protect($fd) failed: ${t.message}")
                    false
                }
            }

            override fun resolveUid(protocol: Int, source: String, target: String): Int {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    return -1
                }
                return try {
                    val src = parseSocketAddressQ(source) ?: return -1
                    val dst = parseSocketAddressQ(target) ?: return -1
                    connectivityManager.getConnectionOwnerUid(protocol, src, dst)
                } catch (_: SecurityException) {
                    -1
                } catch (_: IllegalArgumentException) {
                    -1
                } catch (_: Throwable) {
                    -1
                }
            }

            override fun resolvePackage(uid: Int): ByteArray? {
                if (uid < 0) return null
                uidPackageCache.get(uid)?.let { cached ->
                    return cached.toByteArray(Charsets.UTF_8)
                }
                val resolved = try {
                    val primary = packageManager.getPackagesForUid(uid)
                        ?.firstOrNull { it.isNotEmpty() }
                    primary ?: packageManager.getNameForUid(uid)
                        ?.substringBefore(':')
                        ?.takeIf { it.isNotEmpty() }
                } catch (_: Throwable) {
                    null
                }
                if (resolved.isNullOrEmpty()) {
                    return null
                }
                uidPackageCache.put(uid, resolved)
                return resolved.toByteArray(Charsets.UTF_8)
            }
        }
    }

    private fun parseSocketAddressQ(hostPort: String): InetSocketAddress? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val host: String
        val portStr: String
        if (hostPort.startsWith("[")) {
            val closeIdx = hostPort.indexOf("]:")
            if (closeIdx <= 1) return null
            host = hostPort.substring(1, closeIdx)
            portStr = hostPort.substring(closeIdx + 2)
        } else {
            val colonIdx = hostPort.lastIndexOf(':')
            if (colonIdx <= 0) return null
            host = hostPort.substring(0, colonIdx)
            portStr = hostPort.substring(colonIdx + 1)
        }
        val port = portStr.toIntOrNull() ?: return null
        if (port !in 0..65535) return null
        val addr = try {
            InetAddresses.parseNumericAddress(host)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return InetSocketAddress(addr, port)
    }

    private fun registerUnderlyingNetworkCallback() {
        unregisterUnderlyingNetworkCallback()
        synchronized(networkLock) {
            trackedNetworks.clear()
            activePrimaryNetwork = null
            lastDnsSignature = null
            hadOfflineGap = false
            pendingNetworkUpdate = false
            pendingNetworkDns = null
            pendingNetworkInterfaceChanged = false
        }

        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val caps = runCatching { connectivityManager.getNetworkCapabilities(network) }.getOrNull()
                val props = runCatching { connectivityManager.getLinkProperties(network) }.getOrNull()
                reconcileUnderlyingNetworks {
                    val existing = trackedNetworks[network]
                    trackedNetworks[network] = TrackedNetwork(
                        capabilities = caps ?: existing?.capabilities,
                        linkProperties = props ?: existing?.linkProperties,
                    )
                }
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                reconcileUnderlyingNetworks {
                    val existing = trackedNetworks[network]
                    trackedNetworks[network] = TrackedNetwork(
                        capabilities = networkCapabilities,
                        linkProperties = existing?.linkProperties
                            ?: runCatching { connectivityManager.getLinkProperties(network) }.getOrNull(),
                    )
                }
            }

            override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
                reconcileUnderlyingNetworks {
                    val existing = trackedNetworks[network]
                    trackedNetworks[network] = TrackedNetwork(
                        capabilities = existing?.capabilities
                            ?: runCatching { connectivityManager.getNetworkCapabilities(network) }.getOrNull(),
                        linkProperties = linkProperties,
                    )
                }
            }

            override fun onLost(network: Network) {
                reconcileUnderlyingNetworks {
                    trackedNetworks.remove(network)
                }
            }
        }

        try {
            connectivityManager.registerNetworkCallback(request, callback)
            networkCallback = callback
        } catch (t: Throwable) {
            Log.w(TAG, "Failed to register underlying NetworkCallback: ${t.message}")
        }
    }

    private fun unregisterUnderlyingNetworkCallback() {
        val cb = networkCallback
        networkCallback = null
        if (cb != null) {
            runCatching { connectivityManager.unregisterNetworkCallback(cb) }
        }
        val jobToCancel: Job?
        synchronized(networkLock) {
            trackedNetworks.clear()
            activePrimaryNetwork = null
            lastDnsSignature = null
            hadOfflineGap = false
            pendingNetworkUpdate = false
            pendingNetworkDns = null
            pendingNetworkInterfaceChanged = false
            jobToCancel = networkUpdateJob
            networkUpdateJob = null
        }
        jobToCancel?.cancel()
    }

    private fun reconcileUnderlyingNetworks(mutate: () -> Unit) {
        var startDrain = false

        synchronized(networkLock) {
            mutate()
            val selected = selectPrimaryNetworkLocked()
            if (selected == null) {
                if (activePrimaryNetwork != null) {
                    activePrimaryNetwork = null
                    lastDnsSignature = null
                    hadOfflineGap = true
                    pendingNetworkDns = null
                    pendingNetworkInterfaceChanged = true
                    pendingNetworkUpdate = true
                }
            } else {
                val (network, info) = selected
                val changed = hadOfflineGap || (activePrimaryNetwork != null && activePrimaryNetwork != network)
                activePrimaryNetwork = network
                hadOfflineGap = false
                val dnsList = formatSystemDnsSocketAddresses(info.linkProperties)
                val sig = dnsList?.joinToString(",")
                if (changed || sig != lastDnsSignature) {
                    lastDnsSignature = sig
                    pendingNetworkDns = dnsList
                    pendingNetworkInterfaceChanged = pendingNetworkInterfaceChanged || changed
                    pendingNetworkUpdate = true
                }
            }
            if (pendingNetworkUpdate && (networkUpdateJob == null || networkUpdateJob?.isActive != true)) {
                startDrain = true
                networkUpdateJob = serviceScope.launch {
                    drainPendingNetworkUpdates()
                }
            }
        }
        if (startDrain) {
            Log.d(TAG, "Scheduled serialized network.update drain")
        }
    }

    private suspend fun drainPendingNetworkUpdates() {
        val myJob = currentCoroutineContext()[Job]
        try {
            while (!fsm.isDestroyed() && currentCoroutineContext().isActive) {
                var nextDns: List<String>? = null
                var nextChanged = false
                var hasWork = false
                synchronized(networkLock) {
                    if (pendingNetworkUpdate) {
                        nextDns = pendingNetworkDns
                        nextChanged = pendingNetworkInterfaceChanged
                        pendingNetworkUpdate = false
                        pendingNetworkInterfaceChanged = false
                        hasWork = true
                    } else {
                        if (networkUpdateJob === myJob) {
                            networkUpdateJob = null
                        }
                    }
                }
                if (!hasWork) break
                runCatchingNonCancellation {
                    ConcordCore.networkUpdate(
                        dnsServers = nextDns,
                        interfaceChanged = nextChanged,
                    )
                }.onFailure {
                    Log.w(TAG, "network.update failed: ${it.message}")
                }
            }
        } finally {
            synchronized(networkLock) {
                if (networkUpdateJob === myJob) {
                    networkUpdateJob = null
                }
            }
        }
    }

    private fun selectPrimaryNetworkLocked(): Pair<Network, TrackedNetwork>? {
        var bestNetwork: Network? = null
        var bestInfo: TrackedNetwork? = null
        var bestScore = Int.MIN_VALUE

        for ((network, info) in trackedNetworks) {
            val caps = info.capabilities
            if (caps != null) {
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue
                if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) continue
            }
            val score = scoreNetwork(caps, isCurrentPrimary = (network == activePrimaryNetwork))
            if (score > bestScore) {
                bestScore = score
                bestNetwork = network
                bestInfo = info
            }
        }
        return if (bestNetwork != null && bestInfo != null) bestNetwork to bestInfo else null
    }

    private fun scoreNetwork(caps: NetworkCapabilities?, isCurrentPrimary: Boolean): Int {
        var score = 0
        if (caps != null) {
            if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                score += 1000
            }
            score += when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> 300
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> 200
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> 100
                else -> 50
            }
        }
        if (isCurrentPrimary) {
            score += 10
        }
        return score
    }

    private suspend fun seedInitialSystemDns() {
        val props = runCatching {
            val active = connectivityManager.activeNetwork ?: return@runCatching null
            val caps = connectivityManager.getNetworkCapabilities(active)
            if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                return@runCatching null
            }
            connectivityManager.getLinkProperties(active)
        }.getOrNull()
        val dnsList = formatSystemDnsSocketAddresses(props)
        if (!dnsList.isNullOrEmpty()) {
            runCatchingNonCancellation {
                ConcordCore.networkUpdate(dnsServers = dnsList, interfaceChanged = false)
            }.onFailure {
                Log.w(TAG, "Initial system DNS seed failed: ${it.message}")
            }
        }
    }

    /**
     * Converts Android [LinkProperties.dnsServers] to Concord `SocketAddr` strings (`ip:53` or
     * `[ipv6]:53` with `%scope` stripped), excluding our own TUN DNS and unroutable
     * link-local/loopback/unspecified addresses.
     */
    private fun formatSystemDnsSocketAddresses(linkProperties: LinkProperties?): List<String>? {
        return formatSystemDnsSocketAddresses(linkProperties?.dnsServers, activeTunDnsIp)
    }

    internal fun onSpeedSettingChanged(@Suppress("UNUSED_PARAMETER") enabled: Boolean) {
        serviceScope.launch {
            reconcileSpeedWatcher()
        }
    }

    private suspend fun reconcileSpeedWatcher() {
        speedWatchMutex.withLock {
            val snapshot = _stateFlow.value
            val app = applicationContext as PrismeApp
            val enabled = runCatching { app.vpnSettingsStore.getSettings().showNotificationSpeed }
                .getOrDefault(true)
            val isInteractive = (getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isInteractive
                ?: screenInteractive
            screenInteractive = isInteractive

            if (fsm.isDestroyed() || snapshot.state != VpnState.CONNECTED || !enabled || !isInteractive) {
                stopSpeedWatcherLocked(resetNotification = (!fsm.isDestroyed() && snapshot.state == VpnState.CONNECTED))
                return
            }

            val existing = activeTrafficStream
            if (existing != null) {
                if (existing.sessionGeneration == ConcordCore.currentControlSessionGeneration) {
                    return
                }
                stopSpeedWatcherLocked(resetNotification = false)
            }

            val expectedSubId = AtomicLong(0L)
            val listener: (JSONObject) -> Unit = { eventObj ->
                val sub = expectedSubId.get()
                if (sub != 0L) {
                    handleTrafficStreamEvent(sub, eventObj)
                }
            }
            // Pre-register listener before openStream so immediate $/event or resync frames
            // arriving right after the ACK on Concord's Tokio thread are never dropped.
            ConcordCore.addNotificationListener(listener)
            try {
                val params = JSONObject()
                    .put("intervalMs", SPEED_WATCH_INTERVAL_MS)
                    .put("onlyProxy", false)
                    .put("changesOnly", false)
                    .put("credit", 4)
                val handle = ConcordCore.openStream(
                    "traffic.watch",
                    params = params,
                    timeoutMs = 5_000L,
                    onSubReady = { subId -> expectedSubId.set(subId) },
                )
                expectedSubId.set(handle.subId)
                val stillEnabled = runCatching { app.vpnSettingsStore.getSettings().showNotificationSpeed }
                    .getOrDefault(true)
                val stillInteractive = (getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isInteractive
                    ?: screenInteractive
                screenInteractive = stillInteractive
                if (fsm.isDestroyed() ||
                    !currentCoroutineContext().isActive ||
                    _stateFlow.value.state != VpnState.CONNECTED ||
                    !stillEnabled ||
                    !stillInteractive
                ) {
                    ConcordCore.removeNotificationListener(listener)
                    ConcordCore.cancelStream(handle.requestId)
                    return
                }
                activeTrafficStream = handle
                trafficStreamListener = listener
                lastSpeedNotifAtMs = 0L
                lastSpeedNotifSignature = null

                // Immediately show initial snapshot in notification.
                renderSpeedNotificationLocked(handle.snapshot, force = true)
            } catch (e: CancellationException) {
                ConcordCore.removeNotificationListener(listener)
                throw e
            } catch (t: Throwable) {
                ConcordCore.removeNotificationListener(listener)
                Log.w(TAG, "Unable to start notification traffic.watch: ${t.message}")
            }
        }
    }

    private suspend fun stopSpeedWatcher(resetNotification: Boolean) {
        speedWatchMutex.withLock {
            stopSpeedWatcherLocked(resetNotification)
        }
    }

    private fun stopSpeedWatcherLocked(resetNotification: Boolean) {
        trafficStreamListener?.let {
            ConcordCore.removeNotificationListener(it)
            trafficStreamListener = null
        }
        activeTrafficStream?.let { handle ->
            ConcordCore.cancelStream(handle.requestId)
            activeTrafficStream = null
        }
        lastSpeedNotifAtMs = 0L
        lastSpeedNotifSignature = null

        if (resetNotification && !fsm.isDestroyed() && _stateFlow.value.state == VpnState.CONNECTED) {
            val profileName = _stateFlow.value.activeProfileName
            val notif = buildNotification(
                title = getString(R.string.app_name),
                statusText = staticConnectedText(profileName),
            )
            runCatching { notificationManager.notify(NOTIFICATION_ID, notif) }
        }
    }

    private fun handleTrafficStreamEvent(expectedSubId: Long, eventObj: JSONObject) {
        if (eventObj.optNullableString("method") != "$/event") return
        val params = eventObj.optJSONObject("params") ?: return
        if (params.optLong("sub", -1L) != expectedSubId) return

        if (params.optBoolean("resync", false)) {
            serviceScope.launch {
                stopSpeedWatcher(resetNotification = false)
                reconcileSpeedWatcher()
            }
            return
        }

        // Refill 1 credit per consumed batch so Concord never stalls at credit 0.
        ConcordCore.sendStreamCredit(expectedSubId, 1)

        if (fsm.isDestroyed() || !screenInteractive || _stateFlow.value.state != VpnState.CONNECTED) {
            return
        }

        val dataArr = params.optJSONArray("data") ?: return
        if (dataArr.length() == 0) return
        val latest = dataArr.optJSONObject(dataArr.length() - 1) ?: return
        // Offload NotificationManager Binder IPC from Concord's Tokio callback thread and serialize
        // under speedWatchMutex so disconnect/stopForeground can never race with a late notification.
        serviceScope.launch {
            speedWatchMutex.withLock {
                if (fsm.isDestroyed() || !screenInteractive || _stateFlow.value.state != VpnState.CONNECTED) {
                    return@withLock
                }
                if (activeTrafficStream?.subId != expectedSubId) {
                    return@withLock
                }
                renderSpeedNotificationLocked(latest, force = false)
            }
        }
    }

    private fun renderSpeedNotificationLocked(sample: JSONObject, force: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (!force && now - lastSpeedNotifAtMs < SPEED_NOTIF_THROTTLE_MS) {
            return
        }
        val up = sample.optLong("up", 0L).coerceAtLeast(0L)
        val down = sample.optLong("down", 0L).coerceAtLeast(0L)
        val totalUp = sample.optLong("totalUp", 0L).coerceAtLeast(0L)
        val totalDown = sample.optLong("totalDown", 0L).coerceAtLeast(0L)

        val title = "↓ ${formatRate(down)}   ↑ ${formatRate(up)}"
        val profile = _stateFlow.value.activeProfileName ?: getString(R.string.app_name)
        val body = "$profile · ↓ ${formatBytes(totalDown)}  ↑ ${formatBytes(totalUp)}"
        val sig = "$title|$body"
        if (!force && sig == lastSpeedNotifSignature) {
            return
        }
        lastSpeedNotifAtMs = now
        lastSpeedNotifSignature = sig

        val notif = buildNotification(title = title, statusText = body)
        runCatching { notificationManager.notify(NOTIFICATION_ID, notif) }
    }

    private fun staticConnectedText(profileName: String?): String {
        val base = getString(R.string.vpn_notif_connected)
        return if (!profileName.isNullOrBlank()) "$base · $profileName" else base
    }

    private fun ensureNotificationChannel() {
        val channel = NotificationChannel(
            NOTIFICATION_CHANNEL_ID,
            getString(R.string.vpn_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.vpn_channel_description)
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        notificationManager.createNotificationChannel(channel)
    }

    private fun buildNotification(
        statusText: String,
        title: String = getString(R.string.app_name),
    ): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopIntent = Intent(this, PrismeVpnService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_vpn_notification)
            .setContentTitle(title)
            .setContentText(statusText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setContentIntent(openPending)
            .addAction(0, getString(R.string.vpn_action_disconnect), stopPending)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    private fun promoteToForeground(statusText: String) {
        val notification = buildNotification(statusText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun stopForegroundCompat() {
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
    }

    companion object {
        private const val TAG = "PrismeVpnService"
        private const val NOTIFICATION_CHANNEL_ID = "prisme_concord_vpn"
        private const val NOTIFICATION_ID = 1001

        private const val TUN_ADDRESS_IP = "172.19.0.1"
        private const val TUN_ADDRESS_PREFIX = 30
        private const val DEFAULT_TUN_DNS_IP = "172.19.0.2"
        private const val TUN_IPV6_ADDRESS = "fdfe:dcba:9876::1"
        private const val TUN_IPV6_PREFIX = 126
        private const val SPEED_WATCH_INTERVAL_MS = 2_000
        private const val SPEED_NOTIF_THROTTLE_MS = 1_500L
        internal const val UID_PACKAGE_CACHE_MAX_ENTRIES = 256

        internal fun createUidPackageCache(
            maxEntries: Int = UID_PACKAGE_CACHE_MAX_ENTRIES,
        ): LruCache<Int, String> = LruCache(maxEntries)

        @Suppress("DEPRECATION")
        internal fun shouldTrimUidPackageCache(level: Int): Boolean {
            return level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE
        }

        @Volatile
        private var activeInstance: PrismeVpnService? = null

        internal fun notifySpeedSettingChanged(enabled: Boolean) {
            activeInstance?.onSpeedSettingChanged(enabled)
        }

        private fun formatBytes(bytes: Long): String {
            return when {
                bytes >= 1_073_741_824L -> String.format(Locale.US, "%.2f GB", bytes / 1_073_741_824.0)
                bytes >= 1_048_576L -> String.format(Locale.US, "%.1f MB", bytes / 1_048_576.0)
                bytes >= 1_024L -> String.format(Locale.US, "%.0f KB", bytes / 1_024.0)
                else -> "$bytes B"
            }
        }

        private fun formatRate(bytesPerSec: Long): String = "${formatBytes(bytesPerSec)}/s"

        const val ACTION_BIND_IPC = "dev.prisme.concord.action.BIND_VPN_IPC"
        const val ACTION_START = "dev.prisme.concord.action.START_VPN"
        const val ACTION_STOP = "dev.prisme.concord.action.STOP_VPN"
        const val ACTION_RESTART = "dev.prisme.concord.action.RESTART_VPN"
        const val ACTION_APPLY_ACTIVE_PROFILE = "dev.prisme.concord.action.APPLY_ACTIVE_PROFILE"

        private const val TAILSCALE_IPV4_CIDR_IP = "100.64.0.0"
        private const val TAILSCALE_IPV4_PREFIX = 10
        private const val TAILSCALE_IPV6_CIDR_IP = "fd7a:115c:a1e0::"
        private const val TAILSCALE_IPV6_PREFIX = 48
        private const val FAKE_IP_V6_MIHOMO_CIDR_IP = "fc00::"
        private const val FAKE_IP_V6_MIHOMO_PREFIX = 18
        private const val TUN_AND_FAKE_IP_V6_CIDR_IP = "fdfe:dcba:9876::"
        private const val TUN_AND_FAKE_IP_V6_PREFIX = 64

        // Private/LAN IPv4 CIDRs excluded via API 33+ excludeRoute while preserving
        // 172.19.0.0/16 (TUN/DNS) and 198.18.0.0/15 (Fake-IP).
        internal val LAN_EXCLUDE_CIDRS_V4 = listOf(
            "0.0.0.0" to 8,
            "10.0.0.0" to 8,
            "100.64.0.0" to 10,
            "127.0.0.0" to 8,
            "169.254.0.0" to 16,
            "172.16.0.0" to 15,
            "172.18.0.0" to 16,
            "172.20.0.0" to 14,
            "172.24.0.0" to 13,
            "192.0.0.0" to 24,
            "192.168.0.0" to 16,
            "224.0.0.0" to 4,
            "240.0.0.0" to 4,
        )

        private val IPV6_BASE_LAN_CIDRS = listOf(
            "fc00::" to 7,
            "fe80::" to 10,
            "ff00::" to 8,
        )

        private val IPV6_TUN_RESERVED_BASE = listOf(
            FAKE_IP_V6_MIHOMO_CIDR_IP to FAKE_IP_V6_MIHOMO_PREFIX,
            TUN_AND_FAKE_IP_V6_CIDR_IP to TUN_AND_FAKE_IP_V6_PREFIX,
        )

        private val IPV6_TUN_RESERVED_TAILSCALE = IPV6_TUN_RESERVED_BASE + listOf(
            TAILSCALE_IPV6_CIDR_IP to TAILSCALE_IPV6_PREFIX,
        )

        private val LAN_EXCLUDE_CIDRS_V6_DEFAULT: List<Pair<String, Int>> by lazy {
            subtractIpv6Cidrs(listOf("fc00::" to 7), IPV6_TUN_RESERVED_BASE) +
                listOf("fe80::" to 10, "ff00::" to 8)
        }

        private val LAN_EXCLUDE_CIDRS_V6_TAILSCALE: List<Pair<String, Int>> by lazy {
            subtractIpv6Cidrs(listOf("fc00::" to 7), IPV6_TUN_RESERVED_TAILSCALE) +
                listOf("fe80::" to 10, "ff00::" to 8)
        }

        private val IPV6_NON_LAN_BASE_COMPLEMENT: List<Pair<String, Int>> by lazy {
            subtractIpv6Cidrs(listOf("::" to 0), IPV6_BASE_LAN_CIDRS)
        }

        private val LAN_COMPLEMENT_ROUTES_V6_DEFAULT: List<Pair<String, Int>> by lazy {
            IPV6_NON_LAN_BASE_COMPLEMENT + IPV6_TUN_RESERVED_BASE
        }

        private val LAN_COMPLEMENT_ROUTES_V6_TAILSCALE: List<Pair<String, Int>> by lazy {
            IPV6_NON_LAN_BASE_COMPLEMENT + IPV6_TUN_RESERVED_TAILSCALE
        }

        internal fun lanExcludeCidrsV4(tailscaleEnabled: Boolean): List<Pair<String, Int>> {
            if (!tailscaleEnabled) return LAN_EXCLUDE_CIDRS_V4
            return LAN_EXCLUDE_CIDRS_V4.filterNot {
                it.first == TAILSCALE_IPV4_CIDR_IP && it.second == TAILSCALE_IPV4_PREFIX
            }
        }

        internal fun lanComplementRoutesV4(tailscaleEnabled: Boolean): List<Pair<String, Int>> {
            if (!tailscaleEnabled) return LAN_BYPASS_COMPLEMENT_ROUTES_V4
            // Coalesce 100.0.0.0/10 + 100.64.0.0/10 (Tailscale) + 100.128.0.0/9 into 100.0.0.0/8.
            val result = ArrayList<Pair<String, Int>>(LAN_BYPASS_COMPLEMENT_ROUTES_V4.size - 1)
            for (entry in LAN_BYPASS_COMPLEMENT_ROUTES_V4) {
                when (entry) {
                    "100.0.0.0" to 10 -> result.add("100.0.0.0" to 8)
                    "100.128.0.0" to 9 -> continue
                    else -> result.add(entry)
                }
            }
            return result
        }

        internal fun lanExcludeCidrsV6(tailscaleEnabled: Boolean): List<Pair<String, Int>> {
            return if (tailscaleEnabled) LAN_EXCLUDE_CIDRS_V6_TAILSCALE else LAN_EXCLUDE_CIDRS_V6_DEFAULT
        }

        internal fun lanComplementRoutesV6(tailscaleEnabled: Boolean): List<Pair<String, Int>> {
            return if (tailscaleEnabled) LAN_COMPLEMENT_ROUTES_V6_TAILSCALE else LAN_COMPLEMENT_ROUTES_V6_DEFAULT
        }

        /**
         * Computes the exact disjoint CIDR set for `parents \ holes` in 128-bit IPv6 space.
         * Preserves Mihomo/Concord IPv6 Fake-IP (`fc00::/18`, `fdfe:dcba:9876::/64`) and
         * Tailscale (`fd7a:115c:a1e0::/48`) inside TUN while excluding generic ULA, link-local,
         * and multicast ranges.
         */
        internal fun subtractIpv6Cidrs(
            parents: List<Pair<String, Int>>,
            holes: List<Pair<String, Int>>,
        ): List<Pair<String, Int>> {
            var current = parents.toList()
            for ((holeIp, holePrefix) in holes) {
                require(holePrefix in 0..128)
                val (holeStart, holeEnd) = ipv6RangeBounds(holeIp, holePrefix)
                val next = ArrayList<Pair<String, Int>>(current.size + 16)
                for ((curIp, curPrefix) in current) {
                    require(curPrefix in 0..128)
                    val (curStart, curEnd) = ipv6RangeBounds(curIp, curPrefix)
                    if (holeEnd < curStart || holeStart > curEnd) {
                        next.add(curIp to curPrefix)
                    } else if (holeStart <= curStart && holeEnd >= curEnd) {
                        // Hole completely covers this CIDR; drop it.
                    } else {
                        // In aligned CIDR trees, the only remaining case is cur strictly contains hole.
                        next.addAll(subtractIpv6Cidr(curIp, curPrefix, holeIp, holePrefix))
                    }
                }
                current = next
            }
            return current
        }

        private fun ipv6RangeBounds(ip: String, prefix: Int): Pair<BigInteger, BigInteger> {
            val raw = BigInteger(1, InetAddress.getByName(ip).address)
            val hostBits = 128 - prefix
            val size = BigInteger.ONE.shiftLeft(hostBits)
            val mask = BigInteger.ONE.shiftLeft(128).subtract(BigInteger.ONE)
                .xor(size.subtract(BigInteger.ONE))
            val start = raw.and(mask)
            return start to start.add(size).subtract(BigInteger.ONE)
        }

        /**
         * Computes the exact disjoint CIDR set for `parentCidr \ holeCidr` in 128-bit IPv6 space.
         */
        internal fun subtractIpv6Cidr(
            parentIp: String,
            parentPrefix: Int,
            holeIp: String,
            holePrefix: Int,
        ): List<Pair<String, Int>> {
            require(parentPrefix in 0..128 && holePrefix in parentPrefix..128)
            val (holeStart, _) = ipv6RangeBounds(holeIp, holePrefix)
            val (parentStart, _) = ipv6RangeBounds(parentIp, parentPrefix)
            val result = ArrayList<Pair<String, Int>>(holePrefix - parentPrefix)
            var currentBase = parentStart
            for (depth in parentPrefix until holePrefix) {
                val bitIndex = 127 - depth
                val holeBitIsOne = holeStart.testBit(bitIndex)
                val siblingBase = if (holeBitIsOne) {
                    currentBase
                } else {
                    currentBase.setBit(bitIndex)
                }
                result.add(formatIpv6(siblingBase) to (depth + 1))
                currentBase = if (holeBitIsOne) {
                    currentBase.setBit(bitIndex)
                } else {
                    currentBase
                }
            }
            return result
        }

        private fun formatIpv6(value: BigInteger): String {
            val raw = value.toByteArray()
            val bytes = ByteArray(16)
            val srcStart = if (raw.size > 16) raw.size - 16 else 0
            val copyLen = raw.size - srcStart
            System.arraycopy(raw, srcStart, bytes, 16 - copyLen, copyLen)
            return InetAddress.getByAddress(bytes).hostAddress ?: "::"
        }

        // Exact complement of LAN_EXCLUDE_CIDRS_V4 for API 26-32 (keeps 172.19.0.0/16 & 198.18.0.0/15).
        internal val LAN_BYPASS_COMPLEMENT_ROUTES_V4 = listOf(
            "1.0.0.0" to 8, "2.0.0.0" to 7, "4.0.0.0" to 6, "8.0.0.0" to 7,
            "11.0.0.0" to 8, "12.0.0.0" to 6, "16.0.0.0" to 4, "32.0.0.0" to 3,
            "64.0.0.0" to 3, "96.0.0.0" to 6, "100.0.0.0" to 10, "100.128.0.0" to 9,
            "101.0.0.0" to 8, "102.0.0.0" to 7, "104.0.0.0" to 5, "112.0.0.0" to 5,
            "120.0.0.0" to 6, "124.0.0.0" to 7, "126.0.0.0" to 8, "128.0.0.0" to 3,
            "160.0.0.0" to 5, "168.0.0.0" to 8, "169.0.0.0" to 9, "169.128.0.0" to 10,
            "169.192.0.0" to 11, "169.224.0.0" to 12, "169.240.0.0" to 13, "169.248.0.0" to 14,
            "169.252.0.0" to 15, "169.255.0.0" to 16, "170.0.0.0" to 7, "172.0.0.0" to 12,
            "172.19.0.0" to 16, "172.32.0.0" to 11, "172.64.0.0" to 10, "172.128.0.0" to 9,
            "173.0.0.0" to 8, "174.0.0.0" to 7, "176.0.0.0" to 4, "192.0.1.0" to 24,
            "192.0.2.0" to 23, "192.0.4.0" to 22, "192.0.8.0" to 21, "192.0.16.0" to 20,
            "192.0.32.0" to 19, "192.0.64.0" to 18, "192.0.128.0" to 17, "192.1.0.0" to 16,
            "192.2.0.0" to 15, "192.4.0.0" to 14, "192.8.0.0" to 13, "192.16.0.0" to 12,
            "192.32.0.0" to 11, "192.64.0.0" to 10, "192.128.0.0" to 11, "192.160.0.0" to 13,
            "192.169.0.0" to 16, "192.170.0.0" to 15, "192.172.0.0" to 14, "192.176.0.0" to 12,
            "192.192.0.0" to 10, "193.0.0.0" to 8, "194.0.0.0" to 7, "196.0.0.0" to 6,
            "200.0.0.0" to 5, "208.0.0.0" to 4,
        )

        internal fun shouldReuseConnectedTunnel(
            currentState: VpnState,
            forceRestart: Boolean,
            runningProfileId: String?,
            desiredProfileId: String?,
            interruptedLiveApply: Boolean = false,
        ): Boolean {
            return currentState == VpnState.CONNECTED &&
                !forceRestart &&
                !interruptedLiveApply &&
                desiredProfileId != null &&
                runningProfileId == desiredProfileId
        }

        internal fun formatSystemDnsSocketAddresses(
            servers: List<InetAddress>?,
            selfTunDnsIp: String,
        ): List<String>? {
            if (servers == null) return null
            val out = ArrayList<String>(servers.size)
            for (addr in servers) {
                if (addr.isLinkLocalAddress || addr.isLoopbackAddress || addr.isAnyLocalAddress) continue
                val raw = addr.hostAddress ?: continue
                val clean = raw.substringBefore('%')
                if (clean.isEmpty() || clean == selfTunDnsIp || clean == DEFAULT_TUN_DNS_IP) continue
                when (addr) {
                    is Inet4Address -> out.add("$clean:53")
                    is Inet6Address -> out.add("[$clean]:53")
                }
            }
            return out.ifEmpty { null }
        }

        private val _stateFlow = MutableStateFlow(VpnSnapshot())
        val stateFlow: StateFlow<VpnSnapshot> = _stateFlow.asStateFlow()

        internal fun updateState(snapshot: VpnSnapshot) {
            _stateFlow.update { snapshot }
        }

        internal fun updateState(transform: (VpnSnapshot) -> VpnSnapshot) {
            _stateFlow.update(transform)
        }

        internal fun updateMode(mode: String) {
            var changed = false
            _stateFlow.update { cur ->
                if (cur.mode == mode) {
                    cur
                } else {
                    changed = true
                    cur.copy(mode = mode)
                }
            }
            if (changed) {
                activeInstance?.requestTileSyncAsync()
            }
        }

        internal fun reportPermissionDenied(context: Context? = null) {
            var changed = false
            _stateFlow.update { cur ->
                if (cur.state == VpnState.OFF || cur.state == VpnState.ERROR) {
                    changed = true
                    cur.copy(
                        state = VpnState.OFF,
                        error = "VPN permission was denied",
                        startedAtElapsedMs = null,
                    )
                } else {
                    cur
                }
            }
            if (changed) {
                val ctx = context ?: activeInstance?.applicationContext
                if (ctx != null) {
                    PrismeTileService.requestSync(ctx)
                }
            }
        }

        fun requestStart(context: Context) {
            val intent = Intent(context, PrismeVpnService::class.java).apply {
                action = ACTION_START
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun requestRestart(context: Context) {
            val intent = Intent(context, PrismeVpnService::class.java).apply {
                action = ACTION_RESTART
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun requestStop(context: Context) {
            val app = context.applicationContext as? PrismeApp
            if (app?.isVpnProcess == true) {
                val inst = activeInstance
                val inFlight = inst != null && (inst.fsm.isDesiredRunning() || inst.startJob?.isActive == true)
                val state = _stateFlow.value.state
                if (!inFlight && (state == VpnState.OFF || state == VpnState.ERROR)) {
                    updateState { cur -> cur.copy(state = VpnState.OFF, error = null, startedAtElapsedMs = null) }
                    PrismeTileService.requestSync(context)
                    return
                }
            }
            val intent = Intent(context, PrismeVpnService::class.java).apply {
                action = ACTION_STOP
            }
            runCatching { context.startService(intent) }
                .onFailure { Log.w(TAG, "requestStop startService failed: ${it.message}") }
        }

        fun notifyActiveProfileChanged(context: Context) {
            val action = when (_stateFlow.value.state) {
                VpnState.CONNECTED -> ACTION_APPLY_ACTIVE_PROFILE
                VpnState.STARTING -> ACTION_RESTART
                else -> return
            }
            val intent = Intent(context, PrismeVpnService::class.java).apply {
                this.action = action
            }
            runCatching { context.startService(intent) }
        }
    }
}
