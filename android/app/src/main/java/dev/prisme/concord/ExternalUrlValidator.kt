package dev.prisme.concord

import java.net.URI
import java.util.Locale

/**
 * Strict URL validator for external browser handoffs (`openExternalUrl`), GitHub release links,
 * and Tailscale / custom Headscale interactive OAuth login URLs.
 *
 * Security invariants:
 * - Only `https` scheme is accepted (`http:`, `javascript:`, `file:`, `intent:`, `content:`, `data:` rejected).
 * - Built-in allowlist hosts: `github.com`, `objects.githubusercontent.com`, `login.tailscale.com`.
 * - Optional custom Headscale `controlUrl` origin is permitted ONLY when `https`, no userinfo, and
 *   exact `host + effectivePort` match with the user's persisted `tailscaleControlUrl`.
 * - Rejects embedded credentials (`user@host`), IPv6 Zone IDs (`%` / `%25`), malformed IP literals,
 *   control characters, backslashes, and whitespace.
 */
object ExternalUrlValidator {

    private val GITHUB_HOSTS = setOf(
        "github.com",
        "objects.githubusercontent.com",
    )

    private val ALLOWED_HOSTS = setOf(
        "github.com",
        "objects.githubusercontent.com",
        "login.tailscale.com",
    )

    private val GITHUB_REPO_REGEX = Regex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$")

    private val PLACEHOLDER_REPOS = setOf(
        "owner/repo",
        "your-org/prisme-concord",
        "your-user/prisme-concord",
        "example/prisme-concord",
        "example/repo",
    )

    private const val MAX_URL_LENGTH = 2048

    fun isAllowed(rawUrl: String?, allowedCustomOriginUrl: String? = null): Boolean =
        normalizeAllowedUrl(rawUrl, allowedCustomOriginUrl) != null

    /**
     * Validates a GitHub release/asset URL strictly against GitHub-owned hosts (`github.com`,
     * `objects.githubusercontent.com`) on HTTPS port 443.
     */
    fun normalizeGithubUrl(rawUrl: String?): String? {
        val uri = parseStrictHttpsUri(rawUrl) ?: return null
        val host = canonicalHost(uri.host) ?: return null
        val rawPath = uri.rawPath
        if (rawPath != null && rawPath.isNotEmpty() && !rawPath.startsWith("/")) return null
        if (host !in GITHUB_HOSTS) return null
        if (uri.port != -1 && uri.port != 443) return null
        return uri.toASCIIString()
    }

    /**
     * Validates and normalizes a custom Tailscale/Headscale control server URL.
     * Requires `https://`, non-empty public host, no userinfo/query/fragment, and valid port (or 443).
     */
    fun normalizeControlUrl(rawUrl: String?): String? {
        val uri = parseStrictHttpsUri(rawUrl) ?: return null
        if (uri.rawQuery != null || uri.rawFragment != null) return null
        val host = canonicalHost(uri.host) ?: return null
        if (host.any { it.isWhitespace() }) return null
        if (host == "localhost" || host.endsWith(".localhost") || AiCompanionClient.isBlockedHostLiteral(host)) {
            return null
        }
        val port = uri.port
        if (port != -1 && port !in 1..65535) return null
        return uri.toASCIIString().trimEnd('/')
    }

    /**
     * Returns the validated URL string if allowed by the built-in whitelist or an exact
     * `scheme + host + effectivePort` match against [allowedCustomOriginUrl], or null otherwise.
     */
    fun normalizeAllowedUrl(rawUrl: String?, allowedCustomOriginUrl: String? = null): String? {
        val uri = parseStrictHttpsUri(rawUrl) ?: return null
        val host = canonicalHost(uri.host) ?: return null
        val effectivePort = if (uri.port == -1) 443 else uri.port

        // Require non-empty path starting with '/' when present so authority tricks are blocked.
        val rawPath = uri.rawPath
        if (rawPath != null && rawPath.isNotEmpty() && !rawPath.startsWith("/")) return null

        if (host in ALLOWED_HOSTS) {
            if (uri.port != -1 && uri.port != 443) return null
            return uri.toASCIIString()
        }

        if (!allowedCustomOriginUrl.isNullOrBlank()) {
            val safeCustomOrigin = normalizeControlUrl(allowedCustomOriginUrl)
            val customUri = if (safeCustomOrigin != null) parseStrictHttpsUri(safeCustomOrigin) else null
            if (customUri != null) {
                val customHost = canonicalHost(customUri.host)
                val customPort = if (customUri.port == -1) 443 else customUri.port
                if (customHost != null && customHost == host && customPort == effectivePort) {
                    return uri.toASCIIString()
                }
            }
        }

        return null
    }

    private fun canonicalHost(rawHost: String?): String? {
        val trimmed = rawHost?.trim() ?: return null
        if (trimmed.isEmpty()) return null
        if (trimmed.contains('%') || (trimmed.startsWith("[") != trimmed.endsWith("]"))) {
            return null
        }
        val clean = trimmed.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (clean.isEmpty() || clean.contains('%') || clean.contains('[') || clean.contains(']')) {
            return null
        }
        return clean
    }

    private fun parseStrictHttpsUri(rawUrl: String?): URI? {
        val trimmed = rawUrl?.trim() ?: return null
        if (trimmed.isEmpty() || trimmed.length > MAX_URL_LENGTH) return null
        if (trimmed.any { it.isISOControl() || it.isWhitespace() || it == '\\' }) return null

        val uri = try {
            URI(trimmed)
        } catch (_: Throwable) {
            return null
        }

        val scheme = uri.scheme?.lowercase(Locale.US) ?: return null
        if (scheme != "https") return null
        if (uri.rawUserInfo != null || uri.userInfo != null) return null
        if (uri.rawAuthority?.contains('%') == true || uri.rawAuthority?.contains('@') == true) {
            return null
        }
        if (uri.host.isNullOrBlank()) return null
        if (uri.port != -1 && uri.port !in 1..65535) return null
        return uri
    }

    /**
     * Validates a `BuildConfig.GITHUB_REPO` slug (`owner/repo`), rejecting blank and placeholder values.
     */
    fun normalizeGithubRepo(rawRepo: String?): String? {
        val trimmed = rawRepo?.trim()?.trim('/') ?: return null
        if (trimmed.isEmpty()) return null
        val lower = trimmed.lowercase(Locale.US)
        if (lower in PLACEHOLDER_REPOS) return null
        if (!GITHUB_REPO_REGEX.matches(trimmed)) return null
        if (trimmed.contains("..")) return null
        return trimmed
    }
}
