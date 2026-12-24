package dev.prisme.concord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.HandshakeCompletedListener
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

class ProfileStoreTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun deleteProfileDetailedComputesWasActiveAndNextActiveIdAtomically() {
        val rootDir = tempFolder.newFolder("profiles_atomic")
        val store = ProfileStore(rootDir = rootDir, selfPackageName = "dev.prisme.concord")

        val p1 = store.saveProfile(
            name = "Primary Sub",
            yamlContent = "mode: rule\nproxies: []\n".toByteArray(Charsets.UTF_8),
            sourceType = "yaml",
        )
        val p2 = store.saveProfile(
            name = "Backup Sub",
            yamlContent = "mode: global\nproxies: []\n".toByteArray(Charsets.UTF_8),
            sourceType = "yaml",
        )
        val p3 = store.saveProfile(
            name = "Third Sub",
            yamlContent = "mode: direct\nproxies: []\n".toByteArray(Charsets.UTF_8),
            sourceType = "yaml",
        )

        assertTrue(p1.active)
        assertFalse(p2.active)
        assertFalse(p3.active)

        // Deleting an inactive profile preserves current activeId and sets wasActive = false.
        val delInactive = store.deleteProfileDetailed(p2.id)
        assertEquals(
            DeleteProfileResult(removed = true, wasActive = false, nextActiveId = p1.id),
            delInactive,
        )
        assertEquals(p1.id, store.getActiveProfile()?.first?.id)

        // Deleting the active profile promotes the next remaining profile atomically.
        val delActive = store.deleteProfileDetailed(p1.id)
        assertEquals(
            DeleteProfileResult(removed = true, wasActive = true, nextActiveId = p3.id),
            delActive,
        )
        assertEquals(p3.id, store.getActiveProfile()?.first?.id)

        // Deleting a non-existent or invalid ID returns removed = false, wasActive = false.
        val delMissing = store.deleteProfileDetailed("p_nonexistent")
        assertEquals(
            DeleteProfileResult(removed = false, wasActive = false, nextActiveId = p3.id),
            delMissing,
        )
        assertEquals(
            DeleteProfileResult(removed = false, wasActive = false, nextActiveId = null),
            store.deleteProfileDetailed("../evil"),
        )

        // Deleting the final active profile leaves nextActiveId = null and activeProfile = null.
        val delLast = store.deleteProfileDetailed(p3.id)
        assertEquals(
            DeleteProfileResult(removed = true, wasActive = true, nextActiveId = null),
            delLast,
        )
        assertNull(store.getActiveProfile())
        assertTrue(store.listProfiles().isEmpty())

