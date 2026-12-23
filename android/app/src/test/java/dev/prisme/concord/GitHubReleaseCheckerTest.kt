package dev.prisme.concord

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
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

class GitHubReleaseCheckerTest {

    @Test
    fun parsesSemverReleasesAndRejectsNonSemverFalseUpToDate() {
        val repo = "Prot0Type0/prisme-concord"
        val releaseBody = JSONObject()
            .put("tag_name", "v0.3.0")
            .put("name", "Prisme Concord v0.3.0")
            .put("published_at", "2026-12-24T00:00:00Z")
            .put("body", "Hardened Android FSM and Liquid Glass UI.")
            .put("html_url", "https://github.com/$repo/releases/tag/v0.3.0")
            .put(
                "assets",
                JSONArray().put(
                    JSONObject()
                        .put("name", "prisme-concord-v0.3.0-arm64-v8a.apk")
                        .put("browser_download_url", "https://github.com/$repo/releases/download/v0.3.0/arm64.apk"),
                ),
            )
            .toString()

        val updateRes = GitHubReleaseChecker.parseReleaseResponse(200, releaseBody, "0.2.10", repo)
        assertEquals("update_available", updateRes.getString("status"))
        assertEquals("0.3.0", updateRes.getString("latestVersion"))
        assertEquals("https://github.com/$repo/releases/download/v0.3.0/arm64.apk", updateRes.getString("apkDownloadUrl"))

        val currentRes = GitHubReleaseChecker.parseReleaseResponse(200, releaseBody, "0.3.0", repo)
        assertEquals("up_to_date", currentRes.getString("status"))

        val newerLocalRes = GitHubReleaseChecker.parseReleaseResponse(200, releaseBody, "0.4.0", repo)
        assertEquals("up_to_date", newerLocalRes.getString("status"))

        // Non-SemVer tags (e.g., nightly or prefixed non-SemVer tags) must NOT silently claim "up_to_date"!
        for (nonSemverTag in listOf("nightly", "nightly-20261224", "release-0.3.0", "canary_build")) {
            val nonSemverBody = JSONObject()
                .put("tag_name", nonSemverTag)
                .put("name", nonSemverTag)
                .put("html_url", "https://github.com/$repo/releases/tag/$nonSemverTag")
                .toString()
            val nonSemverRes = GitHubReleaseChecker.parseReleaseResponse(200, nonSemverBody, "0.3.0", repo)
            assertNotEquals("Non-SemVer tag $nonSemverTag must not falsely report up_to_date", "up_to_date", nonSemverRes.getString("status"))
            assertEquals("error", nonSemverRes.getString("status"))
            assertTrue(nonSemverRes.getString("error").contains(nonSemverTag))
        }

        // HTTP 404 -> no_release; placeholder repo -> unconfigured
        val noRelease = GitHubReleaseChecker.parseReleaseResponse(404, "", "0.3.0", repo)
        assertEquals("no_release", noRelease.getString("status"))

        val unconfigured = GitHubReleaseChecker.checkLatestRelease("0.3.0", "owner/repo")
        assertEquals("unconfigured", unconfigured.getString("status"))

        // Rate limit 403 / 429 throws clear message
        assertTrue(runCatching { GitHubReleaseChecker.parseReleaseResponse(429, "", "0.3.0", repo) }.isFailure)
    }

