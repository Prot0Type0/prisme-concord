package dev.prisme.concord

import android.app.Application
import android.os.Build
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.File

/**
 * Dual-process Application entry point:
 * - `:vpn` process (`dev.prisme.concord:vpn`): owns `libconcord.so`, `ConcordCore`, `ProfileStore`,
 *   `VpnSettingsStore`, and `VpnIpcServer`. Never loads WebView or UI assets.
 * - Main UI process (`dev.prisme.concord`): owns `PackManager` and `MainActivity` WebView.
 *   Never loads `libconcord.so` or writes `ProfileStore`/`VpnSettingsStore` directly.
 */
class PrismeApp : Application() {
    val appScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    var isVpnProcess: Boolean = false
        private set

    private var _profileStore: ProfileStore? = null
    val profileStore: ProfileStore
        get() = _profileStore ?: error("ProfileStore is owned exclusively by the :vpn process")

    private var _vpnSettingsStore: VpnSettingsStore? = null
    val vpnSettingsStore: VpnSettingsStore
        get() = _vpnSettingsStore ?: error("VpnSettingsStore is owned exclusively by the :vpn process")

    private var _packManager: PackManager? = null
    val packManager: PackManager
        get() = _packManager ?: error("PackManager is owned exclusively by the UI process")

    @Volatile
    internal var activeUiIpcClient: VpnIpcClient? = null

    override fun onCreate() {
        super.onCreate()
        val procName = resolveCurrentProcessName()
        isVpnProcess = procName.endsWith(":vpn")
        Log.i(TAG, "PrismeApp.onCreate process=$procName isVpnProcess=$isVpnProcess")

        if (isVpnProcess) {
            _profileStore = ProfileStore(this)
            _vpnSettingsStore = VpnSettingsStore(this)
            VpnIpcServer.ensureStarted(this)
            // Re-sync ACTIVE_TILE with real OFF state on :vpn cold start / post-LMK restart.
            PrismeTileService.requestSync(this)

            appScope.launch {
                val result = ConcordCore.ensureInitialized(applicationContext)
                if (result.isFailure) {
                    Log.e(TAG, "Concord core startup failed in :vpn", result.exceptionOrNull())
                }
            }
        } else {
            _packManager = PackManager(this)
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        val pressure = ConcordCore.mapTrimMemoryToPressure(level)
        if (isVpnProcess) {
            if (!ConcordCore.isReady) return
            appScope.launch {
                runCatching { ConcordCore.setPressure(pressure) }
                    .onFailure { Log.w(TAG, "core.setPressure($pressure) failed: ${it.message}") }
                if (pressure >= 2) {
                    runCatching { ConcordCore.releaseMemory() }
                        .onFailure { Log.w(TAG, "core.releaseMemory() failed: ${it.message}") }
                }
            }
        } else if (pressure >= 1) {
            val isRunningPressure = level == TRIM_MEMORY_RUNNING_MODERATE ||
                level == TRIM_MEMORY_RUNNING_LOW ||
                level == TRIM_MEMORY_RUNNING_CRITICAL
            val forwardedPressure = if (isRunningPressure) pressure else 1
            activeUiIpcClient?.sendMemoryPressureAsync(
                level = forwardedPressure,
                release = isRunningPressure && pressure >= 2,
                fromUiTrim = !isRunningPressure,
            )
        }
    }

    override fun onLowMemory() {
        super.onLowMemory()
        if (isVpnProcess) {
            if (!ConcordCore.isReady) return
            appScope.launch {
                runCatching { ConcordCore.setPressure(3) }
                runCatching { ConcordCore.releaseMemory() }
            }
        } else {
            activeUiIpcClient?.sendMemoryPressureAsync(level = 2, release = true, fromUiTrim = true)
        }
    }

    private fun resolveCurrentProcessName(): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return getProcessName()
        }
        return runCatching {
            File("/proc/self/cmdline").readText(Charsets.UTF_8)
                .substringBefore('\u0000')
                .trim()
        }.getOrDefault(packageName)
    }

    companion object {
        private const val TAG = "PrismeApp"
    }
}