        // Verify backward-compatible deleteProfile(id): Boolean and zero leftover .tmp files.
        val p4 = store.saveProfile("Temp", "mode: rule\n".toByteArray(Charsets.UTF_8), "yaml")
        assertTrue(store.deleteProfile(p4.id))
        assertFalse(store.deleteProfile(p4.id))
        assertTrue(rootDir.listFiles { f -> f.name.endsWith(".tmp") }.isNullOrEmpty())
    }

    @Test
    fun bypassPackagesExcludeSelfPackageAndPersistAtomically() {
        val rootDir = tempFolder.newFolder("profiles_bypass")
        val store = ProfileStore(rootDir = rootDir, selfPackageName = "dev.prisme.concord")

        val saved = store.setBypassPackages(
            listOf(" com.example.alpha ", "dev.prisme.concord", "com.android.chrome", "com.example.alpha", ""),
        )
        assertEquals(listOf("com.android.chrome", "com.example.alpha"), saved)
        assertEquals(saved, ProfileStore(rootDir = rootDir, selfPackageName = "dev.prisme.concord").getBypassPackages())

        val staged = File(tempFolder.newFolder("staged"), "profile_import_abcdef1234567890.tmp").apply {
            writeText("mode: rule\nrules:\n  - MATCH,DIRECT\n", Charsets.UTF_8)
        }
        val imported = store.importFromStagedFile(staged, "Staged YAML")
        assertEquals("Staged YAML", imported.name)
        assertNotNull(store.getProfileFile(imported.id))
        assertTrue(rootDir.listFiles { f -> f.name.endsWith(".tmp") }.isNullOrEmpty())
    }

    @Test
    fun enforcesSubscriptionSsrfGuardsAndFailClosedProxyWhenTunnelActive() {
        val rootDir = tempFolder.newFolder("profiles_failclosed")
        val store = ProfileStore(rootDir = rootDir)

        // Reject cleartext HTTP, embedded credentials, private IPs, IPv6 %25 Zone IDs, and special IPv6 ranges.
        for (badUrl in listOf(
            "http://sub.example.com/clash.yaml",
            "https://user:pass@sub.example.com/clash.yaml",
            "https://@sub.example.com/clash.yaml",
            "https://localhost/clash.yaml",
            "https://127.0.0.1/clash.yaml",
            "https://[::1]/clash.yaml",
            "https://[::1%250]/clash.yaml",
            "https://[fe80::1%25wlan0]/clash.yaml",
            "https://[2001:db8::1]/clash.yaml",
            "https://[2001:2::1]/clash.yaml",
            "https://[2001:0::1]/clash.yaml",
            "https://999.999.999.999/clash.yaml",
            "https://169.254.169.254/latest",
            "https://198.18.0.1/clash.yaml",
        )) {
            val rejected = runCatching { store.validateRemoteSubscriptionUrl(badUrl) }.isFailure
            assertTrue("Must reject unsafe subscription URL: $badUrl", rejected)
        }

        // 1. failClosedWhenProxyUnavailable == true with port 0 MUST fail immediately with IOException (zero leak).
        val portZeroErr = runCatching {
            store.importFromUrl(
                name = "Sub",
                rawUrl = "https://sub.example.invalid/clash.yaml",
                localHttpProxyPort = 0,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue("Expected IOException when proxy port is 0 under Fail-Closed, got $portZeroErr", portZeroErr is IOException)

        // 2. failClosedWhenProxyUnavailable == true with a dead local proxy port MUST throw IOException
        //    and NEVER fall back to Proxy.NO_PROXY!
        val closedPort = ServerSocket(0).use { it.localPort }
        val deadProxyErr = runCatching {
            store.downloadProfileBytes(
                url = URL("https://sub.example.invalid/clash.yaml"),
                localHttpProxyPort = closedPort,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue(
            "Expected IOException when local proxy refuses connection under Fail-Closed, got $deadProxyErr",
            deadProxyErr is IOException,
        )

        // 3. refreshProfile also propagates failClosedWhenProxyUnavailable == true.
        val savedRemote = store.saveProfile(
            name = "Remote Sub",
            yamlContent = "mode: rule\n".toByteArray(Charsets.UTF_8),
            sourceType = "url",
            sourceUrl = "https://sub.example.invalid/clash.yaml",
        )
        val refreshFailClosedErr = runCatching {
            store.refreshProfile(
                id = savedRemote.id,
                localHttpProxyPort = 0,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue("refreshProfile must fail-closed with IOException", refreshFailClosedErr is IOException)

        // 4. When failClosedWhenProxyUnavailable == false (VPN OFF) and local proxy refuses connection,
        //    fallback MUST re-run verifySubscriptionHostSafe(host, usingProxy = false) and reject unresolvable/unsafe hosts.
        val fallbackDnsErr = runCatching {
            store.downloadProfileBytes(
                url = URL("https://sub.unresolvable-unit-test.invalid/clash.yaml"),
                localHttpProxyPort = closedPort,
                failClosedWhenProxyUnavailable = false,
            )
        }.exceptionOrNull()
        assertTrue(
            "Direct fallback when VPN is OFF must re-verify DNS with usingProxy=false, got $fallbackDnsErr",
            fallbackDnsErr is IllegalStateException || fallbackDnsErr is SecurityException,
        )

        // 5. Legitimate domains starting with fe9/fea/feb must NOT be misclassified as fe80::/10 IPv6!
        assertEquals("feature.example.com", store.validateRemoteSubscriptionUrl("https://feature.example.com/sub.yaml").host)
        assertEquals("featherless.ai", store.validateRemoteSubscriptionUrl("https://featherless.ai/sub.yaml").host)
        assertEquals("feb.example.com", store.validateRemoteSubscriptionUrl("https://feb.example.com/sub.yaml").host)
    }

    @Test
    fun downloadsSubscriptionThroughAuthenticatedLoopbackConnectProxyWithoutLeakOrDns() {
        val rootDir = tempFolder.newFolder("profiles_authed_proxy")
        val store = ProfileStore(rootDir = rootDir)
        val expectedAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "sub_secret_42")
        val yamlPayload = "mode: rule\nproxies: []\nrules:\n  - MATCH,DIRECT\n"

        val innerHeads = CopyOnWriteArrayList<String>()
        val dnsCalls = AtomicInteger(0)

        val passthroughSslFactory = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = throw UnsupportedOperationException()
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
                object : SSLSocket() {
                    private var params = SSLParameters()
                    override fun getInputStream(): InputStream = s.getInputStream()
                    override fun getOutputStream(): OutputStream = s.getOutputStream()
                    override fun close() = s.close()
                    override fun isClosed(): Boolean = s.isClosed
                    override fun setSoTimeout(timeout: Int) { s.soTimeout = timeout }
                    override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun getEnabledCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun setEnabledCipherSuites(suites: Array<String>) {}
                    override fun getSupportedProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun getEnabledProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun setEnabledProtocols(protocols: Array<String>) {}
                    override fun getSession(): SSLSession = java.lang.reflect.Proxy.newProxyInstance(
                        SSLSession::class.java.classLoader,
                        arrayOf(SSLSession::class.java),
                    ) { _, m, _ -> if (m.name == "isValid") true else null } as SSLSession
                    override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun startHandshake() {}
                    override fun setUseClientMode(mode: Boolean) {}
                    override fun getUseClientMode(): Boolean = true
                    override fun setNeedClientAuth(need: Boolean) {}
                    override fun getNeedClientAuth(): Boolean = false
                    override fun setWantClientAuth(want: Boolean) {}
                    override fun getWantClientAuth(): Boolean = false
                    override fun setEnableSessionCreation(flag: Boolean) {}
                    override fun getEnableSessionCreation(): Boolean = true
                    override fun getSSLParameters(): SSLParameters = params
                    override fun setSSLParameters(p: SSLParameters?) { if (p != null) params = p }
                }
            override fun createSocket(host: String, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: InetAddress, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
        }

        fun readHead(input: InputStream): String {
            val out = ByteArrayOutputStream()
            var state = 0
            while (true) {
                val b = input.read()
                if (b < 0) break
                out.write(b)
                state = when (state) {
                    0 -> if (b == '\r'.code) 1 else 0
                    1 -> if (b == '\n'.code) 2 else if (b == '\r'.code) 1 else 0
                    2 -> if (b == '\r'.code) 3 else 0
                    3 -> if (b == '\n'.code) return String(out.toByteArray(), Charsets.ISO_8859_1) else if (b == '\r'.code) 1 else 0
                    else -> 0
                }
            }
            return String(out.toByteArray(), Charsets.ISO_8859_1)
        }

        val prevDns = AiCompanionClient.dnsResolver
        val prevSsl = AiCompanionClient.tunneledSslSocketFactoryProvider
        val prevVerifier = AiCompanionClient.tunneledHostnameVerifier
        AiCompanionClient.dnsResolver = { host ->
            dnsCalls.incrementAndGet()
            throw AssertionError("OS DNS must not run during proxied subscription fetch: $host")
        }
        AiCompanionClient.tunneledSslSocketFactoryProvider = { passthroughSslFactory }
        AiCompanionClient.tunneledHostnameVerifier = HostnameVerifier { _, _ -> true }

        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val proxyPort = server.localPort
        val worker = Thread {
            while (!server.isClosed) {
                val client = try { server.accept() } catch (_: Throwable) { break }
                Thread {
                    client.use { sock ->
                        runCatching {
                            val input = sock.getInputStream()
                            val output = sock.getOutputStream()
                            val connectHead = readHead(input)
                            val auth = connectHead.split("\r\n")
                                .firstOrNull { it.startsWith("Proxy-Authorization:", ignoreCase = true) }
                                ?.substringAfter(':')
                                ?.trim()
                            if (auth != expectedAuth) {
                                output.write(
                                    ("HTTP/1.1 407 Proxy Authentication Required\r\n" +
                                        "Proxy-Authenticate: Basic\r\n" +
                                        "Content-Length: 0\r\n\r\n").toByteArray(Charsets.ISO_8859_1),
                                )
                                output.flush()
                                return@runCatching
                            }
                            output.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                            output.flush()
                            val inner = readHead(input)
                            innerHeads.add(inner)
                            val bodyBytes = yamlPayload.toByteArray(Charsets.UTF_8)
                            output.write(
                                ("HTTP/1.1 200 OK\r\nContent-Type: text/yaml\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n")
                                    .toByteArray(Charsets.ISO_8859_1),
                            )
                            output.write(bodyBytes)
                            output.flush()
                        }
                    }
                }.apply { isDaemon = true; start() }
            }
        }.apply { isDaemon = true; start() }

        try {
            // Without proxy auth -> rejected with 407 (OpenJDK returns HTTP 407 status; Android throws IOException)
            val noAuthErr = runCatching {
                store.downloadProfileBytes(
                    url = URL("https://feature.example.invalid/sub.yaml"),
                    localHttpProxyPort = proxyPort,
                    failClosedWhenProxyUnavailable = true,
                    localProxyBasicAuth = null,
                )
            }.exceptionOrNull()
            assertTrue(
                "Expected 407 failure without auth, got $noAuthErr",
                noAuthErr is IOException || noAuthErr?.message.orEmpty().contains("407"),
            )

            // Wrong Basic auth -> LoopbackConnectProxySslSocketFactory throws explicit 407 IOException
            val wrongAuthErr = runCatching {
                store.downloadProfileBytes(
                    url = URL("https://feature.example.invalid/sub.yaml"),
                    localHttpProxyPort = proxyPort,
                    failClosedWhenProxyUnavailable = true,
                    localProxyBasicAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "wrong"),
                )
            }.exceptionOrNull()
            assertTrue("Expected IOException on 407 with wrong auth, got $wrongAuthErr", wrongAuthErr is IOException)
            assertTrue(wrongAuthErr!!.message.orEmpty().contains("Local VPN proxy CONNECT failed: HTTP 407"))

            // With Basic auth -> succeeds and strips Proxy-Authorization from inner request
            val meta = store.importFromUrl(
                name = "Authed Sub",
                rawUrl = "https://feature.example.invalid/sub.yaml",
                localHttpProxyPort = proxyPort,
                failClosedWhenProxyUnavailable = true,
                localProxyBasicAuth = expectedAuth,
            )
            assertEquals("Authed Sub", meta.name)
            assertEquals(yamlPayload, store.getProfileFile(meta.id)!!.readText(Charsets.UTF_8))
            assertEquals(1, innerHeads.size)
            assertFalse(innerHeads[0].contains("Proxy-Authorization", ignoreCase = true))
            assertTrue(innerHeads[0].contains("Host: feature.example.invalid"))
            assertEquals(0, dnsCalls.get())
        } finally {
            AiCompanionClient.dnsResolver = prevDns
            AiCompanionClient.tunneledSslSocketFactoryProvider = prevSsl
            AiCompanionClient.tunneledHostnameVerifier = prevVerifier
            runCatching { server.close() }
            worker.interrupt()
        }
    }

    @Test
    fun parsesSubscriptionUserinfoAndProfileUpdateIntervalSafely() {
        val full = ProfileStore.parseSubscriptionUserinfo(
            "upload=123456; download=654321; total=10737418240; expire=1735689600",
        )
        assertEquals(123456L, full.upload)
        assertEquals(654321L, full.download)
        assertEquals(10737418240L, full.total)
        assertEquals(1735689600L, full.expire)

        // Zero values are valid non-negative Longs; case-insensitive keys & whitespace tolerated.
        val zeroed = ProfileStore.parseSubscriptionUserinfo(
            " UPLOAD = 0 ; Download = 0 ; TOTAL = 0 ; Expire = 0 ; unknown = 42 ; ",
        )
        assertEquals(0L, zeroed.upload)
        assertEquals(0L, zeroed.download)
        assertEquals(0L, zeroed.total)
        assertEquals(0L, zeroed.expire)

        // Malformed, negative, signed, fractional, and overflowing tokens are safely ignored while valid fields survive.
        val mixed = ProfileStore.parseSubscriptionUserinfo(
            "upload=-10; download=abc; total=999999999999999999999999999; expire=1767225600; broken; =5",
        )
        assertNull(mixed.upload)
        assertNull(mixed.download)
        assertNull(mixed.total)
        assertEquals(1767225600L, mixed.expire)

        val plusAndDecimal = ProfileStore.parseSubscriptionUserinfo("upload=+50; download=12.5; total=2048")
        assertNull(plusAndDecimal.upload)
        assertNull(plusAndDecimal.download)
        assertEquals(2048L, plusAndDecimal.total)

        val empty = ProfileStore.parseSubscriptionUserinfo(null)
        assertNull(empty.upload)
        assertNull(empty.download)
        assertNull(empty.total)
        assertNull(empty.expire)

        // Profile-Update-Interval: strictly positive integer hours in 1..8760.
        assertEquals(1, ProfileStore.parseProfileUpdateIntervalHours("1"))
        assertEquals(24, ProfileStore.parseProfileUpdateIntervalHours(" 24 "))
        assertEquals(8760, ProfileStore.parseProfileUpdateIntervalHours("8760"))
        assertNull(ProfileStore.parseProfileUpdateIntervalHours("0"))
        assertNull(ProfileStore.parseProfileUpdateIntervalHours("-12"))
        assertNull(ProfileStore.parseProfileUpdateIntervalHours("8761"))
        assertNull(ProfileStore.parseProfileUpdateIntervalHours("24h"))
        assertNull(ProfileStore.parseProfileUpdateIntervalHours("12.5"))
        assertNull(ProfileStore.parseProfileUpdateIntervalHours(""))
        assertNull(ProfileStore.parseProfileUpdateIntervalHours(null))
    }

    @Test
    fun parsesAndSanitizesContentDispositionFilenamesAgainstTraversalBidiAndControlChars() {
        // Basic quoted and unquoted filenames, stripping .yaml/.yml while preserving version dots.
        assertEquals("Tokyo-VIP", ProfileStore.parseContentDispositionFilename("attachment; filename=\"Tokyo-VIP.yaml\""))
        assertEquals("SimpleSub", ProfileStore.parseContentDispositionFilename("attachment; filename=SimpleSub.yml"))
        assertEquals("Prisme v2.1", ProfileStore.parseContentDispositionFilename("attachment; filename=\"Prisme v2.1\""))
        assertEquals("Sub; VIP \"1\"", ProfileStore.parseContentDispositionFilename("attachment; filename=\"Sub; VIP \\\"1\\\".yaml\""))

        // RFC 5987 filename*= UTF-8 percent-decoding takes precedence over filename= and preserves literal '+'.
        assertEquals(
            "東京 Pro+1",
            ProfileStore.parseContentDispositionFilename(
                "attachment; filename=\"fallback.yaml\"; filename*=UTF-8''%E6%9D%B1%E4%BA%AC%20Pro%2B1.yaml",
            ),
        )
        assertEquals(
            "Cloud Node",
            ProfileStore.parseContentDispositionFilename(
                "attachment; filename*=utf-8'en'Cloud%20Node",
            ),
        )

        // Malformed or unsupported charset in filename*= cleanly falls back to filename=.
        assertEquals(
            "SafeFallback",
            ProfileStore.parseContentDispositionFilename(
                "attachment; filename=\"SafeFallback.yaml\"; filename*=UTF-8''bad%ZZescape",
            ),
        )
        assertEquals(
            "SafeFallback",
            ProfileStore.parseContentDispositionFilename(
                "attachment; filename=\"SafeFallback.yaml\"; filename*=ISO-8859-1''caf%E9.yaml",
            ),
        )

        // Path traversal (Unix, Windows, and percent-encoded in RFC 5987) strips directory prefixes safely.
        val unixTraversal = ProfileStore.parseContentDispositionFilename("attachment; filename=\"../../etc/passwd\"")
        assertEquals("passwd", unixTraversal)
        assertFalse(unixTraversal!!.contains('/'))
        assertFalse(unixTraversal.contains(".."))

        val winTraversal = ProfileStore.parseContentDispositionFilename("attachment; filename=\"..\\..\\Users\\evil\\MySub.yaml\"")
        assertEquals("MySub", winTraversal)
        assertFalse(winTraversal!!.contains('\\'))

        val encodedTraversal = ProfileStore.parseContentDispositionFilename(
            "attachment; filename*=UTF-8''..%2F..%2Fsecret%2FTokyo.yaml",
        )
        assertEquals("Tokyo", encodedTraversal)

        // Pure traversal / dot-only / empty filenames return null so caller falls back to parsed.host.
        assertNull(ProfileStore.parseContentDispositionFilename("attachment; filename=\"../../..\""))
        assertNull(ProfileStore.parseContentDispositionFilename("attachment; filename*=UTF-8''..%2F..%2F"))
        assertNull(ProfileStore.parseContentDispositionFilename("attachment; filename=\".\""))
        assertNull(ProfileStore.parseContentDispositionFilename("attachment; filename=\"..\""))
        assertNull(ProfileStore.parseContentDispositionFilename("attachment; filename=\".yaml\""))
        assertNull(ProfileStore.parseContentDispositionFilename("attachment; filename=\"   \""))
        assertNull(ProfileStore.parseContentDispositionFilename("inline"))

        // BiDi override (RLO U+202E / LRI U+2066 / ALM U+061C) and ISO control chars (\r, \n, NUL) are stripped.
        assertEquals(
            "safe_name",
            ProfileStore.parseContentDispositionFilename(
                "attachment; filename=\"safe\u202E_\u2066\u061C\u0000\r\nname.yaml\"",
            ),
        )
        assertEquals(
            "bidi_decoded",
            ProfileStore.parseContentDispositionFilename(
                "attachment; filename*=UTF-8''bidi%E2%80%AE_decoded%00%0D%0A.yaml",
            ),
        )

        // Names longer than 80 characters are truncated cleanly without splitting UTF-16 surrogate pairs.
        val longName = "A".repeat(120)
        assertEquals("A".repeat(80), ProfileStore.parseContentDispositionFilename("attachment; filename=\"$longName.yaml\""))
        val surrogateBoundary = "B".repeat(79) + "\uD83D\uDE80" + "tail" // rocket emoji at index 79..80
        val truncated = ProfileStore.parseContentDispositionFilename("attachment; filename=\"$surrogateBoundary\"")!!
        assertEquals(79, truncated.length)
        assertFalse(Character.isHighSurrogate(truncated.last()))
    }

    @Test
    fun persistsRefreshesAndClearsSubscriptionMetadataAndHandlesLegacyIndexJson() {
        val rootDir = tempFolder.newFolder("profiles_sub_meta")
        val store = ProfileStore(rootDir = rootDir)

        // 1. Legacy index.json without subscription metadata fields deserializes cleanly and omits absent keys in JSON.
        val legacy = store.saveProfile(
            name = "Legacy Local",
            yamlContent = "mode: rule\nproxies: []\n".toByteArray(Charsets.UTF_8),
            sourceType = "yaml",
        )
        assertNull(legacy.subscriptionUpload)
        assertNull(legacy.subscriptionDownload)
        assertNull(legacy.subscriptionTotal)
        assertNull(legacy.subscriptionExpire)
        assertNull(legacy.updateIntervalHours)
        val legacyJson = legacy.toJson()
        assertFalse(legacyJson.has("subscriptionUpload"))
        assertFalse(legacyJson.has("subscriptionDownload"))
        assertFalse(legacyJson.has("subscriptionTotal"))
        assertFalse(legacyJson.has("subscriptionExpire"))
        assertFalse(legacyJson.has("updateIntervalHours"))

        // 2. End-to-end subscription fetch via authenticated loopback proxy capturing case-insensitive
        //    Subscription-Userinfo, Profile-Update-Interval, and Content-Disposition headers, plus refresh & clear.
        val expectedAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "meta_secret_99")
        val yamlPayload = "mode: rule\nproxies: []\nrules:\n  - MATCH,DIRECT\n"
        val requestCounter = AtomicInteger(0)

        val passthroughSslFactory = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = throw UnsupportedOperationException()
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
                object : SSLSocket() {
                    private var params = SSLParameters()
                    override fun getInputStream(): InputStream = s.getInputStream()
                    override fun getOutputStream(): OutputStream = s.getOutputStream()
                    override fun close() = s.close()
                    override fun isClosed(): Boolean = s.isClosed
                    override fun setSoTimeout(timeout: Int) { s.soTimeout = timeout }
                    override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun getEnabledCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun setEnabledCipherSuites(suites: Array<String>) {}
                    override fun getSupportedProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun getEnabledProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun setEnabledProtocols(protocols: Array<String>) {}
                    override fun getSession(): SSLSession = java.lang.reflect.Proxy.newProxyInstance(
                        SSLSession::class.java.classLoader,
                        arrayOf(SSLSession::class.java),
                    ) { _, m, _ -> if (m.name == "isValid") true else null } as SSLSession
                    override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun startHandshake() {}
                    override fun setUseClientMode(mode: Boolean) {}
                    override fun getUseClientMode(): Boolean = true
                    override fun setNeedClientAuth(need: Boolean) {}
                    override fun getNeedClientAuth(): Boolean = false
                    override fun setWantClientAuth(want: Boolean) {}
                    override fun getWantClientAuth(): Boolean = false
                    override fun setEnableSessionCreation(flag: Boolean) {}
                    override fun getEnableSessionCreation(): Boolean = true
                    override fun getSSLParameters(): SSLParameters = params
                    override fun setSSLParameters(p: SSLParameters?) { if (p != null) params = p }
                }
            override fun createSocket(host: String, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: InetAddress, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
        }

        fun readHead(input: InputStream): String {
            val out = ByteArrayOutputStream()
            var state = 0
            while (true) {
                val b = input.read()
                if (b < 0) break
                out.write(b)
                state = when (state) {
                    0 -> if (b == '\r'.code) 1 else 0
                    1 -> if (b == '\n'.code) 2 else if (b == '\r'.code) 1 else 0
                    2 -> if (b == '\r'.code) 3 else 0
                    3 -> if (b == '\n'.code) return String(out.toByteArray(), Charsets.ISO_8859_1) else if (b == '\r'.code) 1 else 0
                    else -> 0
                }
            }
            return String(out.toByteArray(), Charsets.ISO_8859_1)
        }

        val prevSsl = AiCompanionClient.tunneledSslSocketFactoryProvider
        val prevVerifier = AiCompanionClient.tunneledHostnameVerifier
        AiCompanionClient.tunneledSslSocketFactoryProvider = { passthroughSslFactory }
        AiCompanionClient.tunneledHostnameVerifier = HostnameVerifier { _, _ -> true }

        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val proxyPort = server.localPort
        val worker = Thread {
            while (!server.isClosed) {
                val client = try { server.accept() } catch (_: Throwable) { break }
                Thread {
                    client.use { sock ->
                        runCatching {
                            val input = sock.getInputStream()
                            val output = sock.getOutputStream()
                            readHead(input) // CONNECT
                            output.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                            output.flush()
                            readHead(input) // inner GET
                            val reqNo = requestCounter.incrementAndGet()
                            val extraHeaders = when (reqNo) {
                                1 -> "subscription-userinfo: upload=100; download=250; total=1000; expire=1799999999\r\n" +
                                    "profile-update-interval: 12\r\n" +
                                    "content-disposition: attachment; filename*=UTF-8''%E6%9D%B1%E4%BA%AC%20VIP.yaml\r\n"
                                2 -> "SUBSCRIPTION-USERINFO: upload=300; download=500; total=2000; expire=1800000000\r\n" +
                                    "PROFILE-UPDATE-INTERVAL: 24\r\n"
                                else -> "" // 3rd request omits headers -> must clear previous metadata
                            }
                            val bodyBytes = yamlPayload.toByteArray(Charsets.UTF_8)
                            output.write(
                                ("HTTP/1.1 200 OK\r\nContent-Type: text/yaml\r\n" +
                                    extraHeaders +
                                    "Content-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n")
                                    .toByteArray(Charsets.ISO_8859_1),
                            )
                            output.write(bodyBytes)
                            output.flush()
                        }
                    }
                }.apply { isDaemon = true; start() }
            }
        }.apply { isDaemon = true; start() }

        try {
            // Request 1: blank caller name uses sanitized RFC 5987 Content-Disposition filename instead of host.
            val imported = store.importFromUrl(
                name = "   ",
                rawUrl = "https://sub.example.invalid/profile.yaml",
                localHttpProxyPort = proxyPort,
                failClosedWhenProxyUnavailable = true,
                localProxyBasicAuth = expectedAuth,
            )
            assertEquals("東京 VIP", imported.name)
            assertEquals(100L, imported.subscriptionUpload)
            assertEquals(250L, imported.subscriptionDownload)
            assertEquals(1000L, imported.subscriptionTotal)
            assertEquals(1799999999L, imported.subscriptionExpire)
            assertEquals(12, imported.updateIntervalHours)

            // Verify persistence across a fresh ProfileStore reading index.json from disk and camelCase JSON output.
            val reloaded = ProfileStore(rootDir = rootDir).listProfiles().first { it.id == imported.id }
            assertEquals(imported.subscriptionUpload, reloaded.subscriptionUpload)
            assertEquals(imported.subscriptionDownload, reloaded.subscriptionDownload)
            assertEquals(imported.subscriptionTotal, reloaded.subscriptionTotal)
            assertEquals(imported.subscriptionExpire, reloaded.subscriptionExpire)
            assertEquals(imported.updateIntervalHours, reloaded.updateIntervalHours)
            val json = reloaded.toJson()
            assertEquals(100L, json.getLong("subscriptionUpload"))
            assertEquals(250L, json.getLong("subscriptionDownload"))
            assertEquals(1000L, json.getLong("subscriptionTotal"))
            assertEquals(1799999999L, json.getLong("subscriptionExpire"))
            assertEquals(12, json.getInt("updateIntervalHours"))

            // Request 2: refreshProfile updates metadata while preserving existing profile name.
            val refreshed = store.refreshProfile(
                id = imported.id,
                localHttpProxyPort = proxyPort,
                failClosedWhenProxyUnavailable = true,
                localProxyBasicAuth = expectedAuth,
            )
            assertEquals("東京 VIP", refreshed.name)
            assertEquals(300L, refreshed.subscriptionUpload)
            assertEquals(500L, refreshed.subscriptionDownload)
            assertEquals(2000L, refreshed.subscriptionTotal)
            assertEquals(1800000000L, refreshed.subscriptionExpire)
            assertEquals(24, refreshed.updateIntervalHours)

            // Request 3: refreshProfile cleanly clears metadata when server no longer sends headers.
            val cleared = store.refreshProfile(
                id = imported.id,
                localHttpProxyPort = proxyPort,
                failClosedWhenProxyUnavailable = true,
                localProxyBasicAuth = expectedAuth,
            )
            assertEquals("東京 VIP", cleared.name)
            assertNull(cleared.subscriptionUpload)
            assertNull(cleared.subscriptionDownload)
            assertNull(cleared.subscriptionTotal)
            assertNull(cleared.subscriptionExpire)
            assertNull(cleared.updateIntervalHours)
            val clearedReloaded = ProfileStore(rootDir = rootDir).listProfiles().first { it.id == imported.id }
            assertNull(clearedReloaded.subscriptionTotal)
            assertNull(clearedReloaded.updateIntervalHours)
            assertFalse(clearedReloaded.toJson().has("subscriptionTotal"))
            assertFalse(clearedReloaded.toJson().has("updateIntervalHours"))
        } finally {
            AiCompanionClient.tunneledSslSocketFactoryProvider = prevSsl
            AiCompanionClient.tunneledHostnameVerifier = prevVerifier
            runCatching { server.close() }
            worker.interrupt()
        }
    }

    @Test
    fun saveProfileRollsBackYamlOnIndexWriteFailureAndCleansOrphanTmpFilesOnStartup() {
        val rootDir = tempFolder.newFolder("profiles_rollback_and_tmp")
        var failIndexWrite = false
        val store = ProfileStore(
            rootDir = rootDir,
            indexWriteInterceptor = {
                if (failIndexWrite) throw IOException("Simulated ENOSPC while writing index.json")
            },
        )

        val initial = store.saveProfile(
            name = "Original",
            yamlContent = "mode: rule\n# v1\n".toByteArray(Charsets.UTF_8),
            sourceType = "yaml",
        )
        val initialFile = store.getProfileFile(initial.id)!!
        assertEquals("mode: rule\n# v1\n", initialFile.readText(Charsets.UTF_8))

        // 1. Failing index.json write during NEW profile save must delete the newly written orphan YAML.
        failIndexWrite = true
        val newErr = runCatching {
            store.saveProfile(
                name = "Orphan Candidate",
                yamlContent = "mode: global\n# orphan\n".toByteArray(Charsets.UTF_8),
                sourceType = "yaml",
            )
        }.exceptionOrNull()
        assertTrue("Expected IOException on index write failure, got $newErr", newErr is IOException)
        val yamlFilesAfterNewFail = rootDir.listFiles { f -> f.name.endsWith(".yaml") }!!.map { it.name }
        assertEquals(listOf("${initial.id}.yaml"), yamlFilesAfterNewFail)
        assertTrue(rootDir.listFiles { f -> f.name.endsWith(".tmp") }.isNullOrEmpty())

        // 2. Failing index.json write during EXISTING profile update must restore previous YAML content.
        val updateErr = runCatching {
            store.saveProfile(
                name = "Updated Name",
                yamlContent = "mode: direct\n# v2-corrupt\n".toByteArray(Charsets.UTF_8),
                sourceType = "yaml",
                existingId = initial.id,
                requireExisting = true,
            )
        }.exceptionOrNull()
        assertTrue("Expected IOException on update index write failure, got $updateErr", updateErr is IOException)
        assertEquals("mode: rule\n# v1\n", initialFile.readText(Charsets.UTF_8))
        assertEquals("Original", store.listProfiles().single().name)
        assertTrue(rootDir.listFiles { f -> f.name.endsWith(".tmp") }.isNullOrEmpty())

        // 3. Startup cleans orphan .*.tmp files and recovers a missing indexed YAML from its .bak.tmp backup.
        val orphanTmp = File(rootDir, ".index.json.deadbeef.tmp").apply { writeText("stale", Charsets.UTF_8) }
        val crashedBak = File(rootDir, ".${initial.id}.yaml.crash123.bak.tmp")
        assertTrue(initialFile.renameTo(crashedBak))
        assertFalse(initialFile.exists())

        val recoveredStore = ProfileStore(rootDir = rootDir)
        assertFalse("Orphan .*.tmp must be deleted on startup", orphanTmp.exists())
        assertFalse("Recovered .bak.tmp must be moved back into place", crashedBak.exists())
        assertTrue("Indexed YAML must be recovered from .bak.tmp", initialFile.isFile)
        assertEquals("mode: rule\n# v1\n", initialFile.readText(Charsets.UTF_8))
        assertEquals(1, recoveredStore.listProfiles().size)
    }

    @Test
    fun refreshProfileSerializesConcurrentRefreshesForSameProfileId() {
        val rootDir = tempFolder.newFolder("profiles_refresh_serial")
        val store = ProfileStore(rootDir = rootDir)
        val expectedAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "serial_secret_77")
        val profile = store.saveProfile(
            name = "Serial Sub",
            yamlContent = "mode: rule\n# v0\n".toByteArray(Charsets.UTF_8),
            sourceType = "url",
            sourceUrl = "https://sub.example.invalid/serial.yaml",
        )

        val requestSeq = AtomicInteger(0)
        val inFlight = AtomicInteger(0)
        val maxConcurrent = AtomicInteger(0)

        val passthroughSslFactory = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = throw UnsupportedOperationException()
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
                object : SSLSocket() {
                    private var params = SSLParameters()
                    override fun getInputStream(): InputStream = s.getInputStream()
                    override fun getOutputStream(): OutputStream = s.getOutputStream()
                    override fun close() = s.close()
                    override fun isClosed(): Boolean = s.isClosed
                    override fun setSoTimeout(timeout: Int) { s.soTimeout = timeout }
                    override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun getEnabledCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun setEnabledCipherSuites(suites: Array<String>) {}
                    override fun getSupportedProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun getEnabledProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun setEnabledProtocols(protocols: Array<String>) {}
                    override fun getSession(): SSLSession = java.lang.reflect.Proxy.newProxyInstance(
                        SSLSession::class.java.classLoader,
                        arrayOf(SSLSession::class.java),
                    ) { _, m, _ -> if (m.name == "isValid") true else null } as SSLSession
                    override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun startHandshake() {}
                    override fun setUseClientMode(mode: Boolean) {}
                    override fun getUseClientMode(): Boolean = true
                    override fun setNeedClientAuth(need: Boolean) {}
                    override fun getNeedClientAuth(): Boolean = false
                    override fun setWantClientAuth(want: Boolean) {}
                    override fun getWantClientAuth(): Boolean = false
                    override fun setEnableSessionCreation(flag: Boolean) {}
                    override fun getEnableSessionCreation(): Boolean = true
                    override fun getSSLParameters(): SSLParameters = params
                    override fun setSSLParameters(p: SSLParameters?) { if (p != null) params = p }
                }
            override fun createSocket(host: String, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: InetAddress, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
        }

        fun readHead(input: InputStream): String {
            val out = ByteArrayOutputStream()
            var state = 0
            while (true) {
                val b = input.read()
                if (b < 0) break
                out.write(b)
                state = when (state) {
                    0 -> if (b == '\r'.code) 1 else 0
                    1 -> if (b == '\n'.code) 2 else if (b == '\r'.code) 1 else 0
                    2 -> if (b == '\r'.code) 3 else 0
                    3 -> if (b == '\n'.code) return String(out.toByteArray(), Charsets.ISO_8859_1) else if (b == '\r'.code) 1 else 0
                    else -> 0
                }
            }
            return String(out.toByteArray(), Charsets.ISO_8859_1)
        }

        val prevSsl = AiCompanionClient.tunneledSslSocketFactoryProvider
        val prevVerifier = AiCompanionClient.tunneledHostnameVerifier
        AiCompanionClient.tunneledSslSocketFactoryProvider = { passthroughSslFactory }
        AiCompanionClient.tunneledHostnameVerifier = HostnameVerifier { _, _ -> true }

        val firstEntered = java.util.concurrent.CountDownLatch(1)
        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val proxyPort = server.localPort
        val worker = Thread {
            while (!server.isClosed) {
                val client = try { server.accept() } catch (_: Throwable) { break }
                Thread {
                    client.use { sock ->
                        runCatching {
                            val input = sock.getInputStream()
                            val output = sock.getOutputStream()
                            readHead(input) // CONNECT
                            output.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                            output.flush()
                            readHead(input) // GET
                            val cur = inFlight.incrementAndGet()
                            maxConcurrent.updateAndGet { prev -> maxOf(prev, cur) }
                            try {
                                val seq = requestSeq.incrementAndGet()
                                if (seq == 1) {
                                    firstEntered.countDown()
                                    Thread.sleep(200L)
                                }
                                val bodyBytes = "mode: rule\n# v$seq\n".toByteArray(Charsets.UTF_8)
                                output.write(
                                    ("HTTP/1.1 200 OK\r\nContent-Type: text/yaml\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n")
                                        .toByteArray(Charsets.ISO_8859_1),
                                )
                                output.write(bodyBytes)
                                output.flush()
                            } finally {
                                inFlight.decrementAndGet()
                            }
                        }
                    }
                }.apply { isDaemon = true; start() }
            }
        }.apply { isDaemon = true; start() }

        try {
            val errors = CopyOnWriteArrayList<Throwable>()
            val t1 = Thread {
                runCatching {
                    store.refreshProfile(
                        id = profile.id,
                        localHttpProxyPort = proxyPort,
                        failClosedWhenProxyUnavailable = true,
                        localProxyBasicAuth = expectedAuth,
                    )
                }.onFailure { errors.add(it) }
            }
            val t2 = Thread {
                firstEntered.await()
                runCatching {
                    store.refreshProfile(
                        id = profile.id,
                        localHttpProxyPort = proxyPort,
                        failClosedWhenProxyUnavailable = true,
                        localProxyBasicAuth = expectedAuth,
                    )
                }.onFailure { errors.add(it) }
            }
            t1.start()
            t2.start()
            t1.join(10_000L)
            t2.join(10_000L)

            assertTrue("Unexpected refresh errors: $errors", errors.isEmpty())
            assertEquals("Same-ID refreshes must never overlap", 1, maxConcurrent.get())
            assertEquals(2, requestSeq.get())
            assertEquals("mode: rule\n# v2\n", store.getProfileFile(profile.id)!!.readText(Charsets.UTF_8))
        } finally {
            AiCompanionClient.tunneledSslSocketFactoryProvider = prevSsl
            AiCompanionClient.tunneledHostnameVerifier = prevVerifier
            runCatching { server.close() }
            worker.interrupt()
        }
    }
}
