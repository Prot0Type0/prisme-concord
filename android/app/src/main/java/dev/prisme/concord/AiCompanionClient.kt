package dev.prisme.concord

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.util.Locale

/**
 * Native HTTPS BYOK LLM client supporting OpenAI-compatible (`/chat/completions`) and
 * Google Gemini (`/v1beta/models/<model>:generateContent`) protocols.
 *
 * Security invariants:
 * - Runs strictly on `Dispatchers.IO` inside `:vpn` so API keys never enter the WebView process
 *   and `web/index.html` retains its strict `script-src 'self'` CSP with zero third-party origins.
 * - Requires `https://` for all remote hosts; permits `http://` ONLY for `127.0.0.1` / `localhost`.
 * - Rejects embedded userinfo (`@`), non-HTTP(S) schemes, cloud metadata IPs (`169.254.169.254`,
 *   `::ffff:169.254.169.254`, `169.254.0.0/16`, `metadata.google.internal`), link-local IPv6,
 *   non-standard hex/octal/integer IPv4 encodings, and cross-host HTTP redirects.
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
        if (uri.rawUserInfo != null || uri.userInfo != null) {
            throw SecurityException("Embedded credentials in AI base URL are forbidden")
        }
        if (uri.rawQuery != null || uri.rawFragment != null) {
            throw IllegalArgumentException("AI base URL must not contain query parameters or fragments")
        }

        val rawHost = uri.host?.trim()?.lowercase(Locale.US)?.removeSurrounding("[", "]")?.trimEnd('.')
            ?: throw IllegalArgumentException("AI base URL is missing a valid host")
        if (rawHost.isEmpty()) {
            throw IllegalArgumentException("AI base URL is missing a valid host")
        }

        val isLocal = rawHost == "127.0.0.1" || rawHost == "localhost"
        when (scheme) {
            "https" -> Unit
            "http" -> {
                if (!isLocal) {
                    throw SecurityException(
                        "HTTPS is required for remote AI endpoints (HTTP is permitted only for 127.0.0.1 / localhost)",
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

    private val INTERNAL_HOST_SUFFIXES = listOf(
        ".localhost",
        ".local",
        ".lan",
        ".internal",
        ".home.arpa",
        ".ts.net",
    )

    internal fun isBlockedHostLiteral(host: String): Boolean {
        val clean = host.trim().lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (clean.isEmpty()) return true
        if (clean in METADATA_HOSTS) return true
        if (clean == "0.0.0.0" || clean == "::" || clean == "::1") return true
        if (INTERNAL_HOST_SUFFIXES.any { clean.endsWith(it) }) return true
        if (clean.startsWith("169.254.") || clean.contains("169.254.169.254")) return true
        if (clean.startsWith("::ffff:169.254.") || clean.startsWith("::ffff:a9fe:")) return true
        if (clean.startsWith("fe80:") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) {
            return true
        }
        // Reject non-standard IPv4 encodings (single integer, short form like 127.1, hex 0x..., octal 0177...).
        if (isNonStandardIpv4Literal(clean)) {
            return true
        }
        // Check numeric IPv4 / IPv6 literals directly without DNS resolution.
        if (looksLikeIpLiteral(clean)) {
            val addr = runCatching { InetAddress.getByName(clean) }.getOrNull()
            if (addr != null && isBlockedResolvedAddress(addr)) {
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
            // IPv6 Unique Local Addresses (fc00::/7)
            if ((b0 and 0xFE) == 0xFC) return true
            // IPv6 Link-Local (fe80::/10)
            if (b0 == 0xFE && (b1 and 0xC0) == 0x80) return true
            // Discard-Only Address Block (100::/64)
            if (b0 == 0x01 && b1 == 0x00 && (2 until 8).all { bytes[it] == 0.toByte() }) return true
            // Local-use NAT64 (64:ff9b:1::/48, RFC 8215)
            if (b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B &&
                bytes[4] == 0x00.toByte() && bytes[5] == 0x01.toByte()
            ) {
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
            // Teredo (2001:0000::/32) -> obfuscated IPv4 client in bytes[12..15] XOR 0xFF
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00) {
                if (isBlockedIpv4Bytes(
                        (bytes[12].toInt() and 0xFF) xor 0xFF,
                        (bytes[13].toInt() and 0xFF) xor 0xFF,
                        (bytes[14].toInt() and 0xFF) xor 0xFF,
                        (bytes[15].toInt() and 0xFF) xor 0xFF,
                    )
                ) {
                    return true
                }
            }
        }
        return false
    }

    internal fun selectProxy(endpoint: NormalizedEndpoint, localHttpProxyPort: Int): Proxy {
        if (!endpoint.isLocalhost && localHttpProxyPort in 1..65535) {
            return Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", localHttpProxyPort))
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

    private fun looksLikeIpLiteral(host: String): Boolean {
        return host.contains(':') || host.all { it in '0'..'9' || it == '.' }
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
        // Never transmit a stored cloud API key over cleartext http://127.0.0.1 / localhost loopback.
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

    internal fun parseGeminiModelsPages(rawPages: List<String>): JSONObject {
        val ids = LinkedHashSet<String>()
        var sawModelsArray = false
        for (rawPage in rawPages) {
            val json = JSONObject(rawPage)
            val modelsArr = json.optJSONArray("models") ?: continue
            sawModelsArray = true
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
        }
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
    ): JSONObject {
        val spec = buildListModelsSpec(settings, apiKey)
        val proxy = selectProxy(spec.endpoint, localHttpProxyPort)
        val usingProxy = proxy !== Proxy.NO_PROXY
        try {
            if (!spec.endpoint.isLocalhost) {
                verifyResolvedAddressesSafe(spec.endpoint.host, usingProxy)
            }
            if (spec.provider == PROVIDER_GEMINI) {
                val pages = ArrayList<String>(MAX_MODEL_PAGES)
                var nextUrl = spec.url
                var pageIndex = 0
                while (pageIndex < MAX_MODEL_PAGES) {
                    val pageSpec = spec.copy(url = nextUrl)
                    val (statusCode, responseBody) = executeHttpGet(pageSpec, proxy, MAX_MODELS_RESPONSE_BYTES)
                    if (statusCode !in 200..299) {
                        val errDetail = extractApiErrorMessage(responseBody)
                        val rawErr = if (errDetail.isNotEmpty()) {
                            "HTTP $statusCode: $errDetail"
                        } else {
                            "AI provider returned HTTP $statusCode while listing models"
                        }
                        throw IllegalStateException(redactSecrets(rawErr, apiKey))
                    }
                    pages.add(responseBody)
                    val nextPageToken = runCatching {
                        JSONObject(responseBody).optNullableString("nextPageToken")?.trim()
                    }.getOrNull()
                    if (nextPageToken.isNullOrEmpty()) break
                    val encodedToken = URLEncoder.encode(nextPageToken, "UTF-8")
                    val sep = if (spec.url.contains('?')) '&' else '?'
                    nextUrl = "${spec.url}${sep}pageToken=$encodedToken"
                    pageIndex++
                }
                return parseGeminiModelsPages(pages)
            }

            val (statusCode, responseBody) = executeHttpGet(spec, proxy, MAX_MODELS_RESPONSE_BYTES)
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
        } catch (t: Throwable) {
            val safeMsg = redactSecrets(t.message, apiKey)
            throw IllegalStateException(safeMsg)
        }
    }

    private fun validateSameOriginRedirect(nextUrl: URL, expected: NormalizedEndpoint) {
        if (!nextUrl.userInfo.isNullOrEmpty()) {
            throw SecurityException("Refusing redirect with embedded credentials for AI endpoint")
        }
        val nextScheme = nextUrl.protocol.lowercase(Locale.US)
        val nextHost = nextUrl.host.trim().lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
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
    ): Pair<Int, String> {
        var currentUrl = URL(spec.url)
        var redirects = 0

        while (redirects <= MAX_REDIRECTS) {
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
    ): JSONObject {
        if (!settings.aiEnabled) {
            throw IllegalStateException("BYOK AI Companion is disabled in Settings")
        }
        val spec = buildRequestSpec(settings, apiKey, payload)
        val proxy = selectProxy(spec.endpoint, localHttpProxyPort)
        val usingProxy = proxy !== Proxy.NO_PROXY
        try {
            // Verify local DNS resolution never rebinds to link-local, loopback, RFC1918, Fake-IP,
            // NAT64/6to4, or ULA addresses. Direct connections fail closed on DNS error; proxied
            // connections still block any private ISP answer while allowing censored domains to
            // resolve through the remote proxy node.
            if (!spec.endpoint.isLocalhost) {
                verifyResolvedAddressesSafe(spec.endpoint.host, usingProxy)
            }
            val (statusCode, responseBody) = executeHttpPost(spec, proxy)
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
        } catch (t: Throwable) {
            val safeMsg = redactSecrets(t.message, apiKey)
            throw IllegalStateException(safeMsg)
        }
    }

    private fun verifyResolvedAddressesSafe(host: String, usingProxy: Boolean) {
        val addresses = try {
            InetAddress.getAllByName(host)
        } catch (t: Throwable) {
            if (!usingProxy) {
                throw IllegalStateException("Unable to resolve host $host: ${t.message}")
            }
            return
        }
        for (addr in addresses) {
            if (isBlockedResolvedAddress(addr)) {
                throw SecurityException("Blocked SSRF address resolution for host $host")
            }
        }
    }

    private fun executeHttpPost(spec: RequestSpec, proxy: Proxy): Pair<Int, String> {
        val bodyBytes = spec.bodyJson.toByteArray(Charsets.UTF_8)
        var currentUrl = URL(spec.url)
        var redirects = 0

        while (redirects <= MAX_REDIRECTS) {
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
}
