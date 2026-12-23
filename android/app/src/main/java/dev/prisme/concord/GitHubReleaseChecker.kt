package dev.prisme.concord

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
import java.util.Locale

/**
 * Lightweight HTTPS-only GitHub Releases update checker.
 *
 * Security invariants:
 * - Strictly connects only to `https://api.github.com/repos/<owner>/<repo>/releases/latest`.
 * - Refuses any redirect outside `https://api.github.com`.
 * - When `failClosedWhenProxyUnavailable == true` (active VPN tunnel), strictly refuses to fall
 *   back to `Proxy.NO_PROXY` if the local proxy port is unavailable or unreachable.
 * - Enforces 10s connect/read timeouts and a hard 512 KiB response ceiling.
 * - Never downloads or installs APKs; validates returned release URLs against [ExternalUrlValidator].
 */
object GitHubReleaseChecker {
    private const val API_GITHUB_HOST = "api.github.com"
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 10_000
    private const val MAX_RESPONSE_BYTES = 512 * 1024
    private const val MAX_NOTES_CHARS = 1_200
    private const val MAX_REDIRECTS = 3

    private val INCOMPATIBLE_ARCH_TOKENS = listOf(
        "x86_64",
        "x86",
        "i686",
        "armeabi",
        "armv7",
        "arm-v7",
        "arm32",
        "mips",
        "riscv",
    )

    fun checkLatestRelease(
        currentVersion: String,
        rawGithubRepo: String,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): JSONObject {
        val repo = ExternalUrlValidator.normalizeGithubRepo(rawGithubRepo)
            ?: return JSONObject()
                .put("status", "unconfigured")
                .put("currentVersion", currentVersion)
                .put("repoUrl", "")
                .put("releasesUrl", "")

        val apiUrl = "https://$API_GITHUB_HOST/repos/$repo/releases/latest"
        val (statusCode, bodyText) = fetchApiJson(
            initialUrl = apiUrl,
            currentVersion = currentVersion,
            localHttpProxyPort = localHttpProxyPort,
            failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            localProxyBasicAuth = localProxyBasicAuth,
        )
        return parseReleaseResponse(
            statusCode = statusCode,
            bodyText = bodyText,
            currentVersion = currentVersion,
            repo = repo,
        )
    }

    internal fun parseReleaseResponse(
        statusCode: Int,
        bodyText: String,
        currentVersion: String,
        repo: String,
    ): JSONObject {
        val repoUrl = "https://github.com/$repo"
        val releasesUrl = "$repoUrl/releases"

        if (statusCode == 404) {
            return JSONObject()
                .put("status", "no_release")
                .put("currentVersion", currentVersion)
                .put("repoUrl", repoUrl)
                .put("releasesUrl", releasesUrl)
        }
        if (statusCode == 403 || statusCode == 429) {
            throw IllegalStateException("GitHub API rate limit reached (HTTP $statusCode). Try again later.")
        }
        if (statusCode !in 200..299) {
            throw IllegalStateException("GitHub release check failed (HTTP $statusCode)")
        }

        val json = JSONObject(bodyText)
        val tagName = json.optNullableString("tag_name")?.trim().orEmpty()
        if (tagName.isEmpty()) {
            throw IllegalStateException("GitHub release response is missing tag_name")
        }

        val latestVersion = tagName.removePrefix("v").removePrefix("V")
        val releaseName = json.optNullableString("name")?.trim()?.ifEmpty { tagName } ?: tagName
        val publishedAt = json.optNullableString("published_at") ?: ""
        val rawNotes = json.optNullableString("body")?.trim().orEmpty()
        val notes = if (rawNotes.length > MAX_NOTES_CHARS) {
            rawNotes.take(MAX_NOTES_CHARS - 1).trimEnd() + "…"
        } else {
            rawNotes
        }

        val htmlUrl = ExternalUrlValidator.normalizeGithubUrl(json.optNullableString("html_url"))
            ?: releasesUrl

        val apkUrl = selectPreferredApkUrl(json.optJSONArray("assets"))

        val cmp = SemverComparator.compare(currentVersion, latestVersion)
        if (cmp == null) {
            val cleanCurrent = currentVersion.trim().removePrefix("v").removePrefix("V").trim()
            if (cleanCurrent.isNotEmpty() && cleanCurrent == latestVersion) {
                return JSONObject()
                    .put("status", "up_to_date")
                    .put("currentVersion", currentVersion)
                    .put("latestVersion", latestVersion)
                    .put("releaseName", releaseName)
                    .put("publishedAt", publishedAt)
                    .put("notes", notes)
                    .put("releaseUrl", htmlUrl)
                    .put("apkDownloadUrl", apkUrl ?: JSONObject.NULL)
            }
            return JSONObject()
                .put("status", "error")
                .put("currentVersion", currentVersion)
                .put("latestVersion", latestVersion)
                .put("releaseName", releaseName)
                .put("publishedAt", publishedAt)
                .put("notes", notes)
                .put("repoUrl", repoUrl)
                .put("releasesUrl", releasesUrl)
                .put("releaseUrl", htmlUrl)
                .put("apkDownloadUrl", apkUrl ?: JSONObject.NULL)
                .put("error", "Cannot compare non-SemVer release tag '$tagName' against '$currentVersion'")
        }

        val updateAvailable = cmp > 0
        return JSONObject()
            .put("status", if (updateAvailable) "update_available" else "up_to_date")
            .put("currentVersion", currentVersion)
            .put("latestVersion", latestVersion)
            .put("releaseName", releaseName)
            .put("publishedAt", publishedAt)
            .put("notes", notes)
            .put("releaseUrl", htmlUrl)
            .put("apkDownloadUrl", apkUrl ?: JSONObject.NULL)
    }

