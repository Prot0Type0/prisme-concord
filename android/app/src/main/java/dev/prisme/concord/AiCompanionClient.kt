package dev.prisme.concord

import android.annotation.SuppressLint
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketException
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.nio.channels.SocketChannel
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.function.BiFunction
import java.util.zip.GZIPInputStream
import javax.net.ssl.HandshakeCompletedListener
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * Native HTTPS BYOK LLM client supporting OpenAI-compatible (`/chat/completions`) and
 * Google Gemini (`/v1beta/models/<model>:generateContent`) protocols.
 *
 * Security invariants:
 * - Runs strictly on `Dispatchers.IO` inside `:vpn` so API keys never enter the WebView process
 *   and `web/index.html` retains its strict `script-src 'self'` CSP with zero third-party origins.
 * - Requires `https://` for all remote hosts; permits `http://` ONLY for `127.0.0.1` / `localhost` / `::1`.
 * - Rejects embedded userinfo (`@`), non-HTTP(S) schemes, cloud metadata IPs (`169.254.169.254`,
 *   `::ffff:169.254.169.254`, `169.254.0.0/16`, `metadata.google.internal`), link-local IPv6,
 *   IPv6 Zone IDs (`%` / `%25`), malformed IP literals (Fail-Closed), non-standard hex/octal/integer
 *   IPv4 encodings, special IPv6 ranges (`2001:0::/32`, `2001:2::/48`, `2001:db8::/32`), and
 *   cross-host HTTP redirects.
 * - Direct connections (`Proxy.NO_PROXY`) pin TCP sockets to pre-verified `InetAddress` targets
 *   while preserving TLS SNI and `HostnameVerifier` on the original hostname across every redirect
 *   hop and pagination request.
 * - When `failClosedWhenProxyUnavailable == true`, remote (non-loopback) endpoints refuse to fall
 *   back to `Proxy.NO_PROXY` if the local VPN proxy port is unavailable or unreachable.
 * - Gemini authentication is sent strictly via the `x-goog-api-key` HTTP header (never query params).
 * - Enforces 30s connect / 120s read timeouts for chat (15s for model listing), bounded response
 *   caps (1 MiB chat / 4 MiB model catalog), and secret redaction on errors.
 */
object AiCompanionClient {

    const val PROVIDER_OPENAI = "openai"
    const val PROVIDER_GEMINI = "gemini"
    const val PROVIDER_DEEPSEEK = "deepseek"
    const val DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
    const val DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com"
    const val DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1"
    const val DEFAULT_OPENAI_MODEL = "gpt-4o-mini"
    const val DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
    const val DEFAULT_DEEPSEEK_MODEL = "deepseek-chat"

    internal const val CHAT_CONNECT_TIMEOUT_MS = 30_000
    internal const val CHAT_READ_TIMEOUT_MS = 120_000
    private const val MODELS_TIMEOUT_MS = 15_000
    private const val MIN_OPENAI_MAX_TOKENS = 256
    private const val MAX_OPENAI_MAX_TOKENS = 16_384
    private const val MIN_GEMINI_EXPLICIT_MAX_OUTPUT_TOKENS = 8192
    private const val MAX_GEMINI_EXPLICIT_MAX_OUTPUT_TOKENS = 65_536
    private const val MAX_RESPONSE_BYTES = 1024 * 1024 // 1 MiB for chat completions
    private const val MAX_MODELS_RESPONSE_BYTES = 4 * 1024 * 1024 // 4 MiB for large model catalogs (e.g. OpenRouter)
    private const val MAX_MODEL_PAGES = 3
    private const val MAX_MODELS_RETURNED = 120
    private const val MAX_BASE_URL_LENGTH = 1024
    private const val MAX_MESSAGES = 32
    private const val MAX_MESSAGE_CHARS = 12_000
    private const val MAX_SYSTEM_PROMPT_CHARS = 6_000
    private const val MAX_REDIRECTS = 2
    private const val MAX_CONNECT_HEADER_BYTES = 16 * 1024
    private const val MAX_INNER_HEADER_BYTES = 64 * 1024
    private const val MAX_INTERIM_RESPONSES = 5
    private const val MAX_CHUNK_LINE_BYTES = 1024
    private val LOOPBACK_IPV4_BYTES = byteArrayOf(127, 0, 0, 1)
    private val FORBIDDEN_INNER_HEADERS = setOf(
        "proxy-authorization",
        "proxy-connection",
        "host",
        "connection",
        "transfer-encoding",
        "content-length",
        "accept-encoding",
    )

    private val NON_CHAT_MODEL_TOKENS = listOf(
        "embedding",
        "whisper",
        "tts",
        "dall-e",
        "moderation",
        "audio-",
        "realtime",
        "transcribe",
        "image-",
        "babbage",
        "davinci",
        "text-similarity",
        "text-search",
        "code-search",
        "sora",
    )

    private val SAFE_MODEL_REGEX = Regex("^[A-Za-z0-9._:-]{1,128}$")
    private val SAFE_NAMESPACED_MODEL_REGEX = Regex("^[A-Za-z0-9._:-]+/[A-Za-z0-9._:-]+$")
    private val REASONING_PREFIX_REGEX = Regex("^(?:o\\d+|gpt-[5-9]|gpt-\\d{2,})(?:$|[-._:])")
    private val METADATA_HOSTS = setOf(
        "169.254.169.254",
        "metadata.google.internal",
        "metadata.goog",
        "metadata",
        "instance-data",
    )
    private val BEARER_TOKEN_REGEX = Regex("(?i)(Bearer\\s+)[^\\s\"'`,;]+")
    private val API_KEY_PREFIX_REGEX = Regex("\\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|tskey-[A-Za-z0-9_-]{8,})\\b")

    @Volatile
    internal var dnsResolver: (String) -> Array<InetAddress> = { host ->
        InetAddress.getAllByName(host)
    }

    @Volatile
    internal var tunneledSslSocketFactoryProvider: () -> SSLSocketFactory = {
        SSLSocketFactory.getDefault() as SSLSocketFactory
    }

    @Volatile
    internal var tunneledHostnameVerifier: HostnameVerifier =
        HttpsURLConnection.getDefaultHostnameVerifier()

    data class NormalizedEndpoint(
        val baseUrl: String,
        val isLocalhost: Boolean,
        val scheme: String,
        val host: String,
        val effectivePort: Int,
    )

    fun normalizeProvider(raw: String?): String {
        return when (raw?.trim()?.lowercase(Locale.US)) {
            PROVIDER_GEMINI -> PROVIDER_GEMINI
            PROVIDER_DEEPSEEK -> PROVIDER_DEEPSEEK
            else -> PROVIDER_OPENAI
        }
    }

    internal fun isValidModelId(clean: String, provider: String): Boolean {
        if (clean.isEmpty() || clean.length > 128 || clean.contains("..")) return false
        if (normalizeProvider(provider) == PROVIDER_GEMINI) {
            return SAFE_MODEL_REGEX.matches(clean)
        }
        return SAFE_MODEL_REGEX.matches(clean) || SAFE_NAMESPACED_MODEL_REGEX.matches(clean)
    }

    fun normalizeModel(raw: String?, provider: String): String {
        val clean = raw?.trim().orEmpty()
        if (clean.isEmpty()) {
            return when (provider) {
                PROVIDER_GEMINI -> DEFAULT_GEMINI_MODEL
                PROVIDER_DEEPSEEK -> DEFAULT_DEEPSEEK_MODEL
                else -> DEFAULT_OPENAI_MODEL
            }
        }
        if (!isValidModelId(clean, provider)) {
            throw IllegalArgumentException("Invalid AI model identifier")
        }
        return clean
    }

    /**
     * Validates and normalizes an AI provider base URL against SSRF, scheme, and metadata rules.
     */
    fun validateAndNormalizeBaseUrl(rawUrl: String?, provider: String): NormalizedEndpoint {
        val effectiveRaw = rawUrl?.trim()?.ifEmpty { null } ?: when (provider) {
            PROVIDER_GEMINI -> DEFAULT_GEMINI_BASE_URL
            PROVIDER_DEEPSEEK -> DEFAULT_DEEPSEEK_BASE_URL
            else -> DEFAULT_OPENAI_BASE_URL
        }
        if (effectiveRaw.length > MAX_BASE_URL_LENGTH) {
            throw IllegalArgumentException("AI base URL exceeds maximum length")
        }
        if (effectiveRaw.any { it.isISOControl() || it.isWhitespace() || it == '\\' }) {
            throw IllegalArgumentException("AI base URL contains illegal characters")
        }

        val uri = try {
            URI(effectiveRaw)
        } catch (_: Throwable) {
            throw IllegalArgumentException("Malformed AI base URL")
        }

        val scheme = uri.scheme?.lowercase(Locale.US)
            ?: throw IllegalArgumentException("AI base URL must include https:// scheme")
        if (uri.rawUserInfo != null || uri.userInfo != null || uri.rawAuthority?.contains('@') == true) {
            throw SecurityException("Embedded credentials in AI base URL are forbidden")
        }
        if (uri.rawQuery != null || uri.rawFragment != null) {
            throw IllegalArgumentException("AI base URL must not contain query parameters or fragments")
        }
        if (uri.rawAuthority?.contains('%') == true) {
            throw SecurityException("Blocked IPv6 Zone ID or percent-encoded authority in AI base URL")
        }

        val rawUriHost = uri.host?.trim()
            ?: throw IllegalArgumentException("AI base URL is missing a valid host")
        if (rawUriHost.contains('%') || (rawUriHost.startsWith("[") != rawUriHost.endsWith("]"))) {
            throw SecurityException("Blocked malformed or scoped host literal in AI base URL")
        }
        val rawHost = rawUriHost.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (rawHost.isEmpty()) {
            throw IllegalArgumentException("AI base URL is missing a valid host")
        }

        val isLocal = isLoopbackHostLiteral(rawHost)
        when (scheme) {
            "https" -> Unit
            "http" -> {
                if (!isLocal) {
                    throw SecurityException(
                        "HTTPS is required for remote AI endpoints (HTTP is permitted only for 127.0.0.1 / localhost / ::1)",
                    )
                }
            }
            else -> throw SecurityException("Unsupported AI URL scheme: $scheme")
        }

        val port = uri.port
        if (port != -1 && port !in 1..65535) {
            throw IllegalArgumentException("Invalid AI endpoint port")
        }

        if (!isLocal && isBlockedHostLiteral(rawHost)) {
            throw SecurityException("Blocked SSRF / metadata target host: $rawHost")
        }

        val normalizedUrl = uri.toASCIIString().trimEnd('/')
        val effectivePort = if (port != -1) port else if (scheme == "https") 443 else 80
        return NormalizedEndpoint(
            baseUrl = normalizedUrl,
            isLocalhost = isLocal,
            scheme = scheme,
            host = rawHost,
            effectivePort = effectivePort,
        )
    }

    internal fun isLoopbackHostLiteral(cleanHost: String): Boolean {
        return cleanHost == "127.0.0.1" || cleanHost == "localhost" || cleanHost == "::1"
    }

    private val INTERNAL_HOST_SUFFIXES = listOf(
        ".localhost",
        ".local",
        ".lan",
        ".internal",
        ".home.arpa",
        ".ts.net",
    )

    internal fun isBlockedHostLiteral(host: String): Boolean {
        val trimmed = host.trim()
        if (trimmed.isEmpty()) return true
        // Reject RFC 6874 IPv6 Zone IDs (% / %25) and unbalanced brackets immediately (Fail-Closed).
        if (trimmed.contains('%') || (trimmed.startsWith("[") != trimmed.endsWith("]"))) {
            return true
        }
        if (trimmed.startsWith("[") && !trimmed.contains(':')) {
            return true
        }
        val clean = trimmed.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (clean.isEmpty() || clean.contains('%') || clean.contains('[') || clean.contains(']')) {
            return true
        }
        if (!clean.contains(':') && (clean.startsWith(".") || clean.contains(".."))) {
            return true
        }
        if (clean in METADATA_HOSTS) return true
        if (clean == "0.0.0.0" || clean == "::" || clean == "::1") return true
        if (INTERNAL_HOST_SUFFIXES.any { clean.endsWith(it) }) return true
        if (clean.startsWith("169.254.") || clean.contains("169.254.169.254")) return true
        if (clean.startsWith("::ffff:169.254.") || clean.startsWith("::ffff:a9fe:")) return true
        // Reject non-standard IPv4 encodings (single integer, short form like 127.1, hex 0x..., octal 0177...).
        if (isNonStandardIpv4Literal(clean)) {
            return true
        }
        // Check numeric IPv4 / IPv6 literals strictly in memory without OS DNS resolution; Fail-Closed on parse failure.
        if (looksLikeIpLiteral(clean)) {
            val rawBytes = parseIpLiteralBytes(clean) ?: return true
            val addr = runCatching { InetAddress.getByAddress(rawBytes) }.getOrNull()
                ?: return true
            if (isBlockedResolvedAddress(addr)) {
                return true
            }
        }
        return false
    }

    internal fun isBlockedIpv4Bytes(b0: Int, b1: Int, b2: Int, @Suppress("UNUSED_PARAMETER") b3: Int): Boolean {
        if (b0 == 0 || b0 == 10 || b0 == 127) return true
        if (b0 == 100 && b1 in 64..127) return true // CGNAT / Tailscale
        if (b0 == 169 && b1 == 254) return true // Link-local / Cloud metadata
        if (b0 == 172 && b1 in 16..31) return true // RFC1918
        if (b0 == 192 && b1 == 0 && (b2 == 0 || b2 == 2)) return true // IETF protocol / TEST-NET-1
        if (b0 == 192 && b1 == 168) return true // RFC1918
        if (b0 == 198 && (b1 == 18 || b1 == 19)) return true // Benchmark / Concord Fake-IP pool
        if (b0 == 198 && b1 == 51 && b2 == 100) return true // TEST-NET-2
        if (b0 == 203 && b1 == 0 && b2 == 113) return true // TEST-NET-3
        if (b0 >= 224) return true // Multicast (224/4), Reserved (240/4), Broadcast (255.255.255.255)
        return false
    }

