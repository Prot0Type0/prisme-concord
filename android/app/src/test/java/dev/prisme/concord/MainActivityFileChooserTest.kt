package dev.prisme.concord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MainActivityFileChooserTest {

    @Test
    fun `json accept types expand to json plain and wildcard for Android SAF`() {
        val mimes = MainActivity.buildFileChooserMimeTypes(arrayOf("application/json,.json")).toSet()
        assertTrue(mimes.contains("application/json"))
        assertTrue(mimes.contains("text/plain"))
        assertTrue(mimes.contains("*/*"))
    }

    @Test
    fun `null or empty accept types still allow wildcard selection`() {
        val mimesNull = MainActivity.buildFileChooserMimeTypes(null).toSet()
        val mimesEmpty = MainActivity.buildFileChooserMimeTypes(emptyArray()).toSet()
        assertTrue(mimesNull.contains("*/*"))
        assertTrue(mimesEmpty.contains("*/*"))
    }

    @Test
    fun `yaml and zip extensions map cleanly alongside wildcard`() {
        val yamlMimes = MainActivity.buildFileChooserMimeTypes(arrayOf(".yaml", ".yml")).toSet()
        assertTrue(yamlMimes.contains("text/yaml"))
        assertTrue(yamlMimes.contains("text/plain"))
        assertTrue(yamlMimes.contains("*/*"))

        val zipMimes = MainActivity.buildFileChooserMimeTypes(arrayOf(".zip")).toSet()
        assertTrue(zipMimes.contains("application/zip"))
        assertTrue(zipMimes.contains("*/*"))
    }

    @Test
    fun `autoConnect decision defers retry when paused or vpn prepare in flight`() {
        assertEquals(
            MainActivity.AutoConnectDecision.DEFER_RETRY,
            MainActivity.decideAutoConnectEvaluation(
                alreadyEvaluated = false,
                isActivityResumed = false,
                vpnPrepareInFlight = false,
                vpnState = "OFF",
                hasActiveProfile = true,
                autoConnectEnabled = true,
            ),
        )
        assertEquals(
            MainActivity.AutoConnectDecision.DEFER_RETRY,
            MainActivity.decideAutoConnectEvaluation(
                alreadyEvaluated = false,
                isActivityResumed = true,
                vpnPrepareInFlight = true,
                vpnState = "OFF",
                hasActiveProfile = true,
                autoConnectEnabled = true,
            ),
        )
        assertEquals(
            MainActivity.AutoConnectDecision.START_VPN,
            MainActivity.decideAutoConnectEvaluation(
                alreadyEvaluated = false,
                isActivityResumed = true,
                vpnPrepareInFlight = false,
                vpnState = "OFF",
                hasActiveProfile = true,
                autoConnectEnabled = true,
            ),
        )
        assertEquals(
            MainActivity.AutoConnectDecision.MARK_EVALUATED_NO_START,
            MainActivity.decideAutoConnectEvaluation(
                alreadyEvaluated = false,
                isActivityResumed = true,
                vpnPrepareInFlight = false,
                vpnState = "OFF",
                hasActiveProfile = true,
                autoConnectEnabled = false,
            ),
        )
        assertEquals(
            MainActivity.AutoConnectDecision.MARK_EVALUATED_NO_START,
            MainActivity.decideAutoConnectEvaluation(
                alreadyEvaluated = false,
                isActivityResumed = true,
                vpnPrepareInFlight = false,
                vpnState = "CONNECTED",
                hasActiveProfile = true,
                autoConnectEnabled = true,
            ),
        )
    }

    @Test
    fun `restored lifecycle state preserves SAF reqIds and permission flags while clearing unserializable web chooser`() {
        val profileRestored = MainActivity.sanitizeRestoredLifecycleState(
            MainActivity.SavedLifecycleState(
                pendingProfilePickReqId = "req-prof-1",
                pendingPackPickReqId = "stale-pack",
                safPickerInFlight = true,
                activeSafPicker = MainActivity.ActiveSafPicker.PROFILE,
                vpnPrepareInFlight = true,
                notificationPermissionRequested = true,
                autoConnectEvaluated = true,
            ),
        )
        assertTrue(profileRestored.safPickerInFlight)
        assertEquals(MainActivity.ActiveSafPicker.PROFILE, profileRestored.activeSafPicker)
        assertEquals("req-prof-1", profileRestored.pendingProfilePickReqId)
        assertNull(profileRestored.pendingPackPickReqId)
        assertTrue(profileRestored.vpnPrepareInFlight)
        assertTrue(profileRestored.notificationPermissionRequested)
        assertTrue(profileRestored.autoConnectEvaluated)

        val webChooserRestored = MainActivity.sanitizeRestoredLifecycleState(
            MainActivity.SavedLifecycleState(
                safPickerInFlight = true,
                activeSafPicker = MainActivity.ActiveSafPicker.WEB_CHOOSER,
            ),
        )
        assertFalse(webChooserRestored.safPickerInFlight)
        assertEquals(MainActivity.ActiveSafPicker.NONE, webChooserRestored.activeSafPicker)

        val missingReqIdRestored = MainActivity.sanitizeRestoredLifecycleState(
            MainActivity.SavedLifecycleState(
                pendingPrefsPickReqId = null,
                safPickerInFlight = true,
                activeSafPicker = MainActivity.ActiveSafPicker.PREFS,
            ),
        )
        assertFalse(missingReqIdRestored.safPickerInFlight)
        assertEquals(MainActivity.ActiveSafPicker.NONE, missingReqIdRestored.activeSafPicker)
    }
}
