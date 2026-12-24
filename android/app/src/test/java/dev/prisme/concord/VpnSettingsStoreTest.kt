package dev.prisme.concord

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.nio.file.FileSystems
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID

class VpnSettingsStoreTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun defaultsAndNonDestructiveMixedPortInCorePatch() {
        val store = VpnSettingsStore(tempFolder.newFolder("settings_default"))
        val defaults = store.getSettings()
        assertEquals("blacklist", defaults.bypassMode)
        assertEquals(1500, defaults.mtu)
        assertEquals(0, defaults.mixedPort)
        assertFalse(defaults.allowLan)
        assertTrue(defaults.showNotificationSpeed)

        // mixedPort == 0 must NOT emit mixedPort into config.patch so YAML values are preserved.
        val patch0 = defaults.toCorePatchJson()
        assertFalse(patch0.has("mixedPort"))
        assertFalse(patch0.getBoolean("allowLan"))
        assertTrue(patch0.getJSONObject("options").getBoolean("memoryWatchdog"))

        // Explicit mixedPort (1..65535) must be emitted.
        val (_, updated) = store.updateSettings(
            JSONObject()
                .put("mixedPort", 7890)
                .put("allowLan", true)
                .put("showNotificationSpeed", false),
        )
        assertEquals(7890, updated.mixedPort)
        assertTrue(updated.allowLan)
        assertFalse(updated.showNotificationSpeed)

        val patch1 = updated.toCorePatchJson()
        assertEquals(7890, patch1.getInt("mixedPort"))
        assertTrue(patch1.getBoolean("allowLan"))

