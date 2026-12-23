package dev.prisme.concord

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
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
 * - Enforces 10s connect/read timeouts and a hard 512 KiB response ceiling.
 * - Never downloads or installs APKs; validates returned release URLs against [ExternalUrlValidator].
 */
object GitHubReleaseChecker {
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 10_000
    private const val MAX_RESPONSE_BYTES = 512 * 1024
    private const val MAX_NOTES_CHARS = 1_200
    private const val MAX_REDIRECTS = 3

    private val INCOMPATIBLE_ARCH_TOKENS = listOf("x86_64", "x86", "armeabi", "mips")

    fun checkLatestRelease(
        currentVersion: String,
        rawGithubRepo: String,
        localHttpProxyPort: Int = 0,
    ): JSONObject {
        val repo = ExternalUrlValidator.normalizeGithubRepo(rawGithubRepo)
            ?: return JSONObject()
                .put("status", "unconfigured")
                .put("currentVersion", currentVersion)
                .put("repoUrl", "")
                .put("releasesUrl", "")

        val repoUrl = "https://github.com/$repo"
        val releasesUrl = "$repoUrl/releases"
        val apiUrl = "https://api.github.com/repos/$repo/releases/latest"

        val (statusCode, bodyText) = fetchApiJson(apiUrl, currentVersion, localHttpProxyPort)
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

        val updateAvailable = SemverComparator.isUpdateAvailable(currentVersion, latestVersion)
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
            val rank = when {
                assetName.contains("arm64") || assetName.contains("aarch64") -> 0
                assetName.contains("universal") -> 1
                else -> 2
            }
            if (rank < bestRank) {
                bestRank = rank
                bestUrl = candidateUrl
                if (rank == 0) break
            }
        }
        return bestUrl
    }

    private fun fetchApiJson(
        initialUrl: String,
        currentVersion: String,
        localHttpProxyPort: Int = 0,
    ): Pair<Int, String> {
        val preferredProxy = if (localHttpProxyPort in 1..65535) {
            Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", localHttpProxyPort))
        } else {
            Proxy.NO_PROXY
        }
        var currentUrl = URL(initialUrl)
        var redirects = 0
        while (redirects <= MAX_REDIRECTS) {
            if (!currentUrl.protocol.equals("https", ignoreCase = true) ||
                !currentUrl.host.equals("api.github.com", ignoreCase = true)
            ) {
                throw SecurityException("Refusing redirect outside https://api.github.com")
            }

            val (conn, code) = openApiConnection(currentUrl, currentVersion, preferredProxy)
            try {
                if (code in 301..308) {
                    val location = conn.getHeaderField("Location")
                        ?: throw IllegalStateException("GitHub API redirect missing Location header")
                    val nextUrl = URL(currentUrl, location)
                    if (!nextUrl.protocol.equals("https", ignoreCase = true) ||
                        !nextUrl.host.equals("api.github.com", ignoreCase = true)
                    ) {
                        throw SecurityException("Refusing redirect outside https://api.github.com")
                    }
                    currentUrl = nextUrl
                    redirects++
                    continue
                }
                if (code == 404 || code !in 200..299) {
                    return code to ""
                }
                val bytes = conn.inputStream.use { stream ->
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
                conn.disconnect()
            }
        }
        throw IllegalStateException("Too many GitHub API redirects")
    }

    private fun openApiConnection(
        target: URL,
        currentVersion: String,
        preferredProxy: Proxy,
    ): Pair<HttpURLConnection, Int> {
        fun configure(proxy: Proxy): HttpURLConnection {
            return (target.openConnection(proxy) as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
                setRequestProperty("User-Agent", "PrismeConcord/$currentVersion")
            }
        }
        val firstConn = configure(preferredProxy)
        try {
            return firstConn to firstConn.responseCode
        } catch (ce: java.net.ConnectException) {
            firstConn.disconnect()
            // Only fall back to direct when local loopback proxy listener refused connection;
            // never fail-open on upstream node timeouts or TLS errors while VPN is active.
            if (preferredProxy === Proxy.NO_PROXY) {
                throw ce
            }
            val directConn = configure(Proxy.NO_PROXY)
            try {
                return directConn to directConn.responseCode
            } catch (t: Throwable) {
                directConn.disconnect()
                throw t
            }
        } catch (t: Throwable) {
            firstConn.disconnect()
            throw t
        }
    }
}