    internal fun isBlockedResolvedAddress(addr: InetAddress): Boolean {
        if (addr.isLinkLocalAddress ||
            addr.isLoopbackAddress ||
            addr.isAnyLocalAddress ||
            addr.isMulticastAddress ||
            addr.isSiteLocalAddress
        ) {
            return true
        }
        val bytes = addr.address
        if (addr is Inet4Address && bytes.size == 4) {
            return isBlockedIpv4Bytes(
                bytes[0].toInt() and 0xFF,
                bytes[1].toInt() and 0xFF,
                bytes[2].toInt() and 0xFF,
                bytes[3].toInt() and 0xFF,
            )
        }
        if (addr is Inet6Address && bytes.size == 16) {
            val b0 = bytes[0].toInt() and 0xFF
            val b1 = bytes[1].toInt() and 0xFF
            val b2 = bytes[2].toInt() and 0xFF
            val b3 = bytes[3].toInt() and 0xFF
            val b4 = bytes[4].toInt() and 0xFF
            val b5 = bytes[5].toInt() and 0xFF
            // IPv6 Unique Local Addresses (fc00::/7)
            if ((b0 and 0xFE) == 0xFC) return true
            // IPv6 Link-Local (fe80::/10)
            if (b0 == 0xFE && (b1 and 0xC0) == 0x80) return true
            // Discard-Only Address Block (100::/64)
            if (b0 == 0x01 && b1 == 0x00 && (2 until 8).all { bytes[it] == 0.toByte() }) return true
            // Local-use NAT64 (64:ff9b:1::/48, RFC 8215)
            if (b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B && b4 == 0x00 && b5 == 0x01) {
                return true
            }
            // Teredo / IP4P (2001:0::/32, RFC 4380)
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00) {
                return true
            }
            // Benchmarking (2001:2::/48, RFC 5180)
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x00 && b3 == 0x02 && b4 == 0x00 && b5 == 0x00) {
                return true
            }
            // Documentation (2001:db8::/32, RFC 3849)
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x0D && b3 == 0xB8) {
                return true
            }
            // Well-known NAT64 (64:ff9b::/96, RFC 6052) -> embedded IPv4 in bytes[12..15]
            val isNat64 = b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B &&
                (4 until 12).all { bytes[it] == 0.toByte() }
            // IPv4-mapped (::ffff:0:0/96)
            val isV4Mapped = (0 until 10).all { bytes[it] == 0.toByte() } &&
                bytes[10] == 0xFF.toByte() && bytes[11] == 0xFF.toByte()
            // IPv4-translated (::ffff:0:0:0/96, RFC 2765)
            val isV4Translated = (0 until 8).all { bytes[it] == 0.toByte() } &&
                bytes[8] == 0xFF.toByte() && bytes[9] == 0xFF.toByte() &&
                bytes[10] == 0.toByte() && bytes[11] == 0.toByte()
            // IPv4-compatible (::/96, deprecated RFC 4291)
            val isV4Compat = (0 until 12).all { bytes[it] == 0.toByte() }
            if (isNat64 || isV4Mapped || isV4Translated || isV4Compat) {
                if (isBlockedIpv4Bytes(
                        bytes[12].toInt() and 0xFF,
                        bytes[13].toInt() and 0xFF,
                        bytes[14].toInt() and 0xFF,
                        bytes[15].toInt() and 0xFF,
                    )
                ) {
                    return true
                }
            }
            // 6to4 (2002::/16) -> embedded IPv4 in bytes[2..5]
            if (b0 == 0x20 && b1 == 0x02) {
                if (isBlockedIpv4Bytes(
                        bytes[2].toInt() and 0xFF,
                        bytes[3].toInt() and 0xFF,
                        bytes[4].toInt() and 0xFF,
                        bytes[5].toInt() and 0xFF,
                    )
                ) {
                    return true
                }
            }
        }
        return false
    }

    internal fun selectProxy(
        endpoint: NormalizedEndpoint,
        localHttpProxyPort: Int,
        failClosedWhenProxyUnavailable: Boolean = false,
    ): Proxy {
        if (endpoint.isLocalhost) {
            return Proxy.NO_PROXY
        }
        if (localHttpProxyPort in 1..65535) {
            return Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", localHttpProxyPort))
        }
        if (failClosedWhenProxyUnavailable) {
            throw IOException(
                "Local VPN proxy is unavailable while tunnel is active (refusing direct AI connection to prevent IP leak)",
            )
        }
        return Proxy.NO_PROXY
    }

    private fun isNonStandardIpv4Literal(host: String): Boolean {
        if (host.isEmpty() || host.contains(':')) return false
        val parts = host.split('.')
        val allNumericParts = parts.all { part ->
            part.isNotEmpty() && (
                part.all { it in '0'..'9' } ||
                    ((part.startsWith("0x") || part.startsWith("0X")) && part.length > 2 &&
                        part.substring(2).all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' })
                )
        }
        if (!allNumericParts) return false
        if (parts.size != 4) return true
        return parts.any { part ->
            part.startsWith("0x", ignoreCase = true) ||
                (part.length > 1 && part.startsWith("0"))
        }
    }

    internal fun looksLikeIpLiteral(host: String): Boolean {
        if (host.isEmpty()) return false
        if (host.contains(':')) return true
        if (host.all { it in '0'..'9' || it == '.' }) return true
        val lastLabel = host.substringAfterLast('.')
        return lastLabel.isNotEmpty() && lastLabel[0] in '0'..'9'
    }

    /**
     * Pure-Kotlin strict dotted-decimal IPv4 parser (zero OS DNS calls).
     * Accepts only canonical 4-octet decimal strings (`0..255` per octet, no leading zeros).
     */
    internal fun parseIpv4LiteralBytes(host: String): ByteArray? {
        if (host.isEmpty() || host.contains(':')) return null
        val parts = host.split('.')
        if (parts.size != 4) return null
        val out = ByteArray(4)
        for (i in 0 until 4) {
            val part = parts[i]
            if (part.isEmpty() || part.length > 3 || !part.all { it in '0'..'9' }) {
                return null
            }
            if (part.length > 1 && part[0] == '0') {
                return null
            }
            val octet = part.toIntOrNull() ?: return null
            if (octet !in 0..255) {
                return null
            }
            out[i] = octet.toByte()
        }
        return out
    }

    /**
     * Pure-Kotlin RFC 4291 IPv6 literal parser (zero OS DNS calls), supporting `::` zero
     * compression and embedded canonical dotted-quad IPv4 suffixes (e.g. `::ffff:192.0.2.1`).
     */
    internal fun parseIpv6LiteralBytes(host: String): ByteArray? {
        val clean = host.trim().removeSurrounding("[", "]")
        if (clean.length < 2 || clean.length > 45 || !clean.contains(':') || clean.contains('%')) {
            return null
        }
        if ((clean.startsWith(":") && !clean.startsWith("::")) ||
            (clean.endsWith(":") && !clean.endsWith("::"))
        ) {
            return null
        }
        val doubleColonIdx = clean.indexOf("::")
        if (doubleColonIdx >= 0 && clean.indexOf("::", doubleColonIdx + 1) >= 0) {
            return null
        }

        val leftTokens: MutableList<String>
        val rightTokens: MutableList<String>
        if (doubleColonIdx >= 0) {
            val leftRaw = clean.substring(0, doubleColonIdx)
            val rightRaw = clean.substring(doubleColonIdx + 2)
            leftTokens = if (leftRaw.isEmpty()) mutableListOf() else leftRaw.split(':').toMutableList()
            rightTokens = if (rightRaw.isEmpty()) mutableListOf() else rightRaw.split(':').toMutableList()
        } else {
            leftTokens = clean.split(':').toMutableList()
            rightTokens = mutableListOf()
        }

        var embeddedIpv4Bytes: ByteArray? = null
        if (clean.contains('.')) {
            val targetList = if (doubleColonIdx >= 0) rightTokens else leftTokens
            if (targetList.isEmpty()) return null
            val lastToken = targetList.removeAt(targetList.lastIndex)
            if (leftTokens.any { it.contains('.') } || rightTokens.any { it.contains('.') }) {
                return null
            }
            embeddedIpv4Bytes = parseIpv4LiteralBytes(lastToken) ?: return null
        }

        fun parseHextet(token: String): Int? {
            if (token.isEmpty() || token.length > 4) return null
            var value = 0
            for (ch in token) {
                val digit = when (ch) {
                    in '0'..'9' -> ch - '0'
                    in 'a'..'f' -> ch - 'a' + 10
                    in 'A'..'F' -> ch - 'A' + 10
                    else -> return null
                }
                value = (value shl 4) or digit
            }
            return value
        }

        val leftGroups = IntArray(leftTokens.size)
        for (i in leftTokens.indices) {
            leftGroups[i] = parseHextet(leftTokens[i]) ?: return null
        }

        val extraIpv4Groups = if (embeddedIpv4Bytes != null) 2 else 0
        val rightGroups = IntArray(rightTokens.size + extraIpv4Groups)
        for (i in rightTokens.indices) {
            rightGroups[i] = parseHextet(rightTokens[i]) ?: return null
        }
        if (embeddedIpv4Bytes != null) {
            val hi = ((embeddedIpv4Bytes[0].toInt() and 0xFF) shl 8) or (embeddedIpv4Bytes[1].toInt() and 0xFF)
            val lo = ((embeddedIpv4Bytes[2].toInt() and 0xFF) shl 8) or (embeddedIpv4Bytes[3].toInt() and 0xFF)
            rightGroups[rightTokens.size] = hi
            rightGroups[rightTokens.size + 1] = lo
        }

        val explicitGroups = leftGroups.size + rightGroups.size
        val zeroGroups = if (doubleColonIdx >= 0) {
            if (explicitGroups > 7) return null
            8 - explicitGroups
        } else {
            if (explicitGroups != 8) return null
            0
        }

        val out = ByteArray(16)
        var bytePos = 0
        for (g in leftGroups) {
            out[bytePos++] = ((g ushr 8) and 0xFF).toByte()
            out[bytePos++] = (g and 0xFF).toByte()
        }
        bytePos += zeroGroups * 2
        for (g in rightGroups) {
            out[bytePos++] = ((g ushr 8) and 0xFF).toByte()
            out[bytePos++] = (g and 0xFF).toByte()
        }
        return out
    }

    /**
     * Pure-Kotlin IPv4 / IPv6 literal byte parser (returns 4 or 16 bytes, or null if invalid).
     * Never performs DNS resolution.
     */
    internal fun parseIpLiteralBytes(host: String): ByteArray? {
        val clean = host.trim().lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (clean.isEmpty() || clean.contains('%')) return null
        return if (clean.contains(':')) {
            parseIpv6LiteralBytes(clean)
        } else {
            parseIpv4LiteralBytes(clean)
        }
    }

    internal fun buildRequestSpec(
        settings: VpnSettings,
        apiKey: String?,
        payload: JSONObject,
    ): RequestSpec {
        // Strictly bind provider and baseUrl to persisted :vpn VpnSettings so JS payload can NEVER
        // redirect the 0600-isolated cloud API key to an attacker-controlled host or protocol.
        val provider = normalizeProvider(settings.aiProvider)
        val endpoint = validateAndNormalizeBaseUrl(settings.aiBaseUrl, provider)
        val rawModel = settings.aiModel.ifBlank { payload.optNullableString("model") }
        val model = normalizeModel(rawModel, provider)
        val key = apiKey?.trim().orEmpty()
        if (key.isEmpty() && !endpoint.isLocalhost) {
            throw IllegalStateException("AI API key is not configured")
        }
        // Never transmit a stored cloud API key over cleartext http://127.0.0.1 / localhost / ::1 loopback.
        val sendCloudKey = key.isNotEmpty() && endpoint.scheme == "https"

        val combinedSystemPrompt = buildCombinedSystemPrompt(
            settingsPrompt = settings.aiSystemPrompt,
            requestPrompt = payload.optNullableString("systemPrompt"),
        )
        val messages = extractValidatedMessages(payload.optJSONArray("messages"))
        val temperature = if (payload.has("temperature") && !payload.isNull("temperature")) {
            payload.optDouble("temperature", 0.4).coerceIn(0.0, 1.5)
        } else {
            0.4
        }
        val requestedMaxTokens = if (payload.has("maxTokens") && !payload.isNull("maxTokens")) {
            payload.optInt("maxTokens", -1).takeIf { it > 0 }
        } else {
            null
        }

        return if (provider == PROVIDER_GEMINI) {
            val baseNoTrailing = endpoint.baseUrl.removeSuffix("/v1beta").removeSuffix("/")
            val targetUrl = "$baseNoTrailing/v1beta/models/$model:generateContent"
            val contents = JSONArray()
            for ((role, content) in messages) {
                val geminiRole = if (role == "assistant") "model" else "user"
                contents.put(
                    JSONObject()
                        .put("role", geminiRole)
                        .put("parts", JSONArray().put(JSONObject().put("text", content))),
                )
            }
            // Thinking Gemini models (2.5 / 3 / 4 / Helium) count internal thoughts against
            // maxOutputTokens; omit maxOutputTokens for standard chat requests (< 8192) so
            // reasoning tokens never starve visible reply parts.
            val generationConfig = JSONObject().put("temperature", temperature)
            if (requestedMaxTokens != null && requestedMaxTokens >= MIN_GEMINI_EXPLICIT_MAX_OUTPUT_TOKENS) {
                generationConfig.put(
                    "maxOutputTokens",
                    requestedMaxTokens.coerceIn(
                        MIN_GEMINI_EXPLICIT_MAX_OUTPUT_TOKENS,
                        MAX_GEMINI_EXPLICIT_MAX_OUTPUT_TOKENS,
                    ),
                )
            }
            val body = JSONObject()
                .put("contents", contents)
                .put("generationConfig", generationConfig)
            if (combinedSystemPrompt.isNotEmpty()) {
                body.put(
                    "systemInstruction",
                    JSONObject().put("parts", JSONArray().put(JSONObject().put("text", combinedSystemPrompt))),
                )
            }
            val headers = LinkedHashMap<String, String>()
            headers["Content-Type"] = "application/json; charset=utf-8"
            headers["Accept"] = "application/json"
            if (sendCloudKey) {
                headers["x-goog-api-key"] = key
            }
            RequestSpec(
                provider = provider,
                model = model,
                endpoint = endpoint,
                url = targetUrl,
                headers = headers,
                bodyJson = body.toString(),
            )
        } else {
            val omitMaxTokens = provider == PROVIDER_DEEPSEEK || isReasoningModel(model)
            val omitTemperature = shouldOmitTemperature(model)
            val targetUrl = if (endpoint.baseUrl.endsWith("/chat/completions")) {
                endpoint.baseUrl
            } else {
                "${endpoint.baseUrl}/chat/completions"
            }
            val openAiMessages = JSONArray()
            if (combinedSystemPrompt.isNotEmpty()) {
                openAiMessages.put(
                    JSONObject()
                        .put("role", "system")
                        .put("content", combinedSystemPrompt),
                )
            }
            for ((role, content) in messages) {
                openAiMessages.put(
                    JSONObject()
                        .put("role", role)
                        .put("content", content),
                )
            }
            val body = JSONObject()
                .put("model", model)
                .put("messages", openAiMessages)
            if (!omitTemperature) {
                body.put("temperature", temperature)
            }
            // Omit max_tokens by default across all providers/models so reasoning & future models
            // use full native provider output budgets; only pass max_tokens when explicitly
            // requested for non-DeepSeek, non-reasoning models.
            if (!omitMaxTokens && requestedMaxTokens != null) {
                body.put("max_tokens", requestedMaxTokens.coerceIn(MIN_OPENAI_MAX_TOKENS, MAX_OPENAI_MAX_TOKENS))
            }
            val headers = LinkedHashMap<String, String>()
            headers["Content-Type"] = "application/json; charset=utf-8"
            headers["Accept"] = "application/json"
            if (sendCloudKey) {
                headers["Authorization"] = "Bearer $key"
            }
            RequestSpec(
                provider = provider,
                model = model,
                endpoint = endpoint,
                url = targetUrl,
                headers = headers,
                bodyJson = body.toString(),
            )
        }
    }

    internal fun parseProviderResponse(
        provider: String,
        model: String,
        rawResponseBody: String,
    ): JSONObject {
        val json = JSONObject(rawResponseBody)
        if (provider == PROVIDER_GEMINI) {
            val promptBlockReason = json.optJSONObject("promptFeedback")
                ?.optNullableString("blockReason")
                ?.trim()
                .orEmpty()
            val usageMeta = json.optJSONObject("usageMetadata")
            val thoughtsTokenCount = usageMeta?.optInt("thoughtsTokenCount", 0) ?: 0

            val candidates = json.optJSONArray("candidates")
            val first = candidates?.optJSONObject(0)
            if (first == null) {
                val diag = ArrayList<String>(2)
                if (promptBlockReason.isNotEmpty()) diag.add("blockReason=$promptBlockReason")
                if (thoughtsTokenCount > 0) diag.add("thoughtsTokens=$thoughtsTokenCount")
                val suffix = if (diag.isNotEmpty()) " (${diag.joinToString(", ")})" else ""
                throw IllegalStateException("Gemini returned no candidates$suffix")
            }

            val finishReason = first.optNullableString("finishReason")?.trim().orEmpty()
            val parts = first.optJSONObject("content")?.optJSONArray("parts")
            val textBuilder = StringBuilder()
            if (parts != null) {
                for (i in 0 until parts.length()) {
                    val part = parts.optJSONObject(i) ?: continue
                    if (part.optBoolean("thought", false)) continue
                    val chunk = part.optNullableString("text")
                    if (!chunk.isNullOrEmpty()) {
                        if (textBuilder.isNotEmpty()) textBuilder.append('\n')
                        textBuilder.append(chunk)
                    }
                }
            }
            val text = textBuilder.toString().trim()
            if (text.isEmpty()) {
                val diag = ArrayList<String>(3)
                if (finishReason.isNotEmpty()) diag.add("finishReason=$finishReason")
                if (promptBlockReason.isNotEmpty()) diag.add("blockReason=$promptBlockReason")
                if (thoughtsTokenCount > 0) diag.add("thoughtsTokens=$thoughtsTokenCount")
                val suffix = if (diag.isNotEmpty()) " (${diag.joinToString(", ")})" else ""
                throw IllegalStateException("Gemini returned no visible text$suffix")
            }
            val out = JSONObject()
                .put("reply", text)
                .put("text", text)
                .put("provider", PROVIDER_GEMINI)
                .put("model", json.optNullableString("modelVersion") ?: model)
            usageMeta?.let { usage ->
                out.put(
                    "usage",
                    JSONObject()
                        .put("promptTokens", usage.optInt("promptTokenCount", 0))
                        .put("completionTokens", usage.optInt("candidatesTokenCount", 0)),
                )
            }
            return out
        } else {
            val choices = json.optJSONArray("choices")
                ?: throw IllegalStateException("OpenAI-compatible response missing choices")
            val first = choices.optJSONObject(0)
                ?: throw IllegalStateException("OpenAI-compatible response returned empty choices")
            val msg = first.optJSONObject("message")
                ?: throw IllegalStateException("OpenAI-compatible choice missing message")
            val text = extractOpenAiMessageContent(msg).trim()
            if (text.isEmpty()) {
                val finishReason = first.optNullableString("finish_reason")?.trim().orEmpty()
                val reasoningTokens = json.optJSONObject("usage")
                    ?.optJSONObject("completion_tokens_details")
                    ?.optInt("reasoning_tokens", 0) ?: 0
                val hasReasoningContent = !msg.optNullableString("reasoning_content").isNullOrBlank()
                val diag = ArrayList<String>(3)
                if (finishReason.isNotEmpty()) diag.add("finish_reason=$finishReason")
                if (reasoningTokens > 0) diag.add("reasoning_tokens=$reasoningTokens")
                if (hasReasoningContent) diag.add("reasoning_content=present")
                val suffix = if (diag.isNotEmpty()) " (${diag.joinToString(", ")})" else ""
                throw IllegalStateException("OpenAI-compatible response returned no visible text$suffix")
            }
            val out = JSONObject()
                .put("reply", text)
                .put("text", text)
                .put("provider", normalizeProvider(provider))
                .put("model", json.optNullableString("model") ?: model)
            json.optJSONObject("usage")?.let { usage ->
                out.put(
                    "usage",
                    JSONObject()
                        .put("promptTokens", usage.optInt("prompt_tokens", 0))
                        .put("completionTokens", usage.optInt("completion_tokens", 0)),
                )
            }
            return out
        }
    }

    internal fun isReasoningModel(model: String): Boolean {
        val lower = model.trim().lowercase(Locale.US)
        val leaf = lower.substringAfterLast('/')
        return lower.contains("reasoner") ||
            lower.contains("thinking") ||
            lower.contains("-r1") ||
            REASONING_PREFIX_REGEX.containsMatchIn(lower) ||
            REASONING_PREFIX_REGEX.containsMatchIn(leaf)
    }

    internal fun shouldOmitTemperature(model: String): Boolean {
        return isReasoningModel(model)
    }

    private fun extractOpenAiMessageContent(msg: JSONObject): String {
        val raw = msg.opt("content") ?: return ""
        if (raw is String) return raw
        if (raw is JSONArray) {
            val sb = StringBuilder()
            for (i in 0 until raw.length()) {
                val part = raw.optJSONObject(i) ?: continue
                val chunk = part.optNullableString("text")
                if (!chunk.isNullOrEmpty()) {
                    if (sb.isNotEmpty()) sb.append('\n')
                    sb.append(chunk)
                }
            }
            return sb.toString()
        }
        return ""
    }

    fun redactSecrets(message: String?, apiKey: String?): String {
        var result = message?.trim().orEmpty()
        if (result.isEmpty()) return "AI request failed"
        val cleanKey = apiKey?.trim().orEmpty()
        if (cleanKey.length >= 4) {
            result = result.replace(cleanKey, "[REDACTED]")
        }
        result = BEARER_TOKEN_REGEX.replace(result, "$1[REDACTED]")
        result = API_KEY_PREFIX_REGEX.replace(result, "[REDACTED]")
        return result.take(400)
    }

    internal fun formatSafeFailureMessage(t: Throwable, apiKey: String?): String {
        val rawMessage = t.message?.trim().orEmpty()
        val fallback = if (rawMessage.isNotEmpty()) {
            rawMessage
        } else {
            "AI request failed (${t.javaClass.simpleName.ifEmpty { "Exception" }})"
        }
        return redactSecrets(fallback, apiKey)
    }

    internal fun buildListModelsSpec(
        settings: VpnSettings,
        apiKey: String?,
    ): ListModelsSpec {
        val provider = normalizeProvider(settings.aiProvider)
        val endpoint = validateAndNormalizeBaseUrl(settings.aiBaseUrl, provider)
        val key = apiKey?.trim().orEmpty()
        if (key.isEmpty() && !endpoint.isLocalhost) {
            throw IllegalStateException("AI API key is not configured")
        }
        val sendCloudKey = key.isNotEmpty() && endpoint.scheme == "https"
        val headers = LinkedHashMap<String, String>()
        headers["Accept"] = "application/json"

        val targetUrl = if (provider == PROVIDER_GEMINI) {
            if (sendCloudKey) {
                headers["x-goog-api-key"] = key
            }
            val baseNoTrailing = endpoint.baseUrl.removeSuffix("/v1beta").removeSuffix("/")
            "$baseNoTrailing/v1beta/models?pageSize=1000"
        } else {
            if (sendCloudKey) {
                headers["Authorization"] = "Bearer $key"
            }
            val baseRoot = endpoint.baseUrl.removeSuffix("/chat/completions").trimEnd('/')
            "$baseRoot/models"
        }
        return ListModelsSpec(
            provider = provider,
            endpoint = endpoint,
            url = targetUrl,
            headers = headers,
        )
    }

    internal fun parseModelsResponse(provider: String, rawResponseBody: String): JSONObject {
        val normalizedProvider = normalizeProvider(provider)
        if (normalizedProvider == PROVIDER_GEMINI) {
            return parseGeminiModelsPages(listOf(rawResponseBody))
        }
        val json = JSONObject(rawResponseBody)
        val ids = LinkedHashSet<String>()
        val dataArr = json.optJSONArray("data")
            ?: throw IllegalStateException("Models response missing data array")
        for (i in 0 until dataArr.length()) {
            val item = dataArr.optJSONObject(i) ?: continue
            val cleanId = item.optNullableString("id")?.trim().orEmpty()
            if (isValidModelId(cleanId, normalizedProvider)) {
                ids.add(cleanId)
            }
        }
        val filtered = ids.filterNot { id ->
            val lower = id.lowercase(Locale.US)
            NON_CHAT_MODEL_TOKENS.any { token -> lower.contains(token) }
        }
        val effective = if (filtered.isNotEmpty()) filtered else ids.toList()
        val sorted = effective.sortedWith(
            compareBy<String> { chatModelSortPriority(normalizedProvider, it) }
                .thenBy { it.lowercase(Locale.US) },
        ).take(MAX_MODELS_RETURNED)
        return JSONObject()
            .put("models", JSONArray(sorted))
            .put("provider", normalizedProvider)
    }

    internal fun extractGeminiPageInto(rawPage: String, ids: MutableSet<String>): Pair<Boolean, String?> {
        val json = JSONObject(rawPage)
        val nextPageToken = json.optNullableString("nextPageToken")?.trim()?.ifEmpty { null }
        val modelsArr = json.optJSONArray("models") ?: return false to nextPageToken
        for (i in 0 until modelsArr.length()) {
            val item = modelsArr.optJSONObject(i) ?: continue
            val methods = item.optJSONArray("supportedGenerationMethods")
            var supportsGenerateContent = false
            if (methods != null) {
                for (j in 0 until methods.length()) {
                    if (methods.optString(j) == "generateContent") {
                        supportsGenerateContent = true
                        break
                    }
                }
            }
            if (!supportsGenerateContent) continue
            val cleanId = item.optNullableString("name")
                ?.trim()
                ?.removePrefix("models/")
                ?.trim()
                .orEmpty()
            if (isValidModelId(cleanId, PROVIDER_GEMINI)) {
                ids.add(cleanId)
            }
        }
        return true to nextPageToken
    }

    private fun finalizeGeminiModels(ids: Set<String>, sawModelsArray: Boolean): JSONObject {
        if (!sawModelsArray) {
            throw IllegalStateException("Gemini models response missing models array")
        }
        val sorted = ids.sortedWith(
            compareBy<String> { geminiSortPriority(it) }.thenBy { it.lowercase(Locale.US) },
        ).take(MAX_MODELS_RETURNED)
        return JSONObject()
            .put("models", JSONArray(sorted))
            .put("provider", PROVIDER_GEMINI)
    }

    internal fun parseGeminiModelsPages(rawPages: List<String>): JSONObject {
        val ids = LinkedHashSet<String>()
        var sawModelsArray = false
        for (rawPage in rawPages) {
            val (pageSawModels, _) = extractGeminiPageInto(rawPage, ids)
            if (pageSawModels) {
                sawModelsArray = true
            }
        }
        return finalizeGeminiModels(ids, sawModelsArray)
    }

    private fun geminiSortPriority(id: String): Int {
        val lower = id.lowercase(Locale.US)
        return when {
            lower == DEFAULT_GEMINI_MODEL -> 0
            lower.startsWith("gemini-4") -> 1
            lower.startsWith("gemini-3") -> 2
            lower.startsWith("gemini-2.5-") -> 3
            lower.startsWith("gemini-2.0-") -> 4
            lower.startsWith("gemini-1.5-") -> 5
            lower.startsWith("gemini-") -> 6
            else -> 7
        }
    }

    private fun chatModelSortPriority(provider: String, id: String): Int {
        val leaf = id.lowercase(Locale.US).substringAfterLast('/')
        if (provider == PROVIDER_DEEPSEEK) {
            return when {
                leaf == "deepseek-chat" -> 0
                leaf == "deepseek-reasoner" -> 1
                leaf.startsWith("deepseek-") -> 2
                else -> 3
            }
        }
        return when {
            leaf == DEFAULT_OPENAI_MODEL -> 0
            leaf.startsWith("gpt-4o") || leaf.startsWith("gpt-4.1") || leaf.startsWith("gpt-5") || leaf.startsWith("gpt-6") -> 1
            leaf.startsWith("o3") || leaf.startsWith("o4") || leaf.startsWith("o1") || leaf.startsWith("o5") -> 2
            leaf.startsWith("deepseek-") || leaf.startsWith("claude-") || leaf.startsWith("gemini-") -> 3
            leaf.startsWith("gpt-") -> 4
            else -> 5
        }
    }

    fun listModels(
        settings: VpnSettings,
        apiKey: String?,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): JSONObject {
        val spec = buildListModelsSpec(settings, apiKey)
        try {
            val proxy = selectProxy(
                endpoint = spec.endpoint,
                localHttpProxyPort = localHttpProxyPort,
                failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            )
            if (spec.provider == PROVIDER_GEMINI) {
                val ids = LinkedHashSet<String>()
                var sawModelsArray = false
                var nextUrl = spec.url
                var pageIndex = 0
                while (pageIndex < MAX_MODEL_PAGES) {
                    val pageSpec = spec.copy(url = nextUrl)
                    val (statusCode, responseBody) = executeHttpGet(
                        spec = pageSpec,
                        proxy = proxy,
                        maxResponseBytes = MAX_MODELS_RESPONSE_BYTES,
                        localHttpProxyPort = localHttpProxyPort,
                        localProxyBasicAuth = localProxyBasicAuth,
                    )
                    if (statusCode !in 200..299) {
                        val errDetail = extractApiErrorMessage(responseBody)
                        val rawErr = if (errDetail.isNotEmpty()) {
                            "HTTP $statusCode: $errDetail"
                        } else {
                            "AI provider returned HTTP $statusCode while listing models"
                        }
                        throw IllegalStateException(redactSecrets(rawErr, apiKey))
                    }
                    // Stream-extract model IDs per page and release the raw JSON buffer immediately.
                    val (pageSawModels, nextPageToken) = extractGeminiPageInto(responseBody, ids)
                    if (pageSawModels) {
                        sawModelsArray = true
                    }
                    if (nextPageToken.isNullOrEmpty()) break
                    val encodedToken = URLEncoder.encode(nextPageToken, "UTF-8")
                    val sep = if (spec.url.contains('?')) '&' else '?'
                    nextUrl = "${spec.url}${sep}pageToken=$encodedToken"
                    pageIndex++
                }
                return finalizeGeminiModels(ids, sawModelsArray)
            }

            val (statusCode, responseBody) = executeHttpGet(
                spec = spec,
                proxy = proxy,
                maxResponseBytes = MAX_MODELS_RESPONSE_BYTES,
                localHttpProxyPort = localHttpProxyPort,
                localProxyBasicAuth = localProxyBasicAuth,
            )
            if (statusCode !in 200..299) {
                val errDetail = extractApiErrorMessage(responseBody)
                val rawErr = if (errDetail.isNotEmpty()) {
                    "HTTP $statusCode: $errDetail"
                } else {
                    "AI provider returned HTTP $statusCode while listing models"
                }
                throw IllegalStateException(redactSecrets(rawErr, apiKey))
            }
            return parseModelsResponse(spec.provider, responseBody)
        } catch (e: Error) {
            throw e
        } catch (t: Throwable) {
            val safeMsg = formatSafeFailureMessage(t, apiKey)
            if (t is IOException) {
                throw IOException(safeMsg)
            }
            throw IllegalStateException(safeMsg)
        }
    }

    private fun validateSameOriginRedirect(nextUrl: URL, expected: NormalizedEndpoint) {
        if (!nextUrl.userInfo.isNullOrEmpty() || nextUrl.authority?.contains('@') == true) {
            throw SecurityException("Refusing redirect with embedded credentials for AI endpoint")
        }
        val rawNextHost = nextUrl.host?.trim().orEmpty()
        if (rawNextHost.contains('%') || (rawNextHost.startsWith("[") != rawNextHost.endsWith("]"))) {
            throw SecurityException("Refusing redirect with malformed or scoped host for AI endpoint")
        }
        val nextScheme = nextUrl.protocol.lowercase(Locale.US)
        val nextHost = rawNextHost.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        val nextPort = if (nextUrl.port != -1) {
            nextUrl.port
        } else if (nextScheme == "https") {
            443
        } else {
            80
        }
        if (nextScheme != expected.scheme ||
            nextHost != expected.host ||
            nextPort != expected.effectivePort
        ) {
            throw SecurityException("Refusing cross-host HTTP redirect for AI endpoint")
        }
    }

    private fun executeHttpGet(
        spec: ListModelsSpec,
        proxy: Proxy,
        maxResponseBytes: Int = MAX_RESPONSE_BYTES,
        localHttpProxyPort: Int = 0,
        localProxyBasicAuth: String? = null,
    ): Pair<Int, String> {
        val usingProxy = proxy !== Proxy.NO_PROXY
        var currentUrl = URL(spec.url)
        var redirects = 0

        while (redirects <= MAX_REDIRECTS) {
            val currentHost = currentUrl.host?.trim()?.lowercase(Locale.US)
                ?.removeSurrounding("[", "]")?.trimEnd('.').orEmpty()
            val verifiedAddresses = if (!spec.endpoint.isLocalhost) {
                resolveAndVerifySafeAddresses(currentHost, usingProxy)
            } else {
                emptyList()
            }
            val useAuthenticatedTunnel = usingProxy &&
                !spec.endpoint.isLocalhost &&
                currentUrl.protocol.equals("https", ignoreCase = true) &&
                localHttpProxyPort in 1..65535 &&
                !localProxyBasicAuth.isNullOrEmpty()
            if (useAuthenticatedTunnel) {
                val reqHeaders = LinkedHashMap<String, String>(spec.headers.size + 1)
                reqHeaders["User-Agent"] = "PrismeConcord/${BuildConfig.VERSION_NAME}"
                reqHeaders.putAll(spec.headers)
                val resp = openTunneledHttpsResponse(
                    url = currentUrl,
                    method = "GET",
                    headers = reqHeaders,
                    bodyBytes = null,
                    localHttpProxyPort = localHttpProxyPort,
                    localProxyBasicAuth = localProxyBasicAuth,
                    connectTimeoutMs = MODELS_TIMEOUT_MS,
                    readTimeoutMs = MODELS_TIMEOUT_MS,
                    allowGzip = true,
                )
                try {
                    val code = resp.statusCode
                    if (code in 301..308) {
                        val location = resp.header("Location")
                            ?: throw IllegalStateException("Redirect missing Location header")
                        val nextUrl = URL(currentUrl, location)
                        validateSameOriginRedirect(nextUrl, spec.endpoint)
                        currentUrl = nextUrl
                        redirects++
                        continue
                    }
                    val text = readBoundedUtf8(resp.bodyStream, maxResponseBytes)
                    return code to text
                } finally {
                    resp.close()
                }
            }
            val conn = (currentUrl.openConnection(proxy) as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = MODELS_TIMEOUT_MS
                readTimeout = MODELS_TIMEOUT_MS
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "PrismeConcord/${BuildConfig.VERSION_NAME}")
                for ((k, v) in spec.headers) {
                    setRequestProperty(k, v)
                }
            }
            if (!usingProxy && !spec.endpoint.isLocalhost) {
                pinDirectHttpsConnection(conn, currentHost, verifiedAddresses, MODELS_TIMEOUT_MS)
            }
            try {
                val code = conn.responseCode
                if (code in 301..308) {
                    val location = conn.getHeaderField("Location")
                        ?: throw IllegalStateException("Redirect missing Location header")
                    val nextUrl = URL(currentUrl, location)
                    validateSameOriginRedirect(nextUrl, spec.endpoint)
                    currentUrl = nextUrl
                    redirects++
                    continue
                }
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = if (stream != null) readBoundedUtf8(stream, maxResponseBytes) else ""
                return code to text
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException("Too many redirects from AI endpoint")
    }

    fun chat(
        settings: VpnSettings,
        apiKey: String?,
        payload: JSONObject,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): JSONObject {
        if (!settings.aiEnabled) {
            throw IllegalStateException("BYOK AI Companion is disabled in Settings")
        }
        val spec = buildRequestSpec(settings, apiKey, payload)
        try {
            val proxy = selectProxy(
                endpoint = spec.endpoint,
                localHttpProxyPort = localHttpProxyPort,
                failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            )
            val (statusCode, responseBody) = executeHttpPost(
                spec = spec,
                proxy = proxy,
                localHttpProxyPort = localHttpProxyPort,
                localProxyBasicAuth = localProxyBasicAuth,
            )
            if (statusCode !in 200..299) {
                val errDetail = extractApiErrorMessage(responseBody)
                val rawErr = if (errDetail.isNotEmpty()) {
                    "HTTP $statusCode: $errDetail"
                } else {
                    "AI provider returned HTTP $statusCode"
                }
                throw IllegalStateException(redactSecrets(rawErr, apiKey))
            }
            return parseProviderResponse(spec.provider, spec.model, responseBody)
        } catch (e: Error) {
            throw e
        } catch (t: Throwable) {
            val safeMsg = formatSafeFailureMessage(t, apiKey)
            if (t is IOException) {
                throw IOException(safeMsg)
            }
            throw IllegalStateException(safeMsg)
        }
    }

    /**
     * Validates [host] against literal SSRF rules, and for direct connections (`!usingProxy`)
     * resolves [host] and verifies every returned [InetAddress] against SSRF / private / Fake-IP /
     * NAT64 / 6to4 / Teredo / ULA blocklists for socket pinning.
     *
     * When [usingProxy] is true, OS DNS resolution is intentionally skipped in the TUN-excluded
     * `:vpn` process so domain names are never leaked in plaintext to ISP DNS outside the tunnel
     * and GFW DNS poisoning / upstream Fake-IP routers cannot block proxied requests.
     */
    internal fun resolveAndVerifySafeAddresses(host: String, usingProxy: Boolean): List<InetAddress> {
        val clean = host.trim().lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (clean.isEmpty() || clean == "localhost" || clean.endsWith(".localhost") || isBlockedHostLiteral(host)) {
            throw SecurityException("Blocked SSRF / restricted host: $host")
        }
        if (usingProxy) {
            return emptyList()
        }
        if (looksLikeIpLiteral(clean)) {
            val ipBytes = parseIpLiteralBytes(clean)
                ?: throw SecurityException("Blocked malformed IP literal: $host")
            val literalAddr = InetAddress.getByAddress(clean, ipBytes)
            if (isBlockedResolvedAddress(literalAddr)) {
                throw SecurityException("Blocked SSRF address resolution for host $host")
            }
            return listOf(literalAddr)
        }
        val addresses = try {
            dnsResolver(clean)
        } catch (t: Throwable) {
            val detail = t.message?.trim()?.takeIf { it.isNotEmpty() } ?: t.javaClass.simpleName
            throw IllegalStateException("Unable to resolve host $host: $detail")
        }
        if (addresses.isEmpty()) {
            throw IllegalStateException("Unable to resolve host $host")
        }
        for (addr in addresses) {
            if (isBlockedResolvedAddress(addr)) {
                throw SecurityException("Blocked SSRF address resolution for host $host")
            }
        }
        return addresses.toList()
    }

    /**
     * Pins a direct (`Proxy.NO_PROXY`) [HttpsURLConnection] to [verifiedAddresses] to eliminate
     * DNS rebinding TOCTOU between validation and TCP connection, while preserving TLS SNI and
     * [HostnameVerifier] against [expectedHost].
     */
    internal fun pinDirectHttpsConnection(
        conn: HttpURLConnection,
        expectedHost: String,
        verifiedAddresses: List<InetAddress>,
        connectTimeoutMs: Int,
    ) {
        if (conn !is HttpsURLConnection || verifiedAddresses.isEmpty()) return
        val delegate = conn.sslSocketFactory ?: (SSLSocketFactory.getDefault() as SSLSocketFactory)
        conn.sslSocketFactory = PinnedHostSslSocketFactory(
            delegate = delegate,
            expectedHost = expectedHost,
            verifiedAddresses = verifiedAddresses,
            connectTimeoutMs = connectTimeoutMs,
        )
        val defaultVerifier = HttpsURLConnection.getDefaultHostnameVerifier()
        conn.hostnameVerifier = HostnameVerifier { _, session ->
            defaultVerifier.verify(expectedHost, session)
        }
    }

    private fun executeHttpPost(
        spec: RequestSpec,
        proxy: Proxy,
        localHttpProxyPort: Int = 0,
        localProxyBasicAuth: String? = null,
    ): Pair<Int, String> {
        val usingProxy = proxy !== Proxy.NO_PROXY
        val bodyBytes = spec.bodyJson.toByteArray(Charsets.UTF_8)
        var currentUrl = URL(spec.url)
        var redirects = 0

        while (redirects <= MAX_REDIRECTS) {
            val currentHost = currentUrl.host?.trim()?.lowercase(Locale.US)
                ?.removeSurrounding("[", "]")?.trimEnd('.').orEmpty()
            val verifiedAddresses = if (!spec.endpoint.isLocalhost) {
                resolveAndVerifySafeAddresses(currentHost, usingProxy)
            } else {
                emptyList()
            }
            val useAuthenticatedTunnel = usingProxy &&
                !spec.endpoint.isLocalhost &&
                currentUrl.protocol.equals("https", ignoreCase = true) &&
                localHttpProxyPort in 1..65535 &&
                !localProxyBasicAuth.isNullOrEmpty()
            if (useAuthenticatedTunnel) {
                val reqHeaders = LinkedHashMap<String, String>(spec.headers.size + 1)
                reqHeaders["User-Agent"] = "PrismeConcord/${BuildConfig.VERSION_NAME}"
                reqHeaders.putAll(spec.headers)
                val resp = openTunneledHttpsResponse(
                    url = currentUrl,
                    method = "POST",
                    headers = reqHeaders,
                    bodyBytes = bodyBytes,
                    localHttpProxyPort = localHttpProxyPort,
                    localProxyBasicAuth = localProxyBasicAuth,
                    connectTimeoutMs = CHAT_CONNECT_TIMEOUT_MS,
                    readTimeoutMs = CHAT_READ_TIMEOUT_MS,
                    allowGzip = true,
                )
                try {
                    val code = resp.statusCode
                    if (code in 301..308) {
                        val location = resp.header("Location")
                            ?: throw IllegalStateException("Redirect missing Location header")
                        val nextUrl = URL(currentUrl, location)
                        validateSameOriginRedirect(nextUrl, spec.endpoint)
                        currentUrl = nextUrl
                        redirects++
                        continue
                    }
                    val text = readBoundedUtf8(resp.bodyStream, MAX_RESPONSE_BYTES)
                    return code to text
                } finally {
                    resp.close()
                }
            }
            val conn = (currentUrl.openConnection(proxy) as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = CHAT_CONNECT_TIMEOUT_MS
                readTimeout = CHAT_READ_TIMEOUT_MS
                instanceFollowRedirects = false
                doOutput = true
                setRequestProperty("User-Agent", "PrismeConcord/${BuildConfig.VERSION_NAME}")
                for ((k, v) in spec.headers) {
                    setRequestProperty(k, v)
                }
                setFixedLengthStreamingMode(bodyBytes.size)
            }
            if (!usingProxy && !spec.endpoint.isLocalhost) {
                pinDirectHttpsConnection(conn, currentHost, verifiedAddresses, CHAT_CONNECT_TIMEOUT_MS)
            }
            try {
                conn.outputStream.use { out ->
                    out.write(bodyBytes)
                    out.flush()
                }
                val code = conn.responseCode
                if (code in 301..308) {
                    val location = conn.getHeaderField("Location")
                        ?: throw IllegalStateException("Redirect missing Location header")
                    val nextUrl = URL(currentUrl, location)
                    validateSameOriginRedirect(nextUrl, spec.endpoint)
                    currentUrl = nextUrl
                    redirects++
                    continue
                }
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = if (stream != null) readBoundedUtf8(stream, MAX_RESPONSE_BYTES) else ""
                return code to text
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException("Too many redirects from AI endpoint")
    }

    private fun readBoundedUtf8(stream: InputStream, maxBytes: Int): String {
        return stream.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8 * 1024)
            var total = 0
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > maxBytes) {
                    val limitMb = (maxBytes / (1024 * 1024)).coerceAtLeast(1)
                    throw IllegalStateException("AI response exceeds $limitMb MiB safety limit")
                }
                out.write(buf, 0, n)
            }
            String(out.toByteArray(), Charsets.UTF_8)
        }
    }

    private fun extractApiErrorMessage(body: String): String {
        if (body.isBlank()) return ""
        return runCatching {
            val obj = JSONObject(body)
            val errObj = obj.optJSONObject("error")
            errObj?.optNullableString("message")
                ?: obj.optNullableString("message")
                ?: ""
        }.getOrDefault("")
    }

    private fun buildCombinedSystemPrompt(settingsPrompt: String, requestPrompt: String?): String {
        val parts = ArrayList<String>(2)
        val req = requestPrompt?.trim().orEmpty()
        if (req.isNotEmpty()) parts.add(req)
        val user = settingsPrompt.trim()
        if (user.isNotEmpty() && !req.contains(user)) parts.add(user)
        return parts.joinToString("\n\n").take(MAX_SYSTEM_PROMPT_CHARS)
    }

    internal fun extractValidatedMessages(arr: JSONArray?): List<Pair<String, String>> {
        if (arr == null || arr.length() == 0) {
            throw IllegalArgumentException("At least one chat message is required")
        }
        val raw = ArrayList<Pair<String, String>>(arr.length().coerceAtMost(MAX_MESSAGES))
        val start = (arr.length() - MAX_MESSAGES).coerceAtLeast(0)
        for (i in start until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val role = when (obj.optNullableString("role")?.lowercase(Locale.US)) {
                "assistant", "model" -> "assistant"
                else -> "user"
            }
            val content = obj.optNullableString("content")?.trim().orEmpty()
            if (content.isNotEmpty()) {
                raw.add(role to content.take(MAX_MESSAGE_CHARS))
            }
        }
        // Drop leading assistant turns after window slicing so Gemini and DeepSeek Reasoner
        // always receive a user-first alternating conversation.
        var firstUserIdx = 0
        while (firstUserIdx < raw.size && raw[firstUserIdx].first == "assistant") {
            firstUserIdx++
        }
        val coalesced = ArrayList<Pair<String, String>>(raw.size - firstUserIdx)
        for (i in firstUserIdx until raw.size) {
            val (role, content) = raw[i]
            if (coalesced.isNotEmpty() && coalesced.last().first == role) {
                val merged = (coalesced.last().second + "\n\n" + content).take(MAX_MESSAGE_CHARS)
                coalesced[coalesced.lastIndex] = role to merged
            } else {
                coalesced.add(role to content)
            }
        }
        if (coalesced.isEmpty()) {
            throw IllegalArgumentException("Chat messages cannot be empty")
        }
        return coalesced
    }

    internal data class RequestSpec(
        val provider: String,
        val model: String,
        val endpoint: NormalizedEndpoint,
        val url: String,
        val headers: Map<String, String>,
        val bodyJson: String,
    )

    internal data class ListModelsSpec(
        val provider: String,
        val endpoint: NormalizedEndpoint,
        val url: String,
        val headers: Map<String, String>,
    )

    internal class PinnedHostSslSocketFactory(
        private val delegate: SSLSocketFactory,
        private val expectedHost: String,
        private val verifiedAddresses: List<InetAddress>,
        private val connectTimeoutMs: Int,
        private val rawSocketSupplier: () -> Socket = ::Socket,
    ) : SSLSocketFactory() {

        init {
            require(verifiedAddresses.isNotEmpty()) {
                "verifiedAddresses must not be empty for $expectedHost"
            }
            for (addr in verifiedAddresses) {
                if (isBlockedResolvedAddress(addr)) {
                    throw SecurityException("Refusing to pin blocked address for $expectedHost")
                }
            }
        }

        override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites

        override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites

        override fun createSocket(): Socket {
            return PinnedConnectSslSocket(
                delegateFactory = delegate,
                expectedHost = expectedHost,
                pinnedAddresses = verifiedAddresses,
                defaultConnectTimeoutMs = connectTimeoutMs,
            )
        }

        override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket {
            val peer = s.inetAddress
            if (peer == null || isBlockedResolvedAddress(peer)) {
                runCatching { s.close() }
                throw SecurityException("Blocked DNS rebinding address while connecting to $expectedHost")
            }
            val effectiveRaw = if (verifiedAddresses.any { it == peer }) {
                s
            } else {
                val prevSoTimeout = runCatching { s.soTimeout }.getOrDefault(0)
                if (autoClose) {
                    runCatching { s.close() }
                }
                openPinnedRawSocket(port = port, soTimeoutMs = prevSoTimeout)
            }
            val effectiveAutoClose = if (effectiveRaw === s) autoClose else true
            val ssl = try {
                delegate.createSocket(
                    effectiveRaw,
                    expectedHost,
                    port,
                    effectiveAutoClose,
                ) as SSLSocket
            } catch (t: Throwable) {
                if (effectiveAutoClose) {
                    runCatching { effectiveRaw.close() }
                }
                throw t
            }
            applySniIfDomain(ssl)
            return ssl
        }

        override fun createSocket(host: String, port: Int): Socket {
            val raw = openPinnedRawSocket(port = port, soTimeoutMs = 0)
            return wrapPinnedRawSocket(raw, port)
        }

        override fun createSocket(
            host: String,
            port: Int,
            localHost: InetAddress,
            localPort: Int,
        ): Socket {
            val raw = openPinnedRawSocket(
                port = port,
                soTimeoutMs = 0,
                localBind = InetSocketAddress(localHost, localPort),
            )
            return wrapPinnedRawSocket(raw, port)
        }

        override fun createSocket(host: InetAddress, port: Int): Socket {
            if (isBlockedResolvedAddress(host)) {
                throw SecurityException("Blocked SSRF socket target for $expectedHost")
            }
            val candidates = orderedCandidatesFor(host)
            val raw = openPinnedRawSocket(port = port, soTimeoutMs = 0, candidates = candidates)
            return wrapPinnedRawSocket(raw, port)
        }

        override fun createSocket(
            address: InetAddress,
            port: Int,
            localAddress: InetAddress,
            localPort: Int,
        ): Socket {
            if (isBlockedResolvedAddress(address)) {
                throw SecurityException("Blocked SSRF socket target for $expectedHost")
            }
            val candidates = orderedCandidatesFor(address)
            val raw = openPinnedRawSocket(
                port = port,
                soTimeoutMs = 0,
                localBind = InetSocketAddress(localAddress, localPort),
                candidates = candidates,
            )
            return wrapPinnedRawSocket(raw, port)
        }

        private fun wrapPinnedRawSocket(raw: Socket, port: Int): SSLSocket {
            val ssl = try {
                delegate.createSocket(raw, expectedHost, port, true) as SSLSocket
            } catch (t: Throwable) {
                runCatching { raw.close() }
                throw t
            }
            applySniIfDomain(ssl)
            return ssl
        }

        private fun orderedCandidatesFor(requested: InetAddress): List<InetAddress> {
            return if (verifiedAddresses.any { it == requested }) {
                val list = ArrayList<InetAddress>(verifiedAddresses.size)
                list.add(requested)
                for (addr in verifiedAddresses) {
                    if (addr != requested) list.add(addr)
                }
                list
            } else {
                verifiedAddresses
            }
        }

        private fun openPinnedRawSocket(
            port: Int,
            soTimeoutMs: Int,
            localBind: InetSocketAddress? = null,
            candidates: List<InetAddress> = verifiedAddresses,
        ): Socket {
            val perAddrTimeout = if (candidates.size > 1 && connectTimeoutMs > 0) {
                (connectTimeoutMs / candidates.size).coerceAtLeast(2_000).coerceAtMost(connectTimeoutMs)
            } else {
                connectTimeoutMs
            }
            var lastFailure: Throwable? = null
            for (addr in candidates) {
                if (isBlockedResolvedAddress(addr)) {
                    throw SecurityException("Blocked SSRF socket target for $expectedHost")
                }
                val raw = rawSocketSupplier()
                try {
                    if (localBind != null) {
                        raw.bind(localBind)
                    }
                    if (soTimeoutMs > 0) {
                        raw.soTimeout = soTimeoutMs
                    }
                    raw.connect(InetSocketAddress(addr, port), perAddrTimeout)
                    return raw
                } catch (e: SecurityException) {
                    runCatching { raw.close() }
                    throw e
                } catch (t: Throwable) {
                    runCatching { raw.close() }
                    if (lastFailure != null && t !== lastFailure) {
                        t.addSuppressed(lastFailure)
                    }
                    lastFailure = t
                }
            }
            throw (lastFailure ?: IOException("Unable to connect to any verified address for $expectedHost"))
        }

        private fun applySniIfDomain(ssl: SSLSocket) {
            if (!looksLikeIpLiteral(expectedHost)) {
                runCatching {
                    val params = ssl.sslParameters ?: SSLParameters()
                    params.serverNames = listOf(SNIHostName(expectedHost))
                    ssl.sslParameters = params
                }
            }
        }
    }

    internal class PinnedConnectSslSocket(
        private val delegateFactory: SSLSocketFactory,
        private val expectedHost: String,
        private val pinnedAddresses: List<InetAddress>,
        private val defaultConnectTimeoutMs: Int = 0,
    ) : SSLSocket() {

        init {
            require(pinnedAddresses.isNotEmpty()) {
                "pinnedAddresses must not be empty for $expectedHost"
            }
            for (addr in pinnedAddresses) {
                if (isBlockedResolvedAddress(addr)) {
                    throw SecurityException("Blocked SSRF address for $expectedHost")
                }
            }
        }

        private var boundLocalAddress: SocketAddress? = null
        private var customTcpNoDelay: Boolean? = null
        private var customSoLinger: Pair<Boolean, Int>? = null
        private var customOobInline: Boolean? = null
        private var customSoTimeout: Int? = null
        private var customSendBufferSize: Int? = null
        private var customReceiveBufferSize: Int? = null
        private var customKeepAlive: Boolean? = null
        private var customTrafficClass: Int? = null
        private var customReuseAddress: Boolean? = null
        private var customPerfPrefs: Triple<Int, Int, Int>? = null
        private var customEnabledCipherSuites: Array<String>? = null
        private var customEnabledProtocols: Array<String>? = null
        private var customUseClientMode: Boolean? = null
        private var customNeedClientAuth: Boolean? = null
        private var customWantClientAuth: Boolean? = null
        private var customEnableSessionCreation: Boolean? = null
        private var customSslParameters: SSLParameters? = null
        private var customAlpnSelector: BiFunction<SSLSocket, MutableList<String>, String>? = null
        private var hasCustomAlpnSelector: Boolean = false
        private val handshakeListeners = ArrayList<HandshakeCompletedListener>()
        private val closed = AtomicBoolean(false)

        @Volatile
        private var inner: SSLSocket = createConfiguredInnerSocket(replaySettings = false)

        private fun applyDefaultSni(targetSocket: SSLSocket) {
            if (!looksLikeIpLiteral(expectedHost)) {
                runCatching {
                    val params = targetSocket.sslParameters ?: SSLParameters()
                    if (params.serverNames.isNullOrEmpty()) {
                        params.serverNames = listOf(SNIHostName(expectedHost))
                        targetSocket.sslParameters = params
                    }
                }
            }
        }

        @SuppressLint("NewApi")
        private fun createConfiguredInnerSocket(replaySettings: Boolean): SSLSocket {
            val sock = delegateFactory.createSocket() as SSLSocket
            try {
                if (replaySettings) {
                    customReuseAddress?.let { sock.reuseAddress = it }
                    customPerfPrefs?.let { (c, l, b) -> sock.setPerformancePreferences(c, l, b) }
                    boundLocalAddress?.let { sock.bind(it) }
                    customTcpNoDelay?.let { sock.tcpNoDelay = it }
                    customSoLinger?.let { (on, linger) -> sock.setSoLinger(on, linger) }
                    customOobInline?.let { sock.oobInline = it }
                    customSoTimeout?.let { sock.soTimeout = it }
                    customSendBufferSize?.let { sock.sendBufferSize = it }
                    customReceiveBufferSize?.let { sock.receiveBufferSize = it }
                    customKeepAlive?.let { sock.keepAlive = it }
                    customTrafficClass?.let { sock.trafficClass = it }
                    customEnabledCipherSuites?.let { sock.enabledCipherSuites = it }
                    customEnabledProtocols?.let { sock.enabledProtocols = it }
                    customUseClientMode?.let { sock.useClientMode = it }
                    customNeedClientAuth?.let { sock.needClientAuth = it }
                    customWantClientAuth?.let { sock.wantClientAuth = it }
                    customEnableSessionCreation?.let { sock.enableSessionCreation = it }
                    customSslParameters?.let { sock.sslParameters = it }
                    if (hasCustomAlpnSelector &&
                        (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
                    ) {
                        sock.handshakeApplicationProtocolSelector = customAlpnSelector
                    }
                    for (listener in handshakeListeners) {
                        sock.addHandshakeCompletedListener(listener)
                    }
                }
                applyDefaultSni(sock)
                return sock
            } catch (t: Throwable) {
                runCatching { sock.close() }
                throw t
            }
        }

        override fun connect(endpoint: SocketAddress?) {
            connect(endpoint, 0)
        }

        override fun connect(endpoint: SocketAddress?, timeout: Int) {
            if (closed.get()) {
                throw SocketException("Socket is closed")
            }
            for (addr in pinnedAddresses) {
                if (isBlockedResolvedAddress(addr)) {
                    throw SecurityException("Blocked SSRF address for $expectedHost")
                }
            }
            if (endpoint !is InetSocketAddress) {
                val activeSock = inner
                if (closed.get()) {
                    runCatching { activeSock.close() }
                    throw SocketException("Socket is closed")
                }
                applyDefaultSni(activeSock)
                activeSock.connect(endpoint, timeout)
                if (closed.get()) {
                    runCatching { activeSock.close() }
                    throw SocketException("Socket is closed")
                }
                return
            }

            val requestedAddr = if (!endpoint.isUnresolved) endpoint.address else null
            if (requestedAddr != null && isBlockedResolvedAddress(requestedAddr)) {
                throw SecurityException("Blocked SSRF address for $expectedHost")
            }
            val candidates = if (requestedAddr != null && pinnedAddresses.any { it == requestedAddr }) {
                val ordered = ArrayList<InetAddress>(pinnedAddresses.size)
                ordered.add(requestedAddr)
                for (addr in pinnedAddresses) {
                    if (addr != requestedAddr) ordered.add(addr)
                }
                ordered
            } else {
                pinnedAddresses
            }

            val baseTimeout = if (timeout > 0) timeout else defaultConnectTimeoutMs
            val perAddrTimeout = if (candidates.size > 1 && baseTimeout > 0) {
                (baseTimeout / candidates.size).coerceAtLeast(2_000).coerceAtMost(baseTimeout)
            } else {
                baseTimeout
            }

            var lastFailure: Throwable? = null
            for ((idx, addr) in candidates.withIndex()) {
                if (closed.get()) {
                    throw SocketException("Socket is closed")
                }
                val activeSock = if (idx > 0) {
                    val fresh = createConfiguredInnerSocket(replaySettings = true)
                    inner = fresh
                    if (closed.get()) {
                        runCatching { fresh.close() }
                        throw SocketException("Socket is closed")
                    }
                    fresh
                } else {
                    val initial = inner
                    if (closed.get()) {
                        runCatching { initial.close() }
                        throw SocketException("Socket is closed")
                    }
                    applyDefaultSni(initial)
                    initial
                }
                try {
                    activeSock.connect(InetSocketAddress(addr, endpoint.port), perAddrTimeout)
                    if (closed.get()) {
                        runCatching { activeSock.close() }
                        throw SocketException("Socket is closed")
                    }
                    return
                } catch (e: SecurityException) {
                    runCatching { activeSock.close() }
                    throw e
                } catch (t: Throwable) {
                    runCatching { activeSock.close() }
                    if (closed.get()) {
                        throw (t as? SocketException ?: SocketException("Socket is closed").apply { initCause(t) })
                    }
                    if (lastFailure != null && t !== lastFailure) {
                        t.addSuppressed(lastFailure)
                    }
                    lastFailure = t
                }
            }
            throw (lastFailure ?: IOException("Unable to connect to any verified address for $expectedHost"))
        }

        override fun bind(bindpoint: SocketAddress?) {
            boundLocalAddress = bindpoint
            inner.bind(bindpoint)
        }
        override fun getInetAddress(): InetAddress? = inner.inetAddress
        override fun getLocalAddress(): InetAddress = inner.localAddress
        override fun getPort(): Int = inner.port
        override fun getLocalPort(): Int = inner.localPort
        override fun getRemoteSocketAddress(): SocketAddress? = inner.remoteSocketAddress
        override fun getLocalSocketAddress(): SocketAddress? = inner.localSocketAddress
        override fun getChannel(): SocketChannel? = inner.channel
        override fun getInputStream(): InputStream = inner.inputStream
        override fun getOutputStream(): OutputStream = inner.outputStream
        override fun setTcpNoDelay(on: Boolean) {
            customTcpNoDelay = on
            inner.tcpNoDelay = on
        }
        override fun getTcpNoDelay(): Boolean = inner.tcpNoDelay
        override fun setSoLinger(on: Boolean, linger: Int) {
            customSoLinger = on to linger
            inner.setSoLinger(on, linger)
        }
        override fun getSoLinger(): Int = inner.soLinger
        override fun sendUrgentData(data: Int) = inner.sendUrgentData(data)
        override fun setOOBInline(on: Boolean) {
            customOobInline = on
            inner.oobInline = on
        }
        override fun getOOBInline(): Boolean = inner.oobInline
        override fun setSoTimeout(timeout: Int) {
            customSoTimeout = timeout
            inner.soTimeout = timeout
        }
        override fun getSoTimeout(): Int = inner.soTimeout
        override fun setSendBufferSize(size: Int) {
            customSendBufferSize = size
            inner.sendBufferSize = size
        }
        override fun getSendBufferSize(): Int = inner.sendBufferSize
        override fun setReceiveBufferSize(size: Int) {
            customReceiveBufferSize = size
            inner.receiveBufferSize = size
        }
        override fun getReceiveBufferSize(): Int = inner.receiveBufferSize
        override fun setKeepAlive(on: Boolean) {
            customKeepAlive = on
            inner.keepAlive = on
        }
        override fun getKeepAlive(): Boolean = inner.keepAlive
        override fun setTrafficClass(tc: Int) {
            customTrafficClass = tc
            inner.trafficClass = tc
        }
        override fun getTrafficClass(): Int = inner.trafficClass
        override fun setReuseAddress(on: Boolean) {
            customReuseAddress = on
            inner.reuseAddress = on
        }
        override fun getReuseAddress(): Boolean = inner.reuseAddress
        override fun close() {
            closed.set(true)
            inner.close()
        }
        override fun shutdownInput() = inner.shutdownInput()
        override fun shutdownOutput() = inner.shutdownOutput()
        override fun isConnected(): Boolean = inner.isConnected
        override fun isBound(): Boolean = inner.isBound
        override fun isClosed(): Boolean = closed.get() || inner.isClosed
        override fun isInputShutdown(): Boolean = inner.isInputShutdown
        override fun isOutputShutdown(): Boolean = inner.isOutputShutdown
        override fun setPerformancePreferences(connectionTime: Int, latency: Int, bandwidth: Int) {
            customPerfPrefs = Triple(connectionTime, latency, bandwidth)
            inner.setPerformancePreferences(connectionTime, latency, bandwidth)
        }

        override fun getSupportedCipherSuites(): Array<String> = inner.supportedCipherSuites
        override fun getEnabledCipherSuites(): Array<String> = inner.enabledCipherSuites
        override fun setEnabledCipherSuites(suites: Array<String>) {
            customEnabledCipherSuites = suites.clone()
            inner.enabledCipherSuites = suites
        }
        override fun getSupportedProtocols(): Array<String> = inner.supportedProtocols
        override fun getEnabledProtocols(): Array<String> = inner.enabledProtocols
        override fun setEnabledProtocols(protocols: Array<String>) {
            customEnabledProtocols = protocols.clone()
            inner.enabledProtocols = protocols
        }
        override fun getSession(): SSLSession = inner.session
        override fun getHandshakeSession(): SSLSession? = inner.handshakeSession
        override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {
            if (listener != null) {
                handshakeListeners.add(listener)
            }
            inner.addHandshakeCompletedListener(listener)
        }
        override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {
            if (listener != null) {
                handshakeListeners.remove(listener)
            }
            inner.removeHandshakeCompletedListener(listener)
        }
        override fun startHandshake() {
            val target = inner
            if (closed.get()) {
                throw SocketException("Socket is closed")
            }
            applyDefaultSni(target)
            target.startHandshake()
        }
        override fun setUseClientMode(mode: Boolean) {
            customUseClientMode = mode
            inner.useClientMode = mode
        }
        override fun getUseClientMode(): Boolean = inner.useClientMode
        override fun setNeedClientAuth(need: Boolean) {
            customNeedClientAuth = need
            if (need) customWantClientAuth = null
            inner.needClientAuth = need
        }
        override fun getNeedClientAuth(): Boolean = inner.needClientAuth
        override fun setWantClientAuth(want: Boolean) {
            customWantClientAuth = want
            if (want) customNeedClientAuth = null
            inner.wantClientAuth = want
        }
        override fun getWantClientAuth(): Boolean = inner.wantClientAuth
        override fun setEnableSessionCreation(flag: Boolean) {
            customEnableSessionCreation = flag
            inner.enableSessionCreation = flag
        }
        override fun getEnableSessionCreation(): Boolean = inner.enableSessionCreation
        override fun getSSLParameters(): SSLParameters = inner.sslParameters
        override fun setSSLParameters(params: SSLParameters?) {
            customSslParameters = params
            inner.sslParameters = params
        }

        @SuppressLint("NewApi")
        override fun getApplicationProtocol(): String? =
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner.applicationProtocol
            } else {
                null
            }

        @SuppressLint("NewApi")
        override fun getHandshakeApplicationProtocol(): String? =
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner.handshakeApplicationProtocol
            } else {
                null
            }

        @SuppressLint("NewApi")
        override fun setHandshakeApplicationProtocolSelector(
            selector: BiFunction<SSLSocket, MutableList<String>, String>?,
        ) {
            customAlpnSelector = selector
            hasCustomAlpnSelector = true
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner.handshakeApplicationProtocolSelector = selector
            }
        }

        @SuppressLint("NewApi")
        override fun getHandshakeApplicationProtocolSelector(): BiFunction<SSLSocket, MutableList<String>, String>? =
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner.handshakeApplicationProtocolSelector
            } else {
                null
            }
    }

    internal class TunneledHttpsResponse(
        val statusCode: Int,
        private val headers: Map<String, String>,
        val bodyStream: InputStream,
        val contentLengthLong: Long,
        private val onClose: () -> Unit,
    ) : Closeable {
        fun header(name: String): String? = headers[name.lowercase(Locale.US)]
        val contentType: String?
            get() = header("content-type")

        override fun close() = onClose()
    }

    /**
     * Executes an HTTPS/1.1 request strictly over a loopback HTTP `CONNECT` tunnel built by
     * [LoopbackConnectProxySslSocketFactory].
     *
     * Guarantees:
     * - Zero OS DNS resolution inside `:vpn` (connects directly to raw `127.0.0.1:<proxyPort>`).
     * - Zero direct TCP connection outside VPN.
     * - `Proxy-Authorization` is sent ONLY during the loopback `CONNECT` handshake and is NEVER
     *   emitted inside the TLS-encrypted inner HTTP request to the origin server.
     * - Preserves TLS SNI and [HostnameVerifier] against the origin hostname across every hop.
     */
    internal fun openTunneledHttpsResponse(
        url: URL,
        method: String,
        headers: Map<String, String>,
        bodyBytes: ByteArray? = null,
        localHttpProxyPort: Int,
        localProxyBasicAuth: String?,
        connectTimeoutMs: Int,
        readTimeoutMs: Int,
        allowGzip: Boolean = true,
        onSocketOpened: ((Socket) -> Unit)? = null,
    ): TunneledHttpsResponse {
        if (!url.protocol.equals("https", ignoreCase = true)) {
            throw SecurityException("Loopback CONNECT tunnel supports HTTPS targets only")
        }
        val cleanMethod = method.trim().uppercase(Locale.US)
        if (cleanMethod.isEmpty() || cleanMethod.any { it.isISOControl() || it.isWhitespace() }) {
            throw IllegalArgumentException("Invalid HTTP method")
        }
        val targetHost = url.host?.trim()?.lowercase(Locale.US)
            ?.removeSurrounding("[", "]")?.trimEnd('.').orEmpty()
        if (targetHost.isEmpty()) {
            throw IllegalArgumentException("Target URL is missing a valid host")
        }
        val targetPort = if (url.port != -1) url.port else 443
        val requestTarget = buildString {
            val rawPath = url.path
            append(if (rawPath.isNullOrEmpty()) "/" else rawPath)
            val rawQuery = url.query
            if (!rawQuery.isNullOrEmpty()) {
                append('?')
                append(rawQuery)
            }
        }
        if (requestTarget.any { it == '\r' || it == '\n' || it.isISOControl() }) {
            throw IllegalArgumentException("Target request path contains illegal control characters")
        }

        val factory = LoopbackConnectProxySslSocketFactory(
            proxyPort = localHttpProxyPort,
            targetHost = targetHost,
            targetPort = targetPort,
            proxyBasicAuthHeader = localProxyBasicAuth,
            connectTimeoutMs = connectTimeoutMs,
            delegate = tunneledSslSocketFactoryProvider(),
        )
        val ssl = factory.openTunneledSslSocket(
            readTimeoutMs = connectTimeoutMs,
            onRawSocketOpened = onSocketOpened,
        )
        try {
            ssl.startHandshake()
            if (!tunneledHostnameVerifier.verify(targetHost, ssl.session)) {
                throw SSLPeerUnverifiedException("Hostname $targetHost not verified")
            }
            if (readTimeoutMs > 0) {
                ssl.soTimeout = readTimeoutMs
            }

            val bracketedHost = if (targetHost.contains(':')) "[$targetHost]" else targetHost
            val hostHeader = if (targetPort == 443) bracketedHost else "$bracketedHost:$targetPort"
            val reqHead = buildString(256) {
                append(cleanMethod).append(' ').append(requestTarget).append(" HTTP/1.1\r\n")
                append("Host: ").append(hostHeader).append("\r\n")
                append("Connection: close\r\n")
                append("Accept-Encoding: ").append(if (allowGzip) "gzip" else "identity").append("\r\n")
                for ((rawName, rawValue) in headers) {
                    val name = rawName.trim()
                    if (name.isEmpty()) continue
                    if (name.lowercase(Locale.US) in FORBIDDEN_INNER_HEADERS) continue
                    if (name.any { it == '\r' || it == '\n' || it == ':' || it.isISOControl() }) continue
                    if (rawValue.any { it == '\r' || it == '\n' || it.isISOControl() }) continue
                    append(name).append(": ").append(rawValue).append("\r\n")
                }
                if (bodyBytes != null) {
                    append("Content-Length: ").append(bodyBytes.size).append("\r\n")
                }
                append("\r\n")
            }
            val out = ssl.outputStream
            out.write(reqHead.toByteArray(Charsets.ISO_8859_1))
            if (bodyBytes != null && bodyBytes.isNotEmpty()) {
                out.write(bodyBytes)
            }
            out.flush()

            val bufferedIn = BufferedInputStream(ssl.inputStream, 8 * 1024)
            var statusCode: Int
            var respHeaders: Map<String, String>
            var interimCount = 0
            while (true) {
                val headBlock = readHttpHeaderBlockStrict(bufferedIn, MAX_INNER_HEADER_BYTES)
                val (parsedCode, _) = parseHttpStatusLine(headBlock)
                val parsedHeaders = parseHttpHeaders(headBlock)
                if (parsedCode in 100..199 && parsedCode != 101) {
                    interimCount++
                    if (interimCount > MAX_INTERIM_RESPONSES) {
                        throw IOException("Too many 1xx interim responses from origin")
                    }
                    continue
                }
                statusCode = parsedCode
                respHeaders = parsedHeaders
                break
            }

            val hasNoBody = cleanMethod == "HEAD" || statusCode == 204 || statusCode == 304 || statusCode in 100..199
            val transferEncoding = respHeaders["transfer-encoding"].orEmpty().lowercase(Locale.US)
            val isChunked = transferEncoding.split(',').any { it.trim() == "chunked" }
            val rawContentLength = respHeaders["content-length"]?.trim()
            val parsedContentLength: Long? = if (!rawContentLength.isNullOrEmpty()) {
                val len = rawContentLength.toLongOrNull()
                if (len == null || len < 0L) {
                    throw IOException("Invalid Content-Length header from origin")
                }
                len
            } else {
                null
            }

            val framedStream: InputStream = when {
                hasNoBody -> ByteArrayInputStream(ByteArray(0))
                isChunked -> ChunkedHttpInputStream(bufferedIn)
                parsedContentLength != null -> FixedLengthHttpInputStream(bufferedIn, parsedContentLength)
                else -> bufferedIn
            }
            val contentEncoding = respHeaders["content-encoding"]?.trim()?.lowercase(Locale.US).orEmpty()
            val isGzip = !hasNoBody &&
                parsedContentLength != 0L &&
                (contentEncoding == "gzip" || contentEncoding == "x-gzip")
            val finalStream: InputStream = if (isGzip) GZIPInputStream(framedStream) else framedStream
            val reportedLength = if (hasNoBody || isChunked || isGzip) -1L else (parsedContentLength ?: -1L)

            return TunneledHttpsResponse(
                statusCode = statusCode,
                headers = respHeaders,
                bodyStream = finalStream,
                contentLengthLong = reportedLength,
                onClose = { runCatching { ssl.close() } },
            )
        } catch (t: Throwable) {
            runCatching { ssl.close() }
            throw t
        }
    }

    internal class LoopbackConnectProxySslSocketFactory(
        private val proxyPort: Int,
        targetHost: String,
        private val targetPort: Int,
        private val proxyBasicAuthHeader: String?,
        private val connectTimeoutMs: Int,
        private val delegate: SSLSocketFactory = SSLSocketFactory.getDefault() as SSLSocketFactory,
    ) : SSLSocketFactory() {

        private val cleanTargetHost: String = targetHost.trim().removeSurrounding("[", "]")

        init {
            require(proxyPort in 1..65535) { "Invalid local proxy port: $proxyPort" }
            require(targetPort in 1..65535) { "Invalid target port: $targetPort" }
            require(cleanTargetHost.isNotEmpty() && cleanTargetHost.none { it.isISOControl() || it.isWhitespace() }) {
                "Invalid target host for loopback CONNECT tunnel"
            }
            if (proxyBasicAuthHeader != null) {
                require(proxyBasicAuthHeader.none { it == '\r' || it == '\n' || it.isISOControl() }) {
                    "Invalid proxy authorization header"
                }
            }
        }

        override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites

        override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites

        internal fun openTunneledSslSocket(
            readTimeoutMs: Int = 0,
            onRawSocketOpened: ((Socket) -> Unit)? = null,
            localBind: SocketAddress? = null,
            overrideConnectTimeoutMs: Int? = null,
        ): SSLSocket {
            val effectiveConnectTimeout = (overrideConnectTimeoutMs ?: connectTimeoutMs).coerceAtLeast(0)
            val authority = formatConnectAuthority(cleanTargetHost, targetPort)
            val raw = Socket()
            onRawSocketOpened?.invoke(raw)
            try {
                if (localBind != null) {
                    raw.bind(localBind)
                }
                // Connect directly via raw 127.0.0.1 IPv4 bytes: zero OS DNS invocations.
                raw.connect(
                    InetSocketAddress(InetAddress.getByAddress(LOOPBACK_IPV4_BYTES), proxyPort),
                    effectiveConnectTimeout,
                )
                if (effectiveConnectTimeout > 0) {
                    raw.soTimeout = effectiveConnectTimeout
                }
                val connectReq = buildString(128) {
                    append("CONNECT ").append(authority).append(" HTTP/1.1\r\n")
                    append("Host: ").append(authority).append("\r\n")
                    if (!proxyBasicAuthHeader.isNullOrEmpty()) {
                        append("Proxy-Authorization: ").append(proxyBasicAuthHeader).append("\r\n")
                    }
                    append("\r\n")
                }
                val out = raw.getOutputStream()
                out.write(connectReq.toByteArray(Charsets.ISO_8859_1))
                out.flush()

                // Read byte-by-byte strictly up to \r\n\r\n so zero TLS bytes are over-read.
                val responseHeader = readHttpHeaderBlockStrict(raw.getInputStream(), MAX_CONNECT_HEADER_BYTES)
                val (statusCode, reason) = parseHttpStatusLine(responseHeader)
                if (statusCode !in 200..299) {
                    val detail = if (reason.isNotEmpty()) "$statusCode $reason" else statusCode.toString()
                    throw IOException("Local VPN proxy CONNECT failed: HTTP $detail")
                }

                val ssl = delegate.createSocket(raw, cleanTargetHost, targetPort, true) as SSLSocket
                try {
                    applySniForHost(ssl, cleanTargetHost)
                    if (readTimeoutMs > 0) {
                        ssl.soTimeout = readTimeoutMs
                    }
                    return ssl
                } catch (t: Throwable) {
                    runCatching { ssl.close() }
                    throw t
                }
            } catch (t: Throwable) {
                runCatching { raw.close() }
                throw t
            }
        }

        override fun createSocket(): Socket {
            return LoopbackConnectSslSocket(this, cleanTargetHost, connectTimeoutMs)
        }

        override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket {
            val prevTimeout = runCatching { s.soTimeout }.getOrDefault(0)
            if (autoClose) {
                runCatching { s.close() }
            }
            return openTunneledSslSocket(readTimeoutMs = prevTimeout)
        }

        override fun createSocket(host: String, port: Int): Socket {
            return openTunneledSslSocket()
        }

        override fun createSocket(
            host: String,
            port: Int,
            localHost: InetAddress,
            localPort: Int,
        ): Socket {
            return openTunneledSslSocket(localBind = InetSocketAddress(localHost, localPort))
        }

        override fun createSocket(host: InetAddress, port: Int): Socket {
            return openTunneledSslSocket()
        }

        override fun createSocket(
            address: InetAddress,
            port: Int,
            localAddress: InetAddress,
            localPort: Int,
        ): Socket {
            return openTunneledSslSocket(localBind = InetSocketAddress(localAddress, localPort))
        }
    }

    private class LoopbackConnectSslSocket(
        private val factory: LoopbackConnectProxySslSocketFactory,
        private val expectedHost: String,
        private val defaultConnectTimeoutMs: Int,
    ) : SSLSocket() {
        private val closed = AtomicBoolean(false)

        @Volatile
        private var inner: SSLSocket? = null

        private var boundLocalAddress: SocketAddress? = null
        private var customTcpNoDelay: Boolean? = null
        private var customSoLinger: Pair<Boolean, Int>? = null
        private var customOobInline: Boolean? = null
        private var customSoTimeout: Int? = null
        private var customSendBufferSize: Int? = null
        private var customReceiveBufferSize: Int? = null
        private var customKeepAlive: Boolean? = null
        private var customTrafficClass: Int? = null
        private var customReuseAddress: Boolean? = null
        private var customEnabledCipherSuites: Array<String>? = null
        private var customEnabledProtocols: Array<String>? = null
        private var customUseClientMode: Boolean? = null
        private var customNeedClientAuth: Boolean? = null
        private var customWantClientAuth: Boolean? = null
        private var customEnableSessionCreation: Boolean? = null
        private var customSslParameters: SSLParameters? = null
        private var customAlpnSelector: BiFunction<SSLSocket, MutableList<String>, String>? = null
        private var hasCustomAlpnSelector: Boolean = false
        private val handshakeListeners = ArrayList<HandshakeCompletedListener>()

        private fun requireInner(): SSLSocket {
            return inner ?: throw SocketException("Socket is not connected")
        }

        @SuppressLint("NewApi")
        private fun applyRecordedSettings(sock: SSLSocket) {
            customReuseAddress?.let { sock.reuseAddress = it }
            customTcpNoDelay?.let { sock.tcpNoDelay = it }
            customSoLinger?.let { (on, linger) -> sock.setSoLinger(on, linger) }
            customOobInline?.let { sock.oobInline = it }
            customSoTimeout?.let { sock.soTimeout = it }
            customSendBufferSize?.let { sock.sendBufferSize = it }
            customReceiveBufferSize?.let { sock.receiveBufferSize = it }
            customKeepAlive?.let { sock.keepAlive = it }
            customTrafficClass?.let { sock.trafficClass = it }
            customEnabledCipherSuites?.let { sock.enabledCipherSuites = it }
            customEnabledProtocols?.let { sock.enabledProtocols = it }
            customUseClientMode?.let { sock.useClientMode = it }
            customNeedClientAuth?.let { sock.needClientAuth = it }
            customWantClientAuth?.let { sock.wantClientAuth = it }
            customEnableSessionCreation?.let { sock.enableSessionCreation = it }
            customSslParameters?.let { sock.sslParameters = it }
            if (hasCustomAlpnSelector &&
                (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            ) {
                sock.handshakeApplicationProtocolSelector = customAlpnSelector
            }
            for (listener in handshakeListeners) {
                sock.addHandshakeCompletedListener(listener)
            }
            applySniForHost(sock, expectedHost)
        }

        override fun connect(endpoint: SocketAddress?) {
            connect(endpoint, 0)
        }

        override fun connect(endpoint: SocketAddress?, timeout: Int) {
            if (closed.get()) {
                throw SocketException("Socket is closed")
            }
            val effectiveTimeout = if (timeout > 0) timeout else defaultConnectTimeoutMs
            val established = factory.openTunneledSslSocket(
                readTimeoutMs = customSoTimeout ?: 0,
                onRawSocketOpened = { raw ->
                    if (closed.get()) {
                        runCatching { raw.close() }
                    }
                },
                localBind = boundLocalAddress,
                overrideConnectTimeoutMs = effectiveTimeout,
            )
            try {
                applyRecordedSettings(established)
            } catch (t: Throwable) {
                runCatching { established.close() }
                throw t
            }
            inner = established
            if (closed.get()) {
                runCatching { established.close() }
                throw SocketException("Socket is closed")
            }
        }

        override fun bind(bindpoint: SocketAddress?) {
            boundLocalAddress = bindpoint
            inner?.bind(bindpoint)
        }

        override fun getInetAddress(): InetAddress? = inner?.inetAddress
        override fun getLocalAddress(): InetAddress = inner?.localAddress ?: InetAddress.getByAddress(LOOPBACK_IPV4_BYTES)
        override fun getPort(): Int = inner?.port ?: 0
        override fun getLocalPort(): Int = inner?.localPort ?: -1
        override fun getRemoteSocketAddress(): SocketAddress? = inner?.remoteSocketAddress
        override fun getLocalSocketAddress(): SocketAddress? = inner?.localSocketAddress ?: boundLocalAddress
        override fun getChannel(): SocketChannel? = inner?.channel
        override fun getInputStream(): InputStream = requireInner().inputStream
        override fun getOutputStream(): OutputStream = requireInner().outputStream
        override fun setTcpNoDelay(on: Boolean) {
            customTcpNoDelay = on
            inner?.tcpNoDelay = on
        }
        override fun getTcpNoDelay(): Boolean = inner?.tcpNoDelay ?: (customTcpNoDelay ?: false)
        override fun setSoLinger(on: Boolean, linger: Int) {
            customSoLinger = on to linger
            inner?.setSoLinger(on, linger)
        }
        override fun getSoLinger(): Int = inner?.soLinger ?: (if (customSoLinger?.first == true) customSoLinger?.second ?: -1 else -1)
        override fun sendUrgentData(data: Int) = requireInner().sendUrgentData(data)
        override fun setOOBInline(on: Boolean) {
            customOobInline = on
            inner?.oobInline = on
        }
        override fun getOOBInline(): Boolean = inner?.oobInline ?: (customOobInline ?: false)
        override fun setSoTimeout(timeout: Int) {
            customSoTimeout = timeout
            inner?.soTimeout = timeout
        }
        override fun getSoTimeout(): Int = inner?.soTimeout ?: (customSoTimeout ?: 0)
        override fun setSendBufferSize(size: Int) {
            customSendBufferSize = size
            inner?.sendBufferSize = size
        }
        override fun getSendBufferSize(): Int = inner?.sendBufferSize ?: (customSendBufferSize ?: 0)
        override fun setReceiveBufferSize(size: Int) {
            customReceiveBufferSize = size
            inner?.receiveBufferSize = size
        }
        override fun getReceiveBufferSize(): Int = inner?.receiveBufferSize ?: (customReceiveBufferSize ?: 0)
        override fun setKeepAlive(on: Boolean) {
            customKeepAlive = on
            inner?.keepAlive = on
        }
        override fun getKeepAlive(): Boolean = inner?.keepAlive ?: (customKeepAlive ?: false)
        override fun setTrafficClass(tc: Int) {
            customTrafficClass = tc
            inner?.trafficClass = tc
        }
        override fun getTrafficClass(): Int = inner?.trafficClass ?: (customTrafficClass ?: 0)
        override fun setReuseAddress(on: Boolean) {
            customReuseAddress = on
            inner?.reuseAddress = on
        }
        override fun getReuseAddress(): Boolean = inner?.reuseAddress ?: (customReuseAddress ?: false)
        override fun close() {
            closed.set(true)
            inner?.close()
        }
        override fun shutdownInput() { inner?.shutdownInput() }
        override fun shutdownOutput() { inner?.shutdownOutput() }
        override fun isConnected(): Boolean = inner?.isConnected == true
        override fun isBound(): Boolean = inner?.isBound == true || boundLocalAddress != null
        override fun isClosed(): Boolean = closed.get() || inner?.isClosed == true
        override fun isInputShutdown(): Boolean = inner?.isInputShutdown == true
        override fun isOutputShutdown(): Boolean = inner?.isOutputShutdown == true
        override fun getSupportedCipherSuites(): Array<String> =
            inner?.supportedCipherSuites ?: factory.supportedCipherSuites
        override fun getEnabledCipherSuites(): Array<String> =
            inner?.enabledCipherSuites ?: (customEnabledCipherSuites?.clone() ?: factory.defaultCipherSuites)
        override fun setEnabledCipherSuites(suites: Array<String>) {
            customEnabledCipherSuites = suites.clone()
            inner?.enabledCipherSuites = suites
        }
        override fun getSupportedProtocols(): Array<String> =
            inner?.supportedProtocols ?: arrayOf("TLSv1.2", "TLSv1.3")
        override fun getEnabledProtocols(): Array<String> =
            inner?.enabledProtocols ?: (customEnabledProtocols?.clone() ?: arrayOf("TLSv1.2", "TLSv1.3"))
        override fun setEnabledProtocols(protocols: Array<String>) {
            customEnabledProtocols = protocols.clone()
            inner?.enabledProtocols = protocols
        }
        override fun getSession(): SSLSession = requireInner().session
        override fun getHandshakeSession(): SSLSession? = inner?.handshakeSession
        override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {
            if (listener != null) handshakeListeners.add(listener)
            inner?.addHandshakeCompletedListener(listener)
        }
        override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {
            if (listener != null) handshakeListeners.remove(listener)
            inner?.removeHandshakeCompletedListener(listener)
        }
        override fun startHandshake() {
            val target = requireInner()
            if (closed.get()) throw SocketException("Socket is closed")
            applySniForHost(target, expectedHost)
            target.startHandshake()
        }
        override fun setUseClientMode(mode: Boolean) {
            customUseClientMode = mode
            inner?.useClientMode = mode
        }
        override fun getUseClientMode(): Boolean = inner?.useClientMode ?: (customUseClientMode ?: true)
        override fun setNeedClientAuth(need: Boolean) {
            customNeedClientAuth = need
            if (need) customWantClientAuth = null
            inner?.needClientAuth = need
        }
        override fun getNeedClientAuth(): Boolean = inner?.needClientAuth ?: (customNeedClientAuth ?: false)
        override fun setWantClientAuth(want: Boolean) {
            customWantClientAuth = want
            if (want) customNeedClientAuth = null
            inner?.wantClientAuth = want
        }
        override fun getWantClientAuth(): Boolean = inner?.wantClientAuth ?: (customWantClientAuth ?: false)
        override fun setEnableSessionCreation(flag: Boolean) {
            customEnableSessionCreation = flag
            inner?.enableSessionCreation = flag
        }
        override fun getEnableSessionCreation(): Boolean =
            inner?.enableSessionCreation ?: (customEnableSessionCreation ?: true)
        override fun getSSLParameters(): SSLParameters =
            inner?.sslParameters ?: (customSslParameters ?: SSLParameters())
        override fun setSSLParameters(params: SSLParameters?) {
            customSslParameters = params
            inner?.sslParameters = params
        }

        @SuppressLint("NewApi")
        override fun getApplicationProtocol(): String? =
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner?.applicationProtocol
            } else {
                null
            }

        @SuppressLint("NewApi")
        override fun getHandshakeApplicationProtocol(): String? =
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner?.handshakeApplicationProtocol
            } else {
                null
            }

        @SuppressLint("NewApi")
        override fun setHandshakeApplicationProtocolSelector(
            selector: BiFunction<SSLSocket, MutableList<String>, String>?,
        ) {
            customAlpnSelector = selector
            hasCustomAlpnSelector = true
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner?.handshakeApplicationProtocolSelector = selector
            }
        }

        @SuppressLint("NewApi")
        override fun getHandshakeApplicationProtocolSelector(): BiFunction<SSLSocket, MutableList<String>, String>? =
            if (Build.VERSION.SDK_INT == 0 || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                inner?.handshakeApplicationProtocolSelector ?: customAlpnSelector
            } else {
                null
            }
    }

    private fun formatConnectAuthority(host: String, port: Int): String {
        val clean = host.trim().removeSurrounding("[", "]")
        return if (clean.contains(':')) "[$clean]:$port" else "$clean:$port"
    }

    private fun applySniForHost(ssl: SSLSocket, host: String) {
        if (!looksLikeIpLiteral(host)) {
            runCatching {
                val params = ssl.sslParameters ?: SSLParameters()
                if (params.serverNames.isNullOrEmpty()) {
                    params.serverNames = listOf(SNIHostName(host))
                    ssl.sslParameters = params
                }
            }
        }
    }

    private fun readHttpHeaderBlockStrict(input: InputStream, maxBytes: Int): String {
        val buf = ByteArrayOutputStream(256)
        var state = 0 // 0=normal, 1=\r, 2=\r\n, 3=\r\n\r
        while (true) {
            val b = input.read()
            if (b < 0) {
                throw EOFException("Connection closed before completing HTTP response headers")
            }
            if (buf.size() >= maxBytes) {
                throw IOException("HTTP response headers exceed $maxBytes bytes")
            }
            buf.write(b)
            state = when (state) {
                0 -> if (b == '\r'.code) 1 else 0
                1 -> if (b == '\n'.code) 2 else if (b == '\r'.code) 1 else 0
                2 -> if (b == '\r'.code) 3 else 0
                3 -> if (b == '\n'.code) {
                    return String(buf.toByteArray(), Charsets.ISO_8859_1)
                } else if (b == '\r'.code) {
                    1
                } else {
                    0
                }
                else -> 0
            }
        }
    }

    private fun parseHttpStatusLine(headerBlock: String): Pair<Int, String> {
        val firstLine = headerBlock.substringBefore("\r\n").trim()
        if (!firstLine.startsWith("HTTP/", ignoreCase = true)) {
            throw IOException("Malformed HTTP status line: ${firstLine.take(64)}")
        }
        val firstSpace = firstLine.indexOf(' ')
        if (firstSpace <= 0) {
            throw IOException("Malformed HTTP status line: ${firstLine.take(64)}")
        }
        val rest = firstLine.substring(firstSpace + 1).trimStart()
        val secondSpace = rest.indexOf(' ')
        val codeStr = if (secondSpace >= 0) rest.substring(0, secondSpace) else rest
        val reason = if (secondSpace >= 0) rest.substring(secondSpace + 1).trim() else ""
        val code = codeStr.toIntOrNull()
            ?: throw IOException("Invalid HTTP status code: ${firstLine.take(64)}")
        return code to reason
    }

    private fun parseHttpHeaders(headerBlock: String): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        val lines = headerBlock.split("\r\n")
        for (i in 1 until lines.size) {
            val line = lines[i]
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon <= 0) continue
            val key = line.substring(0, colon).trim().lowercase(Locale.US)
            val value = line.substring(colon + 1).trim()
            if (key == "content-length") {
                val existing = result[key]
                if (existing != null && existing != value) {
                    throw IOException("Conflicting Content-Length headers from origin")
                }
                result[key] = value
            } else if (key == "transfer-encoding" && result.containsKey(key)) {
                result[key] = "${result[key]}, $value"
            } else if (!result.containsKey(key)) {
                result[key] = value
            }
        }
        return result
    }

    private class FixedLengthHttpInputStream(
        private val source: InputStream,
        private var remaining: Long,
    ) : InputStream() {
        private val singleByte = ByteArray(1)

        override fun read(): Int {
            val n = read(singleByte, 0, 1)
            return if (n < 0) -1 else (singleByte[0].toInt() and 0xFF)
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (len == 0) return 0
            if (remaining <= 0L) return -1
            val toRead = minOf(len.toLong(), remaining).toInt()
            val n = source.read(b, off, toRead)
            if (n < 0) {
                throw EOFException("Truncated HTTP response body ($remaining bytes missing)")
            }
            remaining -= n.toLong()
            return n
        }
    }

    private class ChunkedHttpInputStream(
        private val source: InputStream,
    ) : InputStream() {
        private val singleByte = ByteArray(1)
        private var remainingInChunk: Long = 0L
        private var eof: Boolean = false

        override fun read(): Int {
            val n = read(singleByte, 0, 1)
            return if (n < 0) -1 else (singleByte[0].toInt() and 0xFF)
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (len == 0) return 0
            if (eof) return -1
            if (remainingInChunk == 0L) {
                val sizeLine = readCrLfLine()
                val sizeHex = sizeLine.substringBefore(';').trim()
                val nextSize = sizeHex.toLongOrNull(16)
                    ?: throw IOException("Malformed HTTP chunk size: ${sizeLine.take(32)}")
                if (nextSize < 0L) {
                    throw IOException("Negative HTTP chunk size")
                }
                if (nextSize == 0L) {
                    while (readCrLfLine().isNotEmpty()) {
                        // Drain optional chunk trailers until empty line.
                    }
                    eof = true
                    return -1
                }
                remainingInChunk = nextSize
            }
            val toRead = minOf(len.toLong(), remainingInChunk).toInt()
            val n = source.read(b, off, toRead)
            if (n < 0) {
                throw EOFException("Truncated HTTP chunked response body")
            }
            remainingInChunk -= n.toLong()
            if (remainingInChunk == 0L) {
                val cr = source.read()
                val lf = source.read()
                if (cr != '\r'.code || lf != '\n'.code) {
                    throw IOException("Malformed HTTP chunk terminator")
                }
            }
            return n
        }

        private fun readCrLfLine(): String {
            val buf = ByteArrayOutputStream(32)
            while (true) {
                val b = source.read()
                if (b < 0) {
                    throw EOFException("Unexpected EOF while reading HTTP chunk header")
                }
                if (b == '\r'.code) {
                    val lf = source.read()
                    if (lf != '\n'.code) {
                        throw IOException("Malformed CRLF in HTTP chunk header")
                    }
                    return String(buf.toByteArray(), Charsets.ISO_8859_1)
                }
                if (buf.size() >= MAX_CHUNK_LINE_BYTES) {
                    throw IOException("HTTP chunk header line exceeds $MAX_CHUNK_LINE_BYTES bytes")
                }
                buf.write(b)
            }
        }
    }
}