    internal fun selectPreferredApkUrl(assets: JSONArray?): String? {
        if (assets == null) return null
        var bestRank = Int.MAX_VALUE
        var bestUrl: String? = null
        for (i in 0 until assets.length()) {
            val asset = assets.optJSONObject(i) ?: continue
            val assetName = asset.optNullableString("name")?.lowercase(Locale.US) ?: continue
            if (!assetName.endsWith(".apk")) continue
            if (INCOMPATIBLE_ARCH_TOKENS.any { token -> assetName.contains(token) }) continue
            val candidateUrl = ExternalUrlValidator.normalizeGithubUrl(
                asset.optNullableString("browser_download_url"),
            ) ?: continue
            val isArm64 = assetName.contains("arm64") || assetName.contains("aarch64")
            val isDebug = assetName.contains("debug")
            val rank = when {
                isArm64 && !isDebug -> 0
                isArm64 -> 1
                assetName.contains("universal") && !isDebug -> 2
                assetName.contains("universal") -> 3
                !isDebug -> 4
                else -> 5
            }
            if (rank < bestRank) {
                bestRank = rank
                bestUrl = candidateUrl
                if (rank == 0) break
            }
        }
        return bestUrl
    }

    private class ApiHttpResponse(
        val statusCode: Int,
        val location: String?,
        private val streamProvider: () -> InputStream,
        private val closeAction: () -> Unit,
    ) : Closeable {
        fun openInputStream(): InputStream = streamProvider()
        override fun close() = closeAction()
    }