        // Persisted reload across new store instance.
        val reloaded = VpnSettingsStore(File(tempFolder.root, "settings_default")).getSettings()
        assertEquals(7890, reloaded.mixedPort)
        assertTrue(reloaded.allowLan)
        assertFalse(reloaded.showNotificationSpeed)
    }

    @Test
    fun clampingValidationMixedPortContractAndCorruptFileFallback() {
        val dir = tempFolder.newFolder("settings_clamp")
        val store = VpnSettingsStore(dir)
        val (_, clamped) = store.updateSettings(
            JSONObject()
                .put("mtu", 99999)
                .put("mixedPort", 65535)
                .put("testTimeoutMs", 100)
                .put("testConcurrency", 999)
                .put("tunDns", "not-an-ip")
                .put("bypassMode", "invalid")
                .put("logLevel", "verbose"),
        )
        assertEquals(9000, clamped.mtu)
        assertEquals(65535, clamped.mixedPort)
        assertEquals(1000, clamped.testTimeoutMs)
        assertEquals(32, clamped.testConcurrency)
        assertEquals("172.19.0.2", clamped.tunDns)
        assertEquals("blacklist", clamped.bypassMode)
        assertEquals("info", clamped.logLevel)

        // Boundary 1024 and inherit 0 are valid per Web/Android contract (0 or 1024..65535).
        val (_, port1024) = store.updateSettings(JSONObject().put("mixedPort", 1024))
        assertEquals(1024, port1024.mixedPort)
        assertEquals(1024, port1024.toCorePatchJson().getInt("mixedPort"))

        val (_, inherited) = store.updateSettings(JSONObject().put("mixedPort", 0))
        assertEquals(0, inherited.mixedPort)
        assertFalse(inherited.toCorePatchJson().has("mixedPort"))

        // Privileged ports (1..1023), negative ports, and >65535 ports must throw IllegalArgumentException!
        store.updateSettings(JSONObject().put("mixedPort", 7890))
        for (badPort in listOf(1, 53, 80, 443, 1023, -1, -5, 65536, 70000)) {
            val err = runCatching {
                store.updateSettings(JSONObject().put("mixedPort", badPort))
            }.exceptionOrNull()
            assertTrue(
                "mixedPort=$badPort must be rejected with IllegalArgumentException, got $err",
                err is IllegalArgumentException,
            )
            assertEquals("Failed mixedPort update must keep prior persisted port", 7890, store.getSettings().mixedPort)
        }

        // Lenient disk load of legacy/hand-edited vpn_settings.json with privileged port or invalid testUrl
        // falls back gracefully without crashing startup.
        File(dir, "vpn_settings.json").writeText(
            JSONObject()
                .put("mtu", 1400)
                .put("mixedPort", 80)
                .put("testUrl", "http://127.0.0.1:7890/")
                .toString(),
            Charsets.UTF_8,
        )
        val lenientLoaded = VpnSettingsStore(dir).getSettings()
        assertEquals(1400, lenientLoaded.mtu)
        assertEquals(0, lenientLoaded.mixedPort)
        assertEquals("https://www.gstatic.com/generate_204", lenientLoaded.testUrl)

        // Corrupt JSON recovers safely to defaults.
        File(dir, "vpn_settings.json").writeText("{corrupt json!!!", Charsets.UTF_8)
        val recovered = VpnSettingsStore(dir).getSettings()
        assertEquals(1500, recovered.mtu)
        assertEquals(0, recovered.mixedPort)
    }

    @Test
    fun tailscaleSettingsAndSecretAuthKeyIsolation() {
        val settingsDir = tempFolder.newFolder("ts_settings")
        val secretDir = tempFolder.newFolder("ts_secrets")
        val store = VpnSettingsStore(settingsDir, secretDir)

        assertFalse(store.hasTailscaleAuthKey())
        assertFalse(store.getSettingsJson().getBoolean("tailscaleHasAuthKey"))

        val (_, updated) = store.updateSettings(
            JSONObject()
                .put("tailscaleEnabled", true)
                .put("tailscaleHostname", "prisme-mobile")
                .put("tailscaleControlUrl", "https://headscale.example.com:8443/")
                .put("tailscaleAcceptRoutes", true)
                .put("tailscaleExitNode", "100.64.0.9")
                .put("tailscaleExitNodeAllowLan", true)
                .put("tailscaleEphemeral", false)
                .put("tailscaleDialerProxy", "ProxyGroup"),
        )
        assertTrue(updated.tailscaleEnabled)
        assertEquals("prisme-mobile", updated.tailscaleHostname)
        assertEquals("https://headscale.example.com:8443", updated.tailscaleControlUrl)
        assertTrue(updated.tailscaleAcceptRoutes)
        assertEquals("100.64.0.9", updated.tailscaleExitNode)
        assertTrue(updated.tailscaleExitNodeAllowLan)
        assertEquals("ProxyGroup", updated.tailscaleDialerProxy)

        // Write-only auth key must live strictly in secretDir, NEVER in vpn_settings.json.
        val dummyKey = "tskey-" + "auth-example-unit-test-only"
        assertTrue(store.setTailscaleAuthKey(dummyKey))
        assertTrue(store.hasTailscaleAuthKey())
        assertTrue(store.getSettingsJson().getBoolean("tailscaleHasAuthKey"))
        assertEquals(dummyKey, store.readTailscaleAuthKey())

        val persistedText = File(settingsDir, "vpn_settings.json").readText(Charsets.UTF_8)
        assertFalse("Auth key must NEVER appear in vpn_settings.json", persistedText.contains(dummyKey))
        assertFalse("Settings JSON export must NEVER contain auth key", store.getSettingsJson().toString().contains(dummyKey))

        val meshJson = updated.toTailscaleMeshConfigJson(store.readTailscaleAuthKey())
        assertTrue(meshJson.getBoolean("enable"))
        assertEquals("tailscale", meshJson.getString("state-dir"))
        assertEquals("prisme-mobile", meshJson.getString("hostname"))
        assertEquals("https://headscale.example.com:8443", meshJson.getString("control-url"))
        assertEquals("100.64.0.9", meshJson.getString("exit-node"))
        assertEquals(dummyKey, meshJson.getString("auth-key"))

        // Clear auth key cleanly
        assertFalse(store.setTailscaleAuthKey(""))
        assertFalse(store.hasTailscaleAuthKey())
        assertFalse(File(secretDir, "tailscale_auth_key.secret").exists())

        // Self-loop dialer-proxy and cleartext control URL must be rejected
        var rejectedSelfLoop = false
        try {
            store.updateSettings(JSONObject().put("tailscaleDialerProxy", "tailscale"))
        } catch (_: IllegalArgumentException) {
            rejectedSelfLoop = true
        }
        assertTrue("tailscaleDialerProxy=TAILSCALE must be rejected", rejectedSelfLoop)

        var rejectedHttpControl = false
        try {
            store.updateSettings(JSONObject().put("tailscaleControlUrl", "http://headscale.example.com"))
        } catch (_: IllegalArgumentException) {
            rejectedHttpControl = true
        }
        assertTrue("Cleartext http:// controlUrl must be rejected", rejectedHttpControl)

        // Transactional rollback via toPersistedJson() must restore exact previous state.
        val beforeChange = store.getSettings()
        val (prev, changed) = store.updateSettings(
            JSONObject()
                .put("tailscaleDialerProxy", "NonExistentGroup")
                .put("tailscaleExitNode", "100.64.0.99"),
        )
        assertEquals(beforeChange, prev)
        assertEquals("NonExistentGroup", changed.tailscaleDialerProxy)
        val (_, rolledBack) = store.updateSettings(prev.toPersistedJson())
        assertEquals(beforeChange, rolledBack)
        assertEquals(beforeChange, VpnSettingsStore(settingsDir, secretDir).getSettings())
    }

    @Test
    fun byokAiSettingsDefaultsAndSecretApiKeyIsolation() {
        val settingsDir = tempFolder.newFolder("ai_settings")
        val secretDir = tempFolder.newFolder("ai_secrets")
        val store = VpnSettingsStore(settingsDir, secretDir)

        val defaults = store.getSettings()
        assertTrue(defaults.aiEnabled)
        assertTrue(store.getSettingsJson().getBoolean("aiEnabled"))
        assertEquals("openai", defaults.aiProvider)
        assertEquals("", defaults.aiBaseUrl)
        assertEquals("", defaults.aiModel)
        assertFalse(store.hasAiApiKey())
        assertFalse(store.getSettingsJson().getBoolean("aiHasApiKey"))

        // Explicit aiEnabled=false must override default true, persist to disk, and survive unrelated patches.
        val (_, disabled) = store.updateSettings(JSONObject().put("aiEnabled", false))
        assertFalse(disabled.aiEnabled)
        assertFalse(store.getSettingsJson().getBoolean("aiEnabled"))
        assertFalse(VpnSettingsStore(settingsDir, secretDir).getSettings().aiEnabled)

        val (_, afterMtuPatch) = store.updateSettings(JSONObject().put("mtu", 1480))
        assertEquals(1480, afterMtuPatch.mtu)
        assertFalse(afterMtuPatch.aiEnabled)
        assertFalse(VpnSettingsStore(settingsDir, secretDir).getSettings().aiEnabled)

        // Legacy persisted JSON without aiEnabled falls back to true, while explicit false stays false.
        val legacyDir = tempFolder.newFolder("ai_legacy_default")
        File(legacyDir, "vpn_settings.json").writeText(JSONObject().put("mtu", 1420).toString(), Charsets.UTF_8)
        assertTrue(VpnSettingsStore(legacyDir).getSettings().aiEnabled)

        val (_, updated) = store.updateSettings(
            JSONObject()
                .put("aiEnabled", true)
                .put("aiProvider", "gemini")
                .put("aiBaseUrl", "https://generativelanguage.googleapis.com/")
                .put("aiModel", "gemini-2.5-flash")
                .put("aiSystemPrompt", "Concise proxy diagnostics."),
        )
        assertTrue(updated.aiEnabled)
        assertTrue(VpnSettingsStore(settingsDir, secretDir).getSettings().aiEnabled)
        assertEquals("gemini", updated.aiProvider)
        assertEquals("https://generativelanguage.googleapis.com", updated.aiBaseUrl)
        assertEquals("gemini-2.5-flash", updated.aiModel)

        val dummyApiKey = "AIza" + "SyUnitTestSecretIsolation9999999"
        assertTrue(store.setAiApiKey(dummyApiKey))
        assertTrue(store.hasAiApiKey())
        assertTrue(store.getSettingsJson().getBoolean("aiHasApiKey"))
        assertEquals(dummyApiKey, store.readAiApiKey())

        val persistedText = File(settingsDir, "vpn_settings.json").readText(Charsets.UTF_8)
        assertFalse("AI API key must NEVER appear in vpn_settings.json", persistedText.contains(dummyApiKey))
        assertFalse("Settings JSON export must NEVER contain AI API key", store.getSettingsJson().toString().contains(dummyApiKey))
        val secretFile = File(secretDir, "ai_companion_key.secret")
        assertTrue(secretFile.isFile)

        // On POSIX CI/Linux filesystems, verify 0600 permissions on secret file
        if (FileSystems.getDefault().supportedFileAttributeViews().contains("posix")) {
            val perms = Files.getPosixFilePermissions(secretFile.toPath())
            assertEquals("rw-------", PosixFilePermissions.toString(perms))
        }

        // Verify zero orphan .tmp files in either settingsDir or secretDir
        assertTrue(settingsDir.listFiles { f -> f.name.endsWith(".tmp") }.isNullOrEmpty())
        assertTrue(secretDir.listFiles { f -> f.name.endsWith(".tmp") }.isNullOrEmpty())

        // Overwriting an existing secret replaces atomically without leaving .tmp remnants
        val rotatedKey = "AIza" + "SyRotatedUnitTestSecret1111111"
        assertTrue(store.setAiApiKey(rotatedKey))
        assertEquals(rotatedKey, store.readAiApiKey())
        assertTrue(secretDir.listFiles { f -> f.name.endsWith(".tmp") }.isNullOrEmpty())

        // Clearing key removes secret file cleanly
        assertFalse(store.setAiApiKey(""))
        assertFalse(store.hasAiApiKey())
        assertFalse(secretFile.exists())

        // SSRF metadata baseUrl must be rejected on updateSettings
        var rejectedSsrf = false
        try {
            store.updateSettings(JSONObject().put("aiBaseUrl", "https://169.254.169.254/latest"))
        } catch (_: RuntimeException) {
            rejectedSsrf = true
        }
        assertTrue("SSRF metadata aiBaseUrl must be rejected", rejectedSsrf)
    }

    @Test
    fun delayParityDefaultsEmptyTestUrlFollowsProfileAndConcurrency32() {
        val dir = tempFolder.newFolder("delay_parity")
        val store = VpnSettingsStore(dir)
        val defaults = store.getSettings()
        assertEquals(8000, defaults.testTimeoutMs)
        assertEquals(6, defaults.testConcurrency)
        assertEquals("https://www.gstatic.com/generate_204", defaults.testUrl)
        assertEquals("https://www.gstatic.com/generate_204", defaults.toCoreOptionsJson().getString("testUrl"))
        assertEquals(8000, defaults.toCoreOptionsJson().getInt("delayTestTimeout"))

        // Empty testUrl ("") means follow profile/group default and MUST be omitted from toCoreOptionsJson()
        val (_, emptyUrl) = store.updateSettings(
            JSONObject()
                .put("testUrl", "")
                .put("testConcurrency", 32),
        )
        assertEquals("", emptyUrl.testUrl)
        assertEquals(32, emptyUrl.testConcurrency)
        assertFalse("Empty testUrl must be omitted from core options", emptyUrl.toCoreOptionsJson().has("testUrl"))
        assertFalse("Empty testUrl must be omitted from core patch options", emptyUrl.toCorePatchJson().getJSONObject("options").has("testUrl"))

        // Reload from disk preserves empty testUrl and concurrency 32
        val reloaded = VpnSettingsStore(dir).getSettings()
        assertEquals("", reloaded.testUrl)
        assertEquals(32, reloaded.testConcurrency)
        assertFalse(reloaded.toCoreOptionsJson().has("testUrl"))

        // Invalid non-empty URL throws IllegalArgumentException without clobbering existing testUrl;
        // valid public HTTP(S) URL updates cleanly.
        val badSchemeErr = runCatching {
            store.updateSettings(JSONObject().put("testUrl", "ftp://bad.example.com"))
        }.exceptionOrNull()
        assertTrue("Invalid scheme testUrl must throw IllegalArgumentException", badSchemeErr is IllegalArgumentException)
        assertEquals("", store.getSettings().testUrl)

        val (_, cmfaHttp) = store.updateSettings(JSONObject().put("testUrl", "http://www.gstatic.com/generate_204"))
        assertEquals("http://www.gstatic.com/generate_204", cmfaHttp.testUrl)
        assertEquals("http://www.gstatic.com/generate_204", cmfaHttp.toCoreOptionsJson().getString("testUrl"))

        // Clamping boundaries [1, 32]
        val (_, clampedLow) = store.updateSettings(JSONObject().put("testConcurrency", 0))
        assertEquals(1, clampedLow.testConcurrency)
        val (_, clampedHigh) = store.updateSettings(JSONObject().put("testConcurrency", 64))
        assertEquals(32, clampedHigh.testConcurrency)
    }

    @Test
    fun aiProviderSwitchDoesNotPoisonPersistedSettingsAndTunDnsRejectsNonUnicast() {
        val settingsDir = tempFolder.newFolder("ai_switch_settings")
        val secretDir = tempFolder.newFolder("ai_switch_secrets")
        val store = VpnSettingsStore(settingsDir, secretDir)

        // Configure custom MTU + OpenRouter aggregator model containing '/'.
        store.updateSettings(
            JSONObject()
                .put("mtu", 1420)
                .put("aiEnabled", true)
                .put("aiProvider", "openai")
                .put("aiBaseUrl", "https://openrouter.ai/api/v1")
                .put("aiModel", "openai/gpt-4o-mini"),
        )

        // Partial patch switching provider to gemini must clear old baseUrl and incompatible model.
        val (_, switched) = store.updateSettings(JSONObject().put("aiProvider", "gemini"))
        assertEquals("gemini", switched.aiProvider)
        assertEquals("", switched.aiBaseUrl)
        assertEquals("", switched.aiModel)
        assertEquals(1420, switched.mtu)

        // Cold-start reload from disk must preserve all settings instead of resetting to defaults.
        val reloaded = VpnSettingsStore(settingsDir, secretDir).getSettings()
        assertEquals(1420, reloaded.mtu)
        assertTrue(reloaded.aiEnabled)
        assertEquals("gemini", reloaded.aiProvider)
        assertEquals("", reloaded.aiBaseUrl)
        assertEquals("", reloaded.aiModel)

        // tunDns must reject unspecified, loopback, multicast, broadcast, malformed 999.x, and TUN self IP.
        for (badDns in listOf("0.0.0.0", "127.0.0.1", "224.0.0.1", "255.255.255.255", "172.19.0.1", "999.999.999.999")) {
            val (_, next) = store.updateSettings(JSONObject().put("tunDns", badDns))
            assertEquals("Invalid tunDns $badDns must fall back to default", "172.19.0.2", next.tunDns)
        }
        val (_, goodDns) = store.updateSettings(JSONObject().put("tunDns", "1.1.1.1"))
        assertEquals("1.1.1.1", goodDns.tunDns)

        // Switching provider with a non-slash model (e.g. gpt-4o-mini -> deepseek) must also reset aiModel.
        store.updateSettings(
            JSONObject()
                .put("aiProvider", "openai")
                .put("aiModel", "gpt-4o-mini"),
        )
        val (_, toDeepSeek) = store.updateSettings(JSONObject().put("aiProvider", "deepseek"))
        assertEquals("deepseek", toDeepSeek.aiProvider)
        assertEquals("", toDeepSeek.aiModel)

        // testUrl must reject SSRF / loopback / CGNAT / shortened IPv4 / IPv6 %25 Zone ID / special IPv6 /
        // metadata / Fake-IP / userinfo / whitespace URLs with explicit IllegalArgumentException!
        val baselineUrl = store.getSettings().testUrl
        for (badTestUrl in listOf(
            "http://169.254.169.254/latest/meta-data",
            "http://127.0.0.1:7890/",
            "http://127.1:7890/",
            "http://100.64.0.1/generate_204",
            "http://[::1]:7890/",
            "http://[::1%250]:7890/",
            "http://[2001:db8::1]/generate_204",
            "http://[2001:2::1]/generate_204",
            "http://[2001:0::1]/generate_204",
            "http://999.999.999.999/generate_204",
            "http://198.18.0.1/generate_204",
            "https://user:pass@www.gstatic.com/generate_204",
            "https://@www.gstatic.com/generate_204",
            "https://www.gstatic.com/generate_204\r\nX-Injected: 1",
            "https://box.tail123.ts.net/generate_204",
            "http://router.local/generate_204",
        )) {
            val err = runCatching {
                store.updateSettings(JSONObject().put("testUrl", badTestUrl))
            }.exceptionOrNull()
            assertTrue(
                "Unsafe testUrl $badTestUrl must throw IllegalArgumentException, got $err",
                err is IllegalArgumentException,
            )
            assertEquals("Unsafe testUrl $badTestUrl must not overwrite persisted testUrl", baselineUrl, store.getSettings().testUrl)
        }
    }

    @Test
    fun androidStrict0600PermissionFailurePropagatesWithoutSwallowingOrExposingPlaintext() {
        val settingsDir = tempFolder.newFolder("strict_perm_settings")
        val secretDir = tempFolder.newFolder("strict_perm_secrets")

        // Verify Android POSIX 0600 path never swallows Os.chmod / Os.open failure and cleans up tmp file.
        val tmp = File(secretDir, ".ai_companion_key.secret.${UUID.randomUUID()}.tmp")
        val target = File(secretDir, "ai_companion_key.secret")
        if (!VpnSettingsStore.DefaultSecretFileWriter.isAndroidRuntime()) {
            val err = runCatching {
                VpnSettingsStore.DefaultSecretFileWriter.writeAndroidPosix0600(
                    secretDir = secretDir,
                    tmp = tmp,
                    targetFile = target,
                    secretBytes = ("sk-" + "should-never-persist-unprotected").toByteArray(Charsets.UTF_8),
                    label = "AI API key",
                )
            }.exceptionOrNull()
            assertTrue("Android POSIX writer failure must throw IOException", err is IOException)
            assertFalse("Failed secret write must not leave tmp file", tmp.exists())
            assertFalse("Failed secret write must not write unprotected target file", target.exists())
        }

        // Verify VpnSettingsStore surfaces writer SecurityException / IOException directly to caller.
        val failingWriter = object : VpnSettingsStore.SecretFileWriter {
            override fun writePrivateSecretAtomic(
                secretDir: File,
                targetFile: File,
                secretBytes: ByteArray,
                label: String,
            ) {
                throw IOException("Simulated 0600 chmod failure for $label")
            }
        }
        val failingStore = VpnSettingsStore(settingsDir, secretDir, failingWriter)
        val keyErr = runCatching { failingStore.setAiApiKey("sk-unit-test-123456789") }.exceptionOrNull()
        assertTrue(keyErr is IOException)
        assertFalse(failingStore.hasAiApiKey())
    }

    @Test
    fun cleansOwnOrphanTmpFilesOnStartupWithoutTouchingUnrelatedNoBackupFiles() {
        val settingsDir = tempFolder.newFolder("cleanup_settings")
        val secretDir = tempFolder.newFolder("cleanup_secrets")

        val staleSettingsTmp = File(settingsDir, ".vpn_settings.json.stale.tmp").apply { writeText("{}", Charsets.UTF_8) }
        val staleAiTmp = File(secretDir, ".ai_companion_key.secret.stale.tmp").apply { writeText("x", Charsets.UTF_8) }
        val staleTsTmp = File(secretDir, ".tailscale_auth_key.secret.stale.tmp").apply { writeText("y", Charsets.UTF_8) }
        val unrelatedSocket = File(secretDir, "vpn.ipc.sock").apply { writeText("sock", Charsets.UTF_8) }
        val unrelatedTmp = File(secretDir, ".other_component.tmp").apply { writeText("keep", Charsets.UTF_8) }

        val store = VpnSettingsStore(settingsDir, secretDir)
        assertEquals(1500, store.getSettings().mtu)

        assertFalse(staleSettingsTmp.exists())
        assertFalse(staleAiTmp.exists())
        assertFalse(staleTsTmp.exists())
        assertTrue("Must never touch vpn.ipc.sock in noBackupFilesDir", unrelatedSocket.exists())
        assertTrue("Must never touch unrelated tmp files in noBackupFilesDir", unrelatedTmp.exists())
    }
}
