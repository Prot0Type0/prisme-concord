package dev.prisme.concord

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Android Quick Settings tile for one-tap VPN toggle and live status reflection.
 */
class PrismeTileService : TileService() {

    private val tileScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var collectorJob: Job? = null
    private var tileClickInFlight: Boolean = false

    override fun onTileAdded() {
        super.onTileAdded()
        renderTile(PrismeVpnService.stateFlow.value)
        requestSync(applicationContext)
    }

    override fun onStartListening() {
        super.onStartListening()
        collectorJob?.cancel()
        collectorJob = tileScope.launch {
            PrismeVpnService.stateFlow.collect { snapshot ->
                renderTile(snapshot)
            }
        }
    }

    override fun onStopListening() {
        collectorJob?.cancel()
        collectorJob = null
        super.onStopListening()
    }

    override fun onDestroy() {
        tileScope.cancel()
        super.onDestroy()
    }

    override fun onClick() {
        super.onClick()
        if (isLocked) {
            unlockAndRun { handleTileClick() }
        } else {
            handleTileClick()
        }
    }

    private fun handleTileClick() {
        val current = PrismeVpnService.stateFlow.value.state
        when (current) {
            VpnState.CONNECTED, VpnState.STARTING -> {
                PrismeVpnService.requestStop(applicationContext)
            }
            VpnState.STOPPING -> {
                // Ignore repeated clicks while tearing down
            }
            VpnState.OFF, VpnState.ERROR -> {
                if (tileClickInFlight) return
                tileClickInFlight = true
                tileScope.launch {
                    try {
                        val hasActiveProfile = withContext(Dispatchers.IO) {
                            runCatching {
                                (applicationContext as PrismeApp).profileStore.getActiveProfile() != null
                            }.getOrDefault(false)
                        }
                        val stateNow = PrismeVpnService.stateFlow.value.state
                        if (stateNow != VpnState.OFF && stateNow != VpnState.ERROR) {
                            return@launch
                        }
                        if (!hasActiveProfile) {
                            openMainActivity(autoStart = false, openTab = "profiles")
                            return@launch
                        }
                        val prepareIntent = VpnService.prepare(applicationContext)
                        if (prepareIntent == null) {
                            runCatching {
                                PrismeVpnService.requestStart(applicationContext)
                            }.onFailure {
                                openMainActivity(autoStart = true, openTab = null)
                            }
                        } else {
                            openMainActivity(autoStart = true, openTab = null)
                        }
                    } finally {
                        tileClickInFlight = false
                    }
                }
            }
        }
    }

    private fun renderTile(snapshot: VpnSnapshot) {
        val tile = qsTile ?: return
        tile.label = getString(R.string.qs_tile_label)
        when (snapshot.state) {
            VpnState.CONNECTED -> {
                tile.state = Tile.STATE_ACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    tile.subtitle = snapshot.activeProfileName ?: snapshot.mode.uppercase()
                }
            }
            VpnState.STARTING -> {
                tile.state = Tile.STATE_ACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    tile.subtitle = getString(R.string.vpn_notif_starting)
                }
            }
            VpnState.STOPPING -> {
                tile.state = Tile.STATE_INACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    tile.subtitle = getString(R.string.vpn_notif_stopping)
                }
            }
            VpnState.OFF, VpnState.ERROR -> {
                tile.state = Tile.STATE_INACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    tile.subtitle = if (snapshot.state == VpnState.ERROR) {
                        getString(R.string.qs_tile_status_error)
                    } else {
                        getString(R.string.qs_tile_status_off)
                    }
                }
            }
        }
        tile.updateTile()
    }

    private fun openMainActivity(autoStart: Boolean, openTab: String?) {
        val intent = Intent(applicationContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (autoStart) {
                putExtra(MainActivity.EXTRA_AUTO_START_VPN, true)
            }
            if (!openTab.isNullOrBlank()) {
                putExtra(MainActivity.EXTRA_OPEN_TAB, openTab)
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val requestCode = if (!openTab.isNullOrBlank()) 2002 else 2001
            val pending = PendingIntent.getActivity(
                this,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            startActivityAndCollapse(pending)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }

    companion object {
        fun requestSync(context: Context) {
            runCatching {
                requestListeningState(
                    context.applicationContext,
                    ComponentName(context.applicationContext, PrismeTileService::class.java),
                )
            }
        }
    }
}
