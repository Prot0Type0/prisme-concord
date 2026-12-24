package dev.prisme.concord

import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class PrismeVpnFsmTest {

    @After
    fun tearDown() {
        PrismeVpnService.updateState(VpnSnapshot())
    }

    @Test
    fun stopFollowedByStartPreventsStaleStopFromTearingDownNewTunnel() {
        val fsm = PrismeVpnService.LifecycleFsm()
        val firstStart = fsm.onStartRequested(startId = 1)
        assertTrue(fsm.canProceedWithStart(firstStart))

        val stopTokens = fsm.onStopRequested(startId = 2)
        assertFalse(fsm.canProceedWithStart(firstStart))
        assertTrue(fsm.canProceedWithStop(stopTokens))

        // Rapid START arrives before the older STOP acquires lifecycleMutex or finalizes.
        val secondStart = fsm.onStartRequested(startId = 3)
        assertTrue(fsm.isDesiredRunning())
        assertTrue(fsm.canProceedWithStart(secondStart))
        assertFalse(fsm.canProceedWithStop(stopTokens))
        assertFalse(fsm.canFinalizeStop(stopTokens))
        assertNull(fsm.resolveStopSelfIdIfIdle(expectedStartId = 2, expectedOpSeq = stopTokens.opSeq))
    }

    @Test
    fun revokeFollowedByStartRejectsStaleRevokeFinalization() {
        val fsm = PrismeVpnService.LifecycleFsm()
        fsm.onStartRequested(startId = 10)
        val revokeTokens = fsm.onRevoked()
        assertFalse(fsm.isDesiredRunning())
        assertTrue(fsm.canProceedWithStop(revokeTokens))

        val restartTokens = fsm.onStartRequested(startId = 11)
        assertTrue(fsm.canProceedWithStart(restartTokens))
        assertFalse(fsm.canProceedWithStop(revokeTokens))
        assertFalse(fsm.canFinalizeStop(revokeTokens))
    }

    @Test
    fun applyProfileAfterStartErrorDoesNotBlockClearingDesiredRunning() {
        val fsm = PrismeVpnService.LifecycleFsm()
        val startTokens = fsm.onStartRequested(startId = 1)

        // ACTION_APPLY_ACTIVE_PROFILE advances latestStartId to 2 without bumping startGeneration.
        assertTrue(fsm.onApplyProfileRequested(startId = 2))
        assertEquals(2, fsm.currentLatestStartId())
        assertEquals(startTokens.startGeneration, fsm.currentStartGeneration())

        // Startup fails: error cleanup must clear desiredRunning and return latestStartId (2).
        val stopSelfId = fsm.consumeStartErrorAndResolveStopSelfId(startTokens)
        assertEquals(2, stopSelfId)
        assertFalse(fsm.isDesiredRunning())
        assertFalse(fsm.canProceedWithApplyProfile())

        // If a queued applyActiveProfileLive(2) checks idle teardown, it also resolves stopSelfId=2.
        assertEquals(2, fsm.resolveStopSelfIdIfIdle(expectedStartId = 2))
    }

    @Test
    fun applyProfileAfterStopStillResolvesIdleStopSelfId() {
        val fsm = PrismeVpnService.LifecycleFsm()
        fsm.onStartRequested(startId = 1)
        val stopTokens = fsm.onStopRequested(startId = 2)

        // Trailing APPLY_ACTIVE_PROFILE arrives after STOP; should NOT run live apply.
        assertFalse(fsm.onApplyProfileRequested(startId = 3))
        // Stop finalization uses latestStartId=3 so the service and FGS are torn down cleanly.
        assertEquals(3, fsm.resolveStopSelfIdIfIdle(expectedStartId = 2, expectedOpSeq = stopTokens.opSeq))
        // Early-exit path in applyActiveProfileLive(3) also resolves stopSelfId=3.
        assertEquals(3, fsm.resolveStopSelfIdIfIdle(expectedStartId = 3))
    }

    @Test
    fun atomicUpdateModeAndReportPermissionDeniedRespectStateGuards() {
        PrismeVpnService.updateState(VpnSnapshot(state = VpnState.OFF, mode = "rule"))
        PrismeVpnService.updateMode("global")
        assertEquals(VpnState.OFF, PrismeVpnService.stateFlow.value.state)
        assertEquals("global", PrismeVpnService.stateFlow.value.mode)

        // reportPermissionDenied applies while OFF
        PrismeVpnService.reportPermissionDenied(context = null)
        assertEquals(VpnState.OFF, PrismeVpnService.stateFlow.value.state)
        assertEquals("VPN permission was denied", PrismeVpnService.stateFlow.value.error)

        // reportPermissionDenied must NOT clobber STARTING or CONNECTED
        PrismeVpnService.updateState(VpnSnapshot(state = VpnState.STARTING, error = null))
        PrismeVpnService.reportPermissionDenied(context = null)
        assertEquals(VpnState.STARTING, PrismeVpnService.stateFlow.value.state)
        assertNull(PrismeVpnService.stateFlow.value.error)

        PrismeVpnService.updateState(VpnSnapshot(state = VpnState.CONNECTED, error = null))
        PrismeVpnService.reportPermissionDenied(context = null)
        assertEquals(VpnState.CONNECTED, PrismeVpnService.stateFlow.value.state)
        assertNull(PrismeVpnService.stateFlow.value.error)
    }

    @Test
    fun filterCorePatchExcludingComposeKeysPreservesExplicitComposeOverrides() {
        val settings = VpnSettings(
            ipv6 = false,
            logLevel = "info",
            findProcessMode = "strict",
            unifiedDelay = true,
            tcpConcurrent = true,
            allowLan = false,
            mixedPort = 7890,
        )
        val basePatch = settings.toCorePatchJson()

        val composePayload = JSONObject().put(
            "patch",
            JSONArray()
                .put(JSONObject().put("op", "replace").put("path", "/ipv6").put("value", true))
                .put(JSONObject().put("op", "replace").put("path", "/log-level").put("value", "debug"))
                .put(JSONObject().put("op", "merge").put("path", "").put("value", JSONObject().put("unified-delay", false))),
        )

        val filtered = VpnIpcServer.filterCorePatchExcludingComposeKeys(basePatch, composePayload)
        assertFalse(filtered.has("ipv6"))
        assertFalse(filtered.has("logLevel"))
        assertFalse(filtered.has("unifiedDelay"))

        // Untouched keys remain intact.
        assertEquals("strict", filtered.getString("findProcessMode"))
        assertTrue(filtered.getBoolean("tcpConcurrent"))
        assertFalse(filtered.getBoolean("allowLan"))
        assertEquals(7890, filtered.getInt("mixedPort"))
        assertTrue(filtered.has("options"))
    }

    @Test
    fun localProxyPortResolutionAndVpnActiveStatesFollowFailClosedContract() {
        assertTrue(VpnIpcServer.isVpnActiveState(VpnState.CONNECTED))
        assertTrue(VpnIpcServer.isVpnActiveState(VpnState.STARTING))
        assertTrue(VpnIpcServer.isVpnActiveState(VpnState.STOPPING))
        assertFalse(VpnIpcServer.isVpnActiveState(VpnState.OFF))
        assertFalse(VpnIpcServer.isVpnActiveState(VpnState.ERROR))

        // Loopback-bound mixedPort takes precedence over HTTP port.
        val mixedGeneral = JSONObject()
            .put("mixedPort", 7890)
            .put("port", 7891)
            .put("allowLan", false)
            .put("bindAddress", "*")
        assertEquals(7890, VpnIpcServer.extractReachableLocalHttpPort(mixedGeneral))

        // Falls back to HTTP port when mixedPort == 0.
        val httpOnlyGeneral = JSONObject()
            .put("mixedPort", 0)
            .put("port", 8080)
            .put("allowLan", false)
        assertEquals(8080, VpnIpcServer.extractReachableLocalHttpPort(httpOnlyGeneral))

        // Specific non-loopback LAN bindAddress is not reachable on 127.0.0.1.
        val nonLoopbackBind = JSONObject()
            .put("mixedPort", 7890)
            .put("allowLan", true)
            .put("bindAddress", "192.168.1.50")
        assertEquals(0, VpnIpcServer.extractReachableLocalHttpPort(nonLoopbackBind))

        // Both ports zero returns 0 (triggers loopback auto-provisioning when CONNECTED).
        val zeroPorts = JSONObject()
            .put("mixedPort", 0)
            .put("port", 0)
            .put("socksPort", 7891)
            .put("allowLan", false)
        assertEquals(0, VpnIpcServer.extractReachableLocalHttpPort(zeroPorts))
    }

    @Test
    fun encodeBoundedFrameConvertsOversizedFramesWithoutSocketTeardown() {
        val hugeCtl = JSONObject()
            .put("type", "ctlReply")
            .put("id", 42L)
            .put("ok", true)
            .put("data", JSONObject().put("blob", "A".repeat(512)))

        val boundedCtlStr = VpnIpcServer.encodeBoundedFrame(hugeCtl, maxBytes = 128)
        assertNotNull(boundedCtlStr)
        val boundedCtl = JSONObject(boundedCtlStr!!)
        assertEquals("ctlReply", boundedCtl.getString("type"))
        assertEquals(42L, boundedCtl.getLong("id"))
        assertFalse(boundedCtl.getBoolean("ok"))
        assertTrue(boundedCtl.getString("error").contains("20 MiB"))

        val hugeRpc = JSONObject()
            .put("type", "rpc")
            .put("payload", """{"jsonrpc":"2.0","id":99,"result":{"data":"${"B".repeat(512)}"}}""")
        val boundedRpcStr = VpnIpcServer.encodeBoundedFrame(hugeRpc, maxBytes = 128)
        assertNotNull(boundedRpcStr)
        val boundedRpc = JSONObject(boundedRpcStr!!)
        assertEquals("rpc", boundedRpc.getString("type"))
        val innerErr = JSONObject(boundedRpc.getString("payload"))
        assertEquals(99L, innerErr.getLong("id"))
        assertEquals(-32016, innerErr.getJSONObject("error").getInt("code"))
        assertEquals("payload_too_large", innerErr.getJSONObject("error").getJSONObject("data").getString("kind"))

        val hugeRpcStrId = JSONObject()
            .put("type", "rpc")
            .put("payload", """{"jsonrpc":"2.0","id":"req-7","result":{"data":"${"C".repeat(512)}"}}""")
        val boundedStrId = JSONObject(VpnIpcServer.encodeBoundedFrame(hugeRpcStrId, maxBytes = 128)!!)
        assertEquals("req-7", JSONObject(boundedStrId.getString("payload")).getString("id"))

        // Oversized stream notification (no id) is safely dropped (returns null) without disconnecting.
        val hugeStream = JSONObject()
            .put("type", "rpc")
            .put("payload", """{"jsonrpc":"2.0","method":"$/event","params":{"data":"${"D".repeat(512)}"}}""")
        assertNull(VpnIpcServer.encodeBoundedFrame(hugeStream, maxBytes = 128))
    }

    @Test
    fun parseInstallConfigDeepLinkValidatesSchemeHostAndQueryParams() {
        val clash = MainActivity.parseInstallConfigDeepLink(
            "clash://install-config?url=https%3A%2F%2Fexample.com%2Fsub.yaml%3Ftoken%3Dabc&name=Tokyo%20Sub",
        )
        assertNotNull(clash)
        assertEquals("https://example.com/sub.yaml?token=abc", clash!!.url)
        assertEquals("Tokyo Sub", clash.name)

        val prisme = MainActivity.parseInstallConfigDeepLink(
            "PRISME://install-config?url=https%3A%2F%2Fsub.example.org%2Fprofile.yml",
        )
        assertNotNull(prisme)
        assertEquals("https://sub.example.org/profile.yml", prisme!!.url)
        assertEquals("", prisme.name)

        // Reject unsupported schemes, wrong hosts, missing URL, or control chars.
        assertNull(MainActivity.parseInstallConfigDeepLink("https://install-config?url=https://a.com"))
        assertNull(MainActivity.parseInstallConfigDeepLink("javascript://install-config?url=https://a.com"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://other-action?url=https://a.com"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?name=NoUrl"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=https%3A%2F%2Fa.com%0Abad"))
    }

    @Test
    fun buildComposeRecipeJsonAlwaysConfinesProvidersDirectory() {
        val recipe = ConcordCore.buildComposeRecipeJson(
            profilePath = "/data/user/0/dev.prisme.concord/files/profiles/p_1.yaml",
            composeInput = JSONObject()
                .put("providers", "/etc/escape")
                .put("host-effects", false)
                .put("patch", JSONArray().put(JSONObject().put("op", "replace").put("path", "/dns/ipv6").put("value", true))),
            settings = VpnSettings(tailscaleEnabled = true, tailscaleHostname = "prisme-phone"),
            tailscaleAuthKey = null,
        )
        assertEquals("providers", recipe.getString("providers"))
        assertFalse(recipe.getBoolean("host-effects"))
        assertEquals(
            "/data/user/0/dev.prisme.concord/files/profiles/p_1.yaml",
            recipe.getJSONObject("source").getString("path"),
        )
        val patches = recipe.getJSONArray("patch")
        assertEquals(2, patches.length())
        assertEquals("/dns/ipv6", patches.getJSONObject(0).getString("path"))
        assertEquals("/mesh/tailscale", patches.getJSONObject(1).getString("path"))
    }

    @Test
    fun runCatchingNonCancellationRethrowsCancellationAndCatchesOtherFailures() {
        assertEquals("ok", runCatchingNonCancellation { "ok" }.getOrNull())

        val failed = runCatchingNonCancellation<String> { throw IllegalStateException("boom") }
        assertTrue(failed.isFailure)
        assertEquals("boom", failed.exceptionOrNull()?.message)

        try {
            runCatchingNonCancellation<Unit> { throw CancellationException("cancelled") }
            fail("Expected CancellationException to propagate")
        } catch (expected: CancellationException) {
            assertEquals("cancelled", expected.message)
        }
    }

    @Test
    fun encodeBoundedFrameStrictlyExtractsOnlyTopLevelRpcResponseId() {
        // Oversized $/event containing nested "id":101 must NOT synthesize an error for RPC #101.
        val hugeEventWithNestedId = JSONObject()
            .put("type", "rpc")
            .put(
                "payload",
                """{"jsonrpc":"2.0","method":"$/event","params":{"sub":1,"data":[{"opened":[{"id":101,"host":"${"a".repeat(512)}"}]}]}}""",
            )
        assertNull(VpnIpcServer.encodeBoundedFrame(hugeEventWithNestedId, maxBytes = 128))

        // Oversized $/event where "params" (with nested id) appears BEFORE "method" is also dropped.
        val hugeEventMethodLast = JSONObject()
            .put("type", "rpc")
            .put(
                "payload",
                """{"jsonrpc":"2.0","params":{"opened":[{"id":101,"blob":"${"b".repeat(512)}"}]},"method":"$/event"}""",
            )
        assertNull(VpnIpcServer.encodeBoundedFrame(hugeEventMethodLast, maxBytes = 128))

        // Server request with BOTH top-level "method" and top-level "id" is not a response.
        assertNull(
            VpnIpcServer.extractTopLevelRpcResponseId(
                """{"jsonrpc":"2.0","id":77,"method":"host.ping","params":{}}""",
            ),
        )

        // Response where large "result" containing nested "id":101 and escaped braces appears BEFORE top-level "id":99.
        val resultFirstResponse = JSONObject()
            .put("type", "rpc")
            .put(
                "payload",
                """{"jsonrpc":"2.0","result":{"items":[{"id":101,"raw":"}\"id\":999","pad":"${"c".repeat(512)}"}]},"id":99}""",
            )
        val bounded = JSONObject(VpnIpcServer.encodeBoundedFrame(resultFirstResponse, maxBytes = 128)!!)
        val inner = JSONObject(bounded.getString("payload"))
        assertEquals(99L, inner.getLong("id"))

        // Escaped string id at top level is unescaped accurately.
        assertEquals(
            "req-\"7\"",
            VpnIpcServer.extractTopLevelRpcResponseId(
                """{"jsonrpc":"2.0","result":{"nested":{"id":123}},"id":"req-\"7\""}""",
            ),
        )
    }

    @Test
    fun localProxyResolutionRespectsEngineFaultsAutoProvisionGuardAndAuthChecks() {
        val general = JSONObject()
            .put("mixedPort", 7890)
            .put("port", 8080)
            .put("allowLan", false)
            .put("bindAddress", "*")

        // Mixed listener fault skips conflicted mixedPort 7890 and selects healthy HTTP port 8080.
        val mixedFaultState = JSONObject()
            .put("state", "running")
            .put(
                "faults",
                JSONArray().put(
                    JSONObject()
                        .put("service", "mixed")
                        .put("reason", "address_in_use")
                        .put("address", "127.0.0.1:7890"),
                ),
            )
        assertEquals(8080, VpnIpcServer.extractReachableLocalHttpPort(general, mixedFaultState))

        // Faults on both mixed and http yield 0 so auto-provisioning can allocate a clean port.
        val bothFaultState = JSONObject()
            .put("state", "running")
            .put(
                "faults",
                JSONArray()
                    .put(JSONObject().put("service", "mixed").put("reason", "address_in_use"))
                    .put(JSONObject().put("service", "http").put("reason", "address_in_use")),
            )
        assertEquals(0, VpnIpcServer.extractReachableLocalHttpPort(general, bothFaultState))

        // Non-running engine state yields 0 because listeners are not bound yet.
        val configuredState = JSONObject().put("state", "configured").put("faults", JSONArray())
        assertEquals(0, VpnIpcServer.extractReachableLocalHttpPort(general, configuredState))

        // Auto-provisioned port guard prevents allowLan=true + mixedPort=0 from exposing ephemeral port to LAN.
        val settingsAllowLanAuto = VpnSettings(allowLan = true, mixedPort = 0, logLevel = "debug")
        val (guardedKeep, clearKeep) = VpnIpcServer.applyAutoProvisionedPortGuard(
            patch = settingsAllowLanAuto.toCorePatchJson(),
            settings = settingsAllowLanAuto,
            activeAutoProvisionedPort = 41234,
            savedBindAddress = "*",
        )
        assertFalse(clearKeep)
        assertEquals("127.0.0.1", guardedKeep.getString("bindAddress"))

        // Explicit user mixedPort restores saved bindAddress and clears auto-provision tracking.
        val settingsExplicitPort = VpnSettings(allowLan = true, mixedPort = 7890)
        val (guardedRestore, clearRestore) = VpnIpcServer.applyAutoProvisionedPortGuard(
            patch = settingsExplicitPort.toCorePatchJson(),
            settings = settingsExplicitPort,
            activeAutoProvisionedPort = 41234,
            savedBindAddress = "*",
        )
        assertTrue(clearRestore)
        assertEquals("*", guardedRestore.getString("bindAddress"))
        assertEquals(7890, guardedRestore.getInt("mixedPort"))

        // Authentication detection respects skipAuthPrefixes CIDR matching for 127.0.0.1.
        val authWithoutSkip = JSONObject()
            .put("authentication", JSONArray().put("alice"))
            .put("skipAuthPrefixes", JSONArray().put("192.168.0.0/16"))
        assertTrue(VpnIpcServer.requiresLoopbackProxyAuth(authWithoutSkip))

        val authWithLoopbackSkip = JSONObject()
            .put("authentication", JSONArray().put("alice"))
            .put("skipAuthPrefixes", JSONArray().put("127.0.0.1/32"))
        assertFalse(VpnIpcServer.requiresLoopbackProxyAuth(authWithLoopbackSkip))

        val authWithLoopbackSubnet = JSONObject()
            .put("authentication", JSONArray().put("alice"))
            .put("skipAuthPrefixes", JSONArray().put("127.0.0.0/8"))
        assertFalse(VpnIpcServer.requiresLoopbackProxyAuth(authWithLoopbackSubnet))

        val noAuth = JSONObject().put("authentication", JSONArray())
        assertFalse(VpnIpcServer.requiresLoopbackProxyAuth(noAuth))
    }

    @Test
    fun parseInstallConfigDeepLinkPreservesPlusStripsBidiAndRejectsUnsafeTargets() {
        // Literal '+' and '%2B' in Base64 tokens and query flags must be preserved (never turned into space).
        val withPlus = MainActivity.parseInstallConfigDeepLink(
            "clash://install-config?url=https%3A%2F%2Fsub.example.com%2Fapi%3Ftoken%3Dabc+def%2B123%26flag%3Dclash+meta&name=Tokyo%20%E6%9D%B1%E4%BA%AC+1",
        )
        assertNotNull(withPlus)
        assertEquals("https://sub.example.com/api?token=abc+def+123&flag=clash+meta", withPlus!!.url)
        assertEquals("Tokyo 東京+1", withPlus.name)

        // BiDi spoofing control characters are stripped from display name.
        val withBidi = MainActivity.parseInstallConfigDeepLink(
            "prisme://install-config?url=https%3A%2F%2Fexample.com%2Fsub.yaml&name=Safe%E2%80%AEgnp.exe%E2%80%AC%E2%81%A6Name%E2%81%A9%E2%80%8F",
        )
        assertNotNull(withBidi)
        assertEquals("Safegnp.exeName", withBidi!!.name)

        // Reject non-HTTPS schemes, embedded credentials, SSRF / loopback / metadata targets, and bad percent escapes.
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=http%3A%2F%2Fexample.com%2Fsub.yaml"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=javascript%3Aalert(1)"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=https%3A%2F%2Fuser%3Apass%40example.com%2Fsub.yaml"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=https%3A%2F%2F169.254.169.254%2Flatest"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=https%3A%2F%2F127.0.0.1%2Fsub.yaml"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=https%3A%2F%2Flocalhost%2Fsub.yaml"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=https%3A%2F%2F192.168.1.1%2Fsub.yaml"))
        assertNull(MainActivity.parseInstallConfigDeepLink("clash://install-config?url=https%3A%2F%2F%5B%3A%3A1%5D%2Fsub.yaml"))
        assertNull(MainActivity.percentDecodeRfc3986("abc%ZZ"))
        assertNull(MainActivity.percentDecodeRfc3986("abc%2"))
    }

    @Test
    fun truncateUtf8BoundsClipboardTextWithoutSplittingSurrogates() {
        assertEquals("hello", PrismeConcordBridge.truncateUtf8("hello", 16))
        // 4-byte emoji (😀 = U+1F600): max 5 bytes must keep 1 full emoji (4 bytes), not a dangling surrogate.
        val emojis = "\uD83D\uDE00\uD83D\uDE00"
        assertEquals("\uD83D\uDE00", PrismeConcordBridge.truncateUtf8(emojis, 5))
        assertEquals("", PrismeConcordBridge.truncateUtf8(emojis, 3))
    }

    @Test
    fun startErrorAfterSupersededStartDoesNotConsumeOrClobberNewStartAndBasicProxyAuthFormatsCorrectly() {
        val fsm = PrismeVpnService.LifecycleFsm()
        val firstStart = fsm.onStartRequested(startId = 10)
        // New ACTION_START arrives before firstStart's error handler switches to Main.
        val secondStart = fsm.onStartRequested(startId = 11)

        // Atomic check inside stopServiceOnStartError must reject stale firstStart and preserve desiredRunning.
        assertNull(fsm.consumeStartErrorAndResolveStopSelfId(firstStart))
        assertTrue(fsm.isDesiredRunning())
        assertTrue(fsm.canProceedWithStart(secondStart))

        // Only the active start generation may consume its own error and transition out of desiredRunning.
        assertEquals(11, fsm.consumeStartErrorAndResolveStopSelfId(secondStart))
        assertFalse(fsm.isDesiredRunning())

        // Per-request LocalProxyEndpoint Basic auth header matches RFC 7617.
        assertEquals(
            "Basic cHJpc21lX2hvc3Q6czNjcmV0",
            VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "s3cret"),
        )
        assertEquals(LocalProxyEndpoint(0, null), LocalProxyEndpoint())
    }

    @Test
    fun connectedTunnelReuseRequiresMatchingActiveProfileAndNoInterruptedLiveApply() {
        assertTrue(
            PrismeVpnService.shouldReuseConnectedTunnel(
                currentState = VpnState.CONNECTED,
                forceRestart = false,
                runningProfileId = "p_1",
                desiredProfileId = "p_1",
                interruptedLiveApply = false,
            ),
        )
        assertFalse(
            "Mismatched activeProfileId must not reuse old tunnel",
            PrismeVpnService.shouldReuseConnectedTunnel(
                currentState = VpnState.CONNECTED,
                forceRestart = false,
                runningProfileId = "p_1",
                desiredProfileId = "p_2",
                interruptedLiveApply = false,
            ),
        )
        assertFalse(
            "Interrupted live profile apply on same ID must re-apply instead of returning early",
            PrismeVpnService.shouldReuseConnectedTunnel(
                currentState = VpnState.CONNECTED,
                forceRestart = false,
                runningProfileId = "p_1",
                desiredProfileId = "p_1",
                interruptedLiveApply = true,
            ),
        )
        assertFalse(
            PrismeVpnService.shouldReuseConnectedTunnel(
                currentState = VpnState.CONNECTED,
                forceRestart = true,
                runningProfileId = "p_1",
                desiredProfileId = "p_1",
                interruptedLiveApply = false,
            ),
        )
        assertFalse(
            PrismeVpnService.shouldReuseConnectedTunnel(
                currentState = VpnState.CONNECTED,
                forceRestart = false,
                runningProfileId = null,
                desiredProfileId = null,
                interruptedLiveApply = false,
            ),
        )
    }

    @Test
    fun stopTransitionIdleProfileSyncDetectsStoppingEditsAndStartingCancellations() {
        assertFalse(
            VpnIpcServer.shouldSyncIdleProfileAfterStop(
                prevState = VpnState.CONNECTED,
                prevActiveProfileId = "p_1",
                currentActiveProfileId = "p_1",
                deferredSyncPending = false,
            ),
        )
        assertTrue(
            "Switching profile during STOPPING must sync idle ConcordCore upon OFF",
            VpnIpcServer.shouldSyncIdleProfileAfterStop(
                prevState = VpnState.CONNECTED,
                prevActiveProfileId = "p_1",
                currentActiveProfileId = "p_2",
                deferredSyncPending = false,
            ),
        )
        assertTrue(
            "Refreshing active profile or changing settings during STOPPING must sync upon OFF",
            VpnIpcServer.shouldSyncIdleProfileAfterStop(
                prevState = VpnState.CONNECTED,
                prevActiveProfileId = "p_1",
                currentActiveProfileId = "p_1",
                deferredSyncPending = true,
            ),
        )
        assertTrue(
            "Cancelling STARTING before config.apply must still sync idle ConcordCore",
            VpnIpcServer.shouldSyncIdleProfileAfterStop(
                prevState = VpnState.STARTING,
                prevActiveProfileId = "p_1",
                currentActiveProfileId = "p_1",
                deferredSyncPending = false,
            ),
        )
    }

    @Test
    fun formatSystemDnsExcludesCustomTunDnsWhenSyncedBeforeInitialSeed() {
        val servers = listOf(
            java.net.InetAddress.getByName("10.10.0.2"),
            java.net.InetAddress.getByName("172.19.0.2"),
            java.net.InetAddress.getByName("127.0.0.1"),
            java.net.InetAddress.getByName("8.8.8.8"),
            java.net.InetAddress.getByName("2001:4860:4860::8888"),
        )
        // With activeTunDnsIp updated to custom 10.10.0.2 before seeding, 10.10.0.2 is excluded immediately.
        val filteredCustom = PrismeVpnService.formatSystemDnsSocketAddresses(servers, selfTunDnsIp = "10.10.0.2")
        val ipv6Host = java.net.InetAddress.getByName("2001:4860:4860::8888").hostAddress!!
        assertEquals(listOf("8.8.8.8:53", "[$ipv6Host]:53"), filteredCustom)

        // Contrast: if selfTunDnsIp were stale default 172.19.0.2, 10.10.0.2 would leak into initial DNS seed.
        val filteredDefault = PrismeVpnService.formatSystemDnsSocketAddresses(servers, selfTunDnsIp = "172.19.0.2")
        assertEquals(listOf("10.10.0.2:53", "8.8.8.8:53", "[$ipv6Host]:53"), filteredDefault)
    }

    @Test
    fun idleSettingsSyncActionPatchesOrReappliesWhenOffAndDefersWhenStopping() {
        val base = VpnSettings()

        // Updating testUrl / testTimeoutMs / unifiedDelay / logLevel while OFF patches idle ConcordCore directly.
        val updatedTest = base.copy(
            testUrl = "https://cp.cloudflare.com/generate_204",
            testTimeoutMs = 4000,
            unifiedDelay = false,
            logLevel = "debug",
        )
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.PATCH_CORE,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.OFF,
                coreReady = true,
                previous = base,
                updated = updatedTest,
                hasActiveProfile = true,
            ),
        )

        // Clearing testUrl or mixedPort override, or changing Tailscale config while OFF reapplies active profile.
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.REAPPLY_ACTIVE_PROFILE,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.OFF,
                coreReady = true,
                previous = base,
                updated = base.copy(testUrl = ""),
                hasActiveProfile = true,
            ),
        )
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.REAPPLY_ACTIVE_PROFILE,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.OFF,
                coreReady = true,
                previous = base.copy(mixedPort = 7890),
                updated = base.copy(mixedPort = 0),
                hasActiveProfile = true,
            ),
        )
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.REAPPLY_ACTIVE_PROFILE,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.OFF,
                coreReady = true,
                previous = base,
                updated = base.copy(tailscaleEnabled = true),
                hasActiveProfile = true,
            ),
        )

        // Changes during STOPPING are deferred until OFF transition completes.
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.DEFER_UNTIL_STOPPED,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.STOPPING,
                coreReady = true,
                previous = base,
                updated = updatedTest,
                hasActiveProfile = true,
            ),
        )

        // Non-core changes, missing profile, core not ready, or active tunnel states return NONE here.
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.NONE,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.OFF,
                coreReady = true,
                previous = base,
                updated = base.copy(autoConnect = true),
                hasActiveProfile = true,
            ),
        )
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.NONE,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.OFF,
                coreReady = true,
                previous = base,
                updated = updatedTest,
                hasActiveProfile = false,
            ),
        )
        assertEquals(
            VpnIpcServer.IdleSettingsSyncAction.NONE,
            VpnIpcServer.determineIdleSettingsSyncAction(
                vpnState = VpnState.CONNECTED,
                coreReady = true,
                previous = base,
                updated = updatedTest,
                hasActiveProfile = true,
            ),
        )
    }
}