    internal fun fetchApiJson(
        initialUrl: String,
        currentVersion: String,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): Pair<Int, String> {
        if (failClosedWhenProxyUnavailable && localHttpProxyPort !in 1..65535) {
            throw IOException(
                "Local VPN proxy is unavailable while tunnel is active (refusing direct GitHub check to prevent IP leak)",
            )
        }
        val preferredProxy = if (localHttpProxyPort in 1..65535) {
            Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", localHttpProxyPort))
        } else {
            Proxy.NO_PROXY
        }
        val usingProxy = preferredProxy !== Proxy.NO_PROXY
        var currentUrl = URL(initialUrl)
        var redirects = 0
        while (redirects <= MAX_REDIRECTS) {
            validateApiGithubUrl(currentUrl)

            val verifiedAddresses = AiCompanionClient.resolveAndVerifySafeAddresses(
                host = API_GITHUB_HOST,
                usingProxy = usingProxy,
            )
            val resp = openApiResponse(
                target = currentUrl,
                currentVersion = currentVersion,
                preferredProxy = preferredProxy,
                localHttpProxyPort = localHttpProxyPort,
                localProxyBasicAuth = localProxyBasicAuth,
                initialVerifiedAddresses = verifiedAddresses,
                failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            )
            try {
                val code = resp.statusCode
                if (code in 301..308) {
                    val location = resp.location
                        ?: throw IllegalStateException("GitHub API redirect missing Location header")
                    val nextUrl = URL(currentUrl, location)
                    validateApiGithubUrl(nextUrl)
                    currentUrl = nextUrl
                    redirects++
                    continue
                }
                if (code == 404 || code !in 200..299) {
                    return code to ""
                }
                val bytes = resp.openInputStream().use { stream ->
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(8 * 1024)
                    var total = 0
                    while (true) {
                        val n = stream.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_RESPONSE_BYTES) {
                            throw IllegalStateException("GitHub API response exceeds 512 KiB limit")
                        }
                        out.write(buf, 0, n)
                    }
                    out.toByteArray()
                }
                return code to String(bytes, Charsets.UTF_8)
            } finally {
                resp.close()
            }
        }
        throw IllegalStateException("Too many GitHub API redirects")
    }

    internal fun validateApiGithubUrl(url: URL) {
        val canonicalHost = url.host?.trim()?.lowercase(Locale.US)?.trimEnd('.').orEmpty()
        if (!url.protocol.equals("https", ignoreCase = true) ||
            canonicalHost != API_GITHUB_HOST ||
            (url.port != -1 && url.port != 443) ||
            !url.userInfo.isNullOrEmpty() ||
            url.authority?.contains('@') == true
        ) {
            throw SecurityException("Refusing redirect outside https://$API_GITHUB_HOST")
        }
    }

    private fun openApiResponse(
        target: URL,
        currentVersion: String,
        preferredProxy: Proxy,
        localHttpProxyPort: Int,
        localProxyBasicAuth: String?,
        initialVerifiedAddresses: List<InetAddress>,
        failClosedWhenProxyUnavailable: Boolean = false,
    ): ApiHttpResponse {
        fun configure(proxy: Proxy, pinnedAddresses: List<InetAddress>): HttpURLConnection {
            val conn = (target.openConnection(proxy) as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
                setRequestProperty("User-Agent", "PrismeConcord/$currentVersion")
            }
            if (proxy === Proxy.NO_PROXY) {
                AiCompanionClient.pinDirectHttpsConnection(
                    conn = conn,
                    expectedHost = API_GITHUB_HOST,
                    verifiedAddresses = pinnedAddresses,
                    connectTimeoutMs = CONNECT_TIMEOUT_MS,
                )
            }
            return conn
        }

        fun openDirectFallback(ce: ConnectException): ApiHttpResponse {
            if (failClosedWhenProxyUnavailable) {
                throw IOException(
                    "Local VPN proxy refused connection while tunnel is active (refusing direct GitHub API fallback)",
                    ce,
                )
            }
            // VPN is inactive: strictly re-verify DNS with usingProxy = false before direct fallback.
            val directVerified = AiCompanionClient.resolveAndVerifySafeAddresses(
                host = API_GITHUB_HOST,
                usingProxy = false,
            )
            val directConn = configure(Proxy.NO_PROXY, directVerified)
            try {
                val code = directConn.responseCode
                return ApiHttpResponse(
                    statusCode = code,
                    location = directConn.getHeaderField("Location"),
                    streamProvider = { directConn.inputStream },
                    closeAction = { directConn.disconnect() },
                )
            } catch (t: Throwable) {
                directConn.disconnect()
                throw t
            }
        }

        val useAuthenticatedTunnel = preferredProxy !== Proxy.NO_PROXY &&
            localHttpProxyPort in 1..65535 &&
            !localProxyBasicAuth.isNullOrEmpty() &&
            target.protocol.equals("https", ignoreCase = true)

        if (useAuthenticatedTunnel) {
            val headers = linkedMapOf(
                "Accept" to "application/vnd.github+json",
                "X-GitHub-Api-Version" to "2022-11-28",
                "User-Agent" to "PrismeConcord/$currentVersion",
            )
            return try {
                val resp = AiCompanionClient.openTunneledHttpsResponse(
                    url = target,
                    method = "GET",
                    headers = headers,
                    bodyBytes = null,
                    localHttpProxyPort = localHttpProxyPort,
                    localProxyBasicAuth = localProxyBasicAuth,
                    connectTimeoutMs = CONNECT_TIMEOUT_MS,
                    readTimeoutMs = READ_TIMEOUT_MS,
                    allowGzip = true,
                )
                ApiHttpResponse(
                    statusCode = resp.statusCode,
                    location = resp.header("Location"),
                    streamProvider = { resp.bodyStream },
                    closeAction = { resp.close() },
                )
            } catch (ce: ConnectException) {
                openDirectFallback(ce)
            }
        }

        val firstConn = configure(preferredProxy, initialVerifiedAddresses)
        try {
            val code = firstConn.responseCode
            return ApiHttpResponse(
                statusCode = code,
                location = firstConn.getHeaderField("Location"),
                streamProvider = { firstConn.inputStream },
                closeAction = { firstConn.disconnect() },
            )
        } catch (ce: ConnectException) {
            firstConn.disconnect()
            if (preferredProxy === Proxy.NO_PROXY) {
                throw ce
            }
            return openDirectFallback(ce)
        } catch (ioe: IOException) {
            firstConn.disconnect()
            throw ioe
        } catch (t: Throwable) {
            firstConn.disconnect()
            throw t
        }
    }
}
