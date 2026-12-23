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

/**
 * Android Quick Settings tile for one-tap VPN toggle and live status reflection.
 */
class PrismeTileService : TileService() {

    private val tileScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var collectorJob: Job? = null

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
                val prepareIntent = VpnService.prepare(applicationContext)
                val hasActiveProfile = (applicationContext as PrismeApp).profileStore.getActiveProfile() != null
                if (prepareIntent == null && hasActiveProfile) {
                    runCatching {
                        PrismeVpnService.requestStart(applicationContext)
                    }.onFailure {
                        openMainActivityForStart(autoStart = true)
                    }
                } else {
                    openMainActivityForStart(autoStart = hasActiveProfile)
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
                    tile.subtitle = if (snapshot.state == VpnState.ERROR) "Error" else "Off"
                }
            }
        }
        tile.updateTile()
    }

    private fun openMainActivityForStart(autoStart: Boolean) {
        val intent = Intent(applicationContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (autoStart) {
                putExtra(MainActivity.EXTRA_AUTO_START_VPN, true)
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pending = PendingIntent.getActivity(
                this,
                2001,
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