    @Test
    fun filtersAllNonArm64AbiTokensAndEnforcesFailClosedProxy() {
        val nonArm64Assets = JSONArray()
        for (arch in listOf("x86_64", "x86", "i686", "armeabi", "armv7", "arm-v7", "arm32", "mips", "riscv", "riscv64")) {
            nonArm64Assets.put(
                JSONObject()
                    .put("name", "prisme-concord-$arch.apk")
                    .put("browser_download_url", "https://github.com/Prot0Type0/prisme-concord/releases/download/v0.3.0/$arch.apk"),
            )
        }
        assertNull("All incompatible ABI APKs must be excluded", GitHubReleaseChecker.selectPreferredApkUrl(nonArm64Assets))

        val mixedArm64Assets = JSONArray()
            .put(
                JSONObject()
                    .put("name", "prisme-concord-v0.3.0-arm64-debug.apk")
                    .put("browser_download_url", "https://github.com/Prot0Type0/prisme-concord/releases/download/v0.3.0/prisme-concord-v0.3.0-arm64-debug.apk"),
            )
            .put(
                JSONObject()
                    .put("name", "prisme-concord-v0.3.0-arm64-release.apk")
                    .put("browser_download_url", "https://github.com/Prot0Type0/prisme-concord/releases/download/v0.3.0/prisme-concord-v0.3.0-arm64-release.apk"),
            )
        assertEquals(
            "https://github.com/Prot0Type0/prisme-concord/releases/download/v0.3.0/prisme-concord-v0.3.0-arm64-release.apk",
            GitHubReleaseChecker.selectPreferredApkUrl(mixedArm64Assets),
        )

        // Fail-Closed proxy enforcement when VPN tunnel is active
        val portZeroErr = runCatching {
            GitHubReleaseChecker.checkLatestRelease(
                currentVersion = "0.3.0",
                rawGithubRepo = "Prot0Type0/prisme-concord",
                localHttpProxyPort = 0,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue("Expected IOException when proxy port is 0 under Fail-Closed, got $portZeroErr", portZeroErr is IOException)

        val closedPort = ServerSocket(0).use { it.localPort }
        val deadProxyErr = runCatching {
            GitHubReleaseChecker.fetchApiJson(
                initialUrl = "https://api.github.com/repos/Prot0Type0/prisme-concord/releases/latest",
                currentVersion = "0.3.0",
                localHttpProxyPort = closedPort,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue(
            "Expected IOException when local proxy refuses connection under Fail-Closed, got $deadProxyErr",
            deadProxyErr is IOException,
        )

        // Redirect validation permits only https://api.github.com on default/-1 or 443 with no userinfo/@.
        GitHubReleaseChecker.validateApiGithubUrl(URL("https://api.github.com/repos/Prot0Type0/prisme-concord/releases/latest"))
        GitHubReleaseChecker.validateApiGithubUrl(URL("https://api.github.com:443/repositories/1/releases/latest"))

        for (badRedirect in listOf(
            "http://api.github.com/repos/Prot0Type0/prisme-concord/releases/latest",
            "https://api.github.com:8443/repos/Prot0Type0/prisme-concord/releases/latest",
            "https://token:x-oauth-basic@api.github.com/repos/Prot0Type0/prisme-concord/releases/latest",
            "https://@api.github.com/repos/Prot0Type0/prisme-concord/releases/latest",
            "https://evil.example.com/repos/Prot0Type0/prisme-concord/releases/latest",
        )) {
            val redirectErr = runCatching {
                GitHubReleaseChecker.validateApiGithubUrl(URL(badRedirect))
            }.exceptionOrNull()
            assertTrue(
                "Expected SecurityException for unsafe GitHub API redirect $badRedirect, got $redirectErr",
                redirectErr is SecurityException,
            )
        }
    }

    @Test
    fun checksLatestReleaseOverAuthenticatedLoopbackConnectProxyWithout407OrDns() {
        val expectedAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "gh_secret_99")
        val releasePayload = JSONObject()
            .put("tag_name", "v0.4.0")
            .put("name", "Prisme Concord v0.4.0")
            .put("html_url", "https://github.com/Prot0Type0/prisme-concord/releases/tag/v0.4.0")
            .toString()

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
            throw AssertionError("OS DNS must not run during proxied GitHub check: $host")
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
                            val bodyBytes = releasePayload.toByteArray(Charsets.UTF_8)
                            output.write(
                                ("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n")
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
                GitHubReleaseChecker.checkLatestRelease(
                    currentVersion = "0.3.0",
                    rawGithubRepo = "Prot0Type0/prisme-concord",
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
                GitHubReleaseChecker.checkLatestRelease(
                    currentVersion = "0.3.0",
                    rawGithubRepo = "Prot0Type0/prisme-concord",
                    localHttpProxyPort = proxyPort,
                    failClosedWhenProxyUnavailable = true,
                    localProxyBasicAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "wrong"),
                )
            }.exceptionOrNull()
            assertTrue("Expected IOException on 407 with wrong auth, got $wrongAuthErr", wrongAuthErr is IOException)
            assertTrue(wrongAuthErr!!.message.orEmpty().contains("Local VPN proxy CONNECT failed: HTTP 407"))

            val res = GitHubReleaseChecker.checkLatestRelease(
                currentVersion = "0.3.0",
                rawGithubRepo = "Prot0Type0/prisme-concord",
                localHttpProxyPort = proxyPort,
                failClosedWhenProxyUnavailable = true,
                localProxyBasicAuth = expectedAuth,
            )
            assertEquals("update_available", res.getString("status"))
            assertEquals("0.4.0", res.getString("latestVersion"))
            assertEquals(1, innerHeads.size)
            assertFalse(innerHeads[0].contains("Proxy-Authorization", ignoreCase = true))
            assertTrue(innerHeads[0].contains("Host: api.github.com"))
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
