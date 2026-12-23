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
}
