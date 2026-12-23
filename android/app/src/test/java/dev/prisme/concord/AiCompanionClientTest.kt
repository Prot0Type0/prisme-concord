package dev.prisme.concord

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketException
import java.net.SocketTimeoutException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.function.BiFunction
import java.util.zip.GZIPOutputStream
import javax.net.ssl.HandshakeCompletedListener
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

class AiCompanionClientTest {

    @Test
    fun allowsHttpsAndExplicitLocalhostWhileRejectingSsrfAndCleartext() {
        val openAiDefault = AiCompanionClient.validateAndNormalizeBaseUrl("", "openai")
        assertEquals("https://api.openai.com/v1", openAiDefault.baseUrl)
        assertFalse(openAiDefault.isLocalhost)

        val geminiDefault = AiCompanionClient.validateAndNormalizeBaseUrl("", "gemini")
        assertEquals("https://generativelanguage.googleapis.com", geminiDefault.baseUrl)
        assertFalse(geminiDefault.isLocalhost)

        val ollamaLocalIp = AiCompanionClient.validateAndNormalizeBaseUrl("http://127.0.0.1:11434/v1/", "openai")
        assertEquals("http://127.0.0.1:11434/v1", ollamaLocalIp.baseUrl)
        assertTrue(ollamaLocalIp.isLocalhost)

        val ollamaLocalhost = AiCompanionClient.validateAndNormalizeBaseUrl("http://localhost:11434/v1", "openai")
        assertTrue(ollamaLocalhost.isLocalhost)

        val ollamaIpv6Loopback = AiCompanionClient.validateAndNormalizeBaseUrl("http://[::1]:11434/v1/", "openai")
        assertEquals("http://[::1]:11434/v1", ollamaIpv6Loopback.baseUrl)
        assertTrue(ollamaIpv6Loopback.isLocalhost)
        assertEquals("::1", ollamaIpv6Loopback.host)

        val blockedUrls = listOf(
            "http://api.openai.com/v1",
            "http://example.com/v1",
            "https://user:pass@api.openai.com/v1",
            "https://169.254.169.254/latest/meta-data",
            "https://[::ffff:169.254.169.254]/latest/meta-data",
            "https://metadata.google.internal/computeMetadata/v1",
            "https://[fe80::1]/v1",
            "https://[fc00::1]/v1",
            "https://[fd12:3456::1]/v1",
            "https://10.0.0.1/v1",
            "https://172.16.0.1/v1",
            "https://192.168.1.1/v1",
            "https://0.0.0.0/v1",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://api.openai.com/v1?key=leak",
        )
        for (url in blockedUrls) {
            var rejected = false
            try {
                AiCompanionClient.validateAndNormalizeBaseUrl(url, "openai")
            } catch (_: RuntimeException) {
                rejected = true
            }
            assertTrue("Must reject SSRF/unsafe URL: $url", rejected)
        }
    }

    @Test
    fun buildsGeminiHeaderAuthWithoutQueryKeyAndParsesResponse() {
        val settings = VpnSettings(
            aiEnabled = true,
            aiProvider = "gemini",
            aiBaseUrl = "",
            aiModel = "gemini-2.5-flash",
            aiSystemPrompt = "Be concise.",
        )
        val payload = JSONObject()
            .put("systemPrompt", "Diagnostic context.")
            .put(
                "messages",
                JSONArray().put(
                    JSONObject().put("role", "user").put("content", "Check latency"),
                ),
            )

        val dummyKey = "AIza" + "SyDummyUnitTestKeyValue1234567890"
        val spec = AiCompanionClient.buildRequestSpec(settings, dummyKey, payload)
        assertEquals(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
            spec.url,
        )
        assertFalse("Gemini URL must NEVER contain API key in query string", spec.url.contains(dummyKey))
        assertFalse("Gemini URL must NEVER contain ?key=", spec.url.contains("key="))
        assertEquals(dummyKey, spec.headers["x-goog-api-key"])

        val bodyJson = JSONObject(spec.bodyJson)
        assertTrue(bodyJson.has("systemInstruction"))
        assertEquals(1, bodyJson.getJSONArray("contents").length())

        val mockGeminiResp = JSONObject()
            .put(
                "candidates",
                JSONArray().put(
                    JSONObject().put(
                        "content",
                        JSONObject().put(
                            "parts",
                            JSONArray().put(JSONObject().put("text", "Tunnel latency looks healthy.")),
                        ),
                    ),
                ),
            )
            .put(
                "usageMetadata",
                JSONObject().put("promptTokenCount", 42).put("candidatesTokenCount", 12),
            )
            .toString()

        val parsed = AiCompanionClient.parseProviderResponse("gemini", "gemini-2.5-flash", mockGeminiResp)
        assertEquals("Tunnel latency looks healthy.", parsed.getString("reply"))
        assertEquals("Tunnel latency looks healthy.", parsed.getString("text"))
        assertEquals(42, parsed.getJSONObject("usage").getInt("promptTokens"))
        assertEquals(12, parsed.getJSONObject("usage").getInt("completionTokens"))
    }

    @Test
    fun buildsOpenAiCompatibleSpecRejectsModelPathInjectionAndRedactsSecrets() {
        val settings = VpnSettings(
            aiEnabled = true,
            aiProvider = "openai",
            aiBaseUrl = "https://openrouter.example.com/api/v1",
            aiModel = "gpt-4o-mini",
        )
        val payload = JSONObject()
            .put("provider", "gemini") // must be ignored in favor of persisted settings.aiProvider
            .put("baseUrl", "https://attacker.example.com/steal") // must be ignored in favor of persisted settings.aiBaseUrl
            .put(
                "messages",
                JSONArray().put(JSONObject().put("role", "user").put("content", "Hello")),
            )

        val dummyKey = "sk-" + "test-unit-secret-key-987654321"
        val spec = AiCompanionClient.buildRequestSpec(settings, dummyKey, payload)
        assertEquals("openai", spec.provider)
        assertEquals("https://openrouter.example.com/api/v1/chat/completions", spec.url)
        assertEquals("Bearer $dummyKey", spec.headers["Authorization"])

        // Plaintext http://127.0.0.1 / localhost / [::1] must NEVER receive the stored cloud API key!
        val localSettings = VpnSettings(
            aiEnabled = true,
            aiProvider = "openai",
            aiBaseUrl = "http://127.0.0.1:11434/v1",
            aiModel = "llama3",
        )
        val localSpec = AiCompanionClient.buildRequestSpec(
            localSettings,
            dummyKey,
            JSONObject().put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", "Hi"))),
        )
        assertFalse("Cleartext localhost must NOT receive Authorization header", localSpec.headers.containsKey("Authorization"))

        val localIpv6Spec = AiCompanionClient.buildRequestSpec(
            VpnSettings(aiEnabled = true, aiProvider = "openai", aiBaseUrl = "http://[::1]:11434/v1", aiModel = "llama3"),
            dummyKey,
            JSONObject().put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", "Hi"))),
        )
        assertFalse("Cleartext [::1] must NOT receive Authorization header", localIpv6Spec.headers.containsKey("Authorization"))

        val localGeminiSettings = VpnSettings(
            aiEnabled = true,
            aiProvider = "gemini",
            aiBaseUrl = "http://localhost:11434",
            aiModel = "gemini-2.5-flash",
        )
        val localGeminiSpec = AiCompanionClient.buildRequestSpec(
            localGeminiSettings,
            dummyKey,
            JSONObject().put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", "Hi"))),
        )
        assertFalse("Cleartext localhost must NOT receive x-goog-api-key header", localGeminiSpec.headers.containsKey("x-goog-api-key"))

        // Proxy selection: remote routes via 127.0.0.1:<mixedPort>; localhost or mixedPort=0 (when failClosed=false) stays direct
        val remoteProxy = AiCompanionClient.selectProxy(spec.endpoint, 7890)
        assertEquals(Proxy.Type.HTTP, remoteProxy.type())
        assertEquals(InetSocketAddress("127.0.0.1", 7890), remoteProxy.address())
        assertEquals(Proxy.NO_PROXY, AiCompanionClient.selectProxy(spec.endpoint, 0))
        assertEquals(Proxy.NO_PROXY, AiCompanionClient.selectProxy(localSpec.endpoint, 7890))

        // DNS rebinding guard: RFC1918 & IPv6 ULA must be blocked for remote hosts
        for (privateIp in listOf("10.0.0.5", "172.16.1.2", "192.168.1.50", "169.254.169.254", "fc00::1", "fd12:3456::1")) {
            assertTrue(
                "$privateIp must be blocked by isBlockedResolvedAddress",
                AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName(privateIp)),
            )
        }
        assertFalse(AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName("1.1.1.1")))

        val mockOpenAiResp = JSONObject()
            .put("model", "gpt-4o-mini")
            .put(
                "choices",
                JSONArray().put(
                    JSONObject().put(
                        "message",
                        JSONObject().put("role", "assistant").put("content", "Ready to help."),
                    ),
                ),
            )
            .put("usage", JSONObject().put("prompt_tokens", 18).put("completion_tokens", 6))
            .toString()
        val parsed = AiCompanionClient.parseProviderResponse("openai", "gpt-4o-mini", mockOpenAiResp)
        assertEquals("Ready to help.", parsed.getString("reply"))
        assertEquals("Ready to help.", parsed.getString("text"))
        assertEquals(18, parsed.getJSONObject("usage").getInt("promptTokens"))

        // Model injection into Gemini path must be rejected
        var rejectedModel = false
        try {
            AiCompanionClient.normalizeModel("../evil?key=1", "gemini")
        } catch (_: IllegalArgumentException) {
            rejectedModel = true
        }
        assertTrue("Path traversal model must be rejected", rejectedModel)

        // Secret redaction
        val leakedGemini = "AIza" + "SyAnotherLeak1234567890"
        val rawErr = "Upstream rejected Bearer $dummyKey and key=$dummyKey and $leakedGemini"
        val redacted = AiCompanionClient.redactSecrets(rawErr, dummyKey)
        assertFalse(redacted.contains(dummyKey))
        assertFalse(redacted.contains("AIza" + "SyAnotherLeak"))
        assertTrue(redacted.contains("[REDACTED]"))
    }

    @Test
    fun supportsDeepSeekDefaultsReasonerResponseAndModelListingSpecsAndFilters() {
        val dsEndpoint = AiCompanionClient.validateAndNormalizeBaseUrl("", "deepseek")
        assertEquals("https://api.deepseek.com/v1", dsEndpoint.baseUrl)
        assertEquals("deepseek-chat", AiCompanionClient.normalizeModel("", "deepseek"))

        val dsSettings = VpnSettings(
            aiEnabled = true,
            aiProvider = "deepseek",
            aiBaseUrl = "",
            aiModel = "",
        )
        val dummyKey = "sk-" + "deepseek-unit-test-key-123456"
        val dsSpec = AiCompanionClient.buildRequestSpec(
            dsSettings,
            dummyKey,
            JSONObject().put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", "Hi"))),
        )
        assertEquals("deepseek", dsSpec.provider)
        assertEquals("deepseek-chat", dsSpec.model)
        assertEquals("https://api.deepseek.com/v1/chat/completions", dsSpec.url)
        assertEquals("Bearer $dummyKey", dsSpec.headers["Authorization"])

        // DeepSeek reasoner response coexisting with reasoning_content must safely extract content
        val reasonerBody = JSONObject()
            .put("model", "deepseek-reasoner")
            .put(
                "choices",
                JSONArray().put(
                    JSONObject().put(
                        "message",
                        JSONObject()
                            .put("role", "assistant")
                            .put("reasoning_content", "internal chain of thought...")
                            .put("content", "Final concise recommendation."),
                    ),
                ),
            )
            .toString()
        val parsedReasoner = AiCompanionClient.parseProviderResponse("deepseek", "deepseek-reasoner", reasonerBody)
        assertEquals("Final concise recommendation.", parsedReasoner.getString("reply"))
        assertEquals("Final concise recommendation.", parsedReasoner.getString("text"))
        assertEquals("deepseek", parsedReasoner.getString("provider"))

        // Model listing request specs (OpenAI / DeepSeek / Gemini header-only / plaintext localhost no-key)
        val dsModelsSpec = AiCompanionClient.buildListModelsSpec(dsSettings, dummyKey)
        assertEquals("https://api.deepseek.com/v1/models", dsModelsSpec.url)
        assertEquals("Bearer $dummyKey", dsModelsSpec.headers["Authorization"])
        assertEquals(Proxy.Type.HTTP, AiCompanionClient.selectProxy(dsModelsSpec.endpoint, 7890).type())

        val geminiListKey = "AIza" + "SyUnitTestGeminiKey999999999"
        val geminiModelsSpec = AiCompanionClient.buildListModelsSpec(
            VpnSettings(aiProvider = "gemini"),
            geminiListKey,
        )
        assertEquals("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", geminiModelsSpec.url)
        assertFalse(geminiModelsSpec.url.contains("key="))
        assertEquals(geminiListKey, geminiModelsSpec.headers["x-goog-api-key"])

        val localModelsSpec = AiCompanionClient.buildListModelsSpec(
            VpnSettings(aiProvider = "openai", aiBaseUrl = "http://127.0.0.1:11434/v1"),
            dummyKey,
        )
        assertEquals("http://127.0.0.1:11434/v1/models", localModelsSpec.url)
        assertFalse(localModelsSpec.headers.containsKey("Authorization"))
        assertEquals(Proxy.NO_PROXY, AiCompanionClient.selectProxy(localModelsSpec.endpoint, 7890))

        // OpenAI / DeepSeek model list filtering & chat-first sorting
        val openAiModelsBody = JSONObject()
            .put(
                "data",
                JSONArray()
                    .put(JSONObject().put("id", "text-embedding-3-large"))
                    .put(JSONObject().put("id", "whisper-1"))
                    .put(JSONObject().put("id", "tts-1-hd"))
                    .put(JSONObject().put("id", "dall-e-3"))
                    .put(JSONObject().put("id", "gpt-4o"))
                    .put(JSONObject().put("id", "gpt-4o-mini"))
                    .put(JSONObject().put("id", "o4-mini")),
            )
            .toString()
        val parsedOpenAiModels = AiCompanionClient.parseModelsResponse("openai", openAiModelsBody)
        val openAiList = (0 until parsedOpenAiModels.getJSONArray("models").length())
            .map { parsedOpenAiModels.getJSONArray("models").getString(it) }
        assertEquals(listOf("gpt-4o-mini", "gpt-4o", "o4-mini"), openAiList)

        // If every model would be filtered out, fall back to returning all valid IDs
        val onlyEmbeddingBody = JSONObject()
            .put("data", JSONArray().put(JSONObject().put("id", "text-embedding-3-small")))
            .toString()
        val fallbackModels = AiCompanionClient.parseModelsResponse("openai", onlyEmbeddingBody)
        assertEquals(1, fallbackModels.getJSONArray("models").length())
        assertEquals("text-embedding-3-small", fallbackModels.getJSONArray("models").getString(0))

        // Gemini model list filters strictly to supportedGenerationMethods containing generateContent
        val geminiModelsBody = JSONObject()
            .put(
                "models",
                JSONArray()
                    .put(
                        JSONObject()
                            .put("name", "models/text-embedding-004")
                            .put("supportedGenerationMethods", JSONArray().put("embedContent")),
                    )
                    .put(
                        JSONObject()
                            .put("name", "models/gemini-2.5-pro")
                            .put("supportedGenerationMethods", JSONArray().put("generateContent")),
                    )
                    .put(
                        JSONObject()
                            .put("name", "models/gemini-2.5-flash")
                            .put("supportedGenerationMethods", JSONArray().put("generateContent").put("countTokens")),
                    ),
            )
            .toString()
        val parsedGeminiModels = AiCompanionClient.parseModelsResponse("gemini", geminiModelsBody)
        val geminiList = (0 until parsedGeminiModels.getJSONArray("models").length())
            .map { parsedGeminiModels.getJSONArray("models").getString(it) }
        assertEquals(listOf("gemini-2.5-flash", "gemini-2.5-pro"), geminiList)
        assertEquals("gemini", parsedGeminiModels.getString("provider"))
    }

    @Test
    fun supportsGeminiThinkingModelsWithoutTokenStarvationAndDiagnosesEmptyReplies() {
        assertEquals(120_000, AiCompanionClient.CHAT_READ_TIMEOUT_MS)

        val geminiSettings = VpnSettings(
            aiEnabled = true,
            aiProvider = "gemini",
            aiBaseUrl = "",
            aiModel = "gemini-2.5-pro",
        )
        val dummyGeminiKey = "AIza" + "SyThinkingUnitTestKey1234567890"
        val userMsg = JSONArray().put(JSONObject().put("role", "user").put("content", "Diagnose tunnel"))

        // Standard chat requests (700 or 4096) MUST omit maxOutputTokens so thinking tokens never starve replies
        for (smallBudget in listOf(700, 4096)) {
            val spec = AiCompanionClient.buildRequestSpec(
                geminiSettings,
                dummyGeminiKey,
                JSONObject().put("messages", userMsg).put("maxTokens", smallBudget),
            )
            val genCfg = JSONObject(spec.bodyJson).getJSONObject("generationConfig")
            assertFalse(
                "Gemini generationConfig must omit maxOutputTokens for maxTokens=$smallBudget",
                genCfg.has("maxOutputTokens"),
            )
        }

        // Explicit large ceiling (>= 8192) is preserved and clamped to [8192, 65536]
        val explicitSpec = AiCompanionClient.buildRequestSpec(
            geminiSettings,
            dummyGeminiKey,
            JSONObject().put("messages", userMsg).put("maxTokens", 16_384),
        )
        assertEquals(16_384, JSONObject(explicitSpec.bodyJson).getJSONObject("generationConfig").getInt("maxOutputTokens"))

        val clampedSpec = AiCompanionClient.buildRequestSpec(
            geminiSettings,
            dummyGeminiKey,
            JSONObject().put("messages", userMsg).put("maxTokens", 100_000),
        )
        assertEquals(65_536, JSONObject(clampedSpec.bodyJson).getJSONObject("generationConfig").getInt("maxOutputTokens"))

        // Standard non-reasoning OpenAI model omits max_tokens by default (keeps temperature)
        // and clamps explicit maxTokens to [256, 16384]
        val openAiSettings = VpnSettings(aiEnabled = true, aiProvider = "openai", aiModel = "gpt-4o-mini")
        val openAiDefaultSpec = AiCompanionClient.buildRequestSpec(
            openAiSettings,
            "sk-" + "openai-unit-key-123456",
            JSONObject().put("messages", userMsg),
        )
        val openAiDefaultBody = JSONObject(openAiDefaultSpec.bodyJson)
        assertFalse("Default request must omit max_tokens for native output ceiling", openAiDefaultBody.has("max_tokens"))
        assertTrue(openAiDefaultBody.has("temperature"))

        val openAiMaxSpec = AiCompanionClient.buildRequestSpec(
            openAiSettings,
            "sk-" + "openai-unit-key-123456",
            JSONObject().put("messages", userMsg).put("maxTokens", 32_000),
        )
        assertEquals(16_384, JSONObject(openAiMaxSpec.bodyJson).getInt("max_tokens"))

        // DeepSeek provider omits max_tokens so native ceiling is never throttled; deepseek-chat keeps temperature
        val dsChatSpec = AiCompanionClient.buildRequestSpec(
            VpnSettings(aiEnabled = true, aiProvider = "deepseek", aiModel = "deepseek-chat"),
            "sk-" + "deepseek-unit-key-123456",
            JSONObject().put("messages", userMsg).put("maxTokens", 700),
        )
        val dsChatBody = JSONObject(dsChatSpec.bodyJson)
        assertFalse("deepseek-chat must omit max_tokens", dsChatBody.has("max_tokens"))
        assertTrue("deepseek-chat keeps temperature", dsChatBody.has("temperature"))

        // DeepSeek reasoner, o*, gpt-5+, gpt-6+, gpt-10+, -r1, and thinking models omit BOTH max_tokens and temperature
        for ((prov, mdl) in listOf(
            "deepseek" to "deepseek-reasoner",
            "openai" to "o1",
            "openai" to "o3-mini",
            "openai" to "o4-mini",
            "openai" to "o5-mini",
            "openai" to "gpt-5",
            "openai" to "gpt-5-mini",
            "openai" to "gpt-6",
            "openai" to "gpt-6-pro",
            "openai" to "gpt-10",
            "openai" to "deepseek-r1",
            "openai" to "qwen3-thinking",
        )) {
            val rSpec = AiCompanionClient.buildRequestSpec(
                VpnSettings(aiEnabled = true, aiProvider = prov, aiModel = mdl),
                "sk-" + "reasoning-unit-key-123456",
                JSONObject().put("messages", userMsg).put("maxTokens", 700).put("temperature", 0.5),
            )
            val rBody = JSONObject(rSpec.bodyJson)
            assertFalse("$mdl must omit max_tokens", rBody.has("max_tokens"))
            assertFalse("$mdl must omit temperature", rBody.has("temperature"))
        }

        // OpenAI/DeepSeek empty content with finish_reason=length & reasoning_tokens surfaces clear diagnostics
        val dsEmptyLengthResp = JSONObject()
            .put("model", "deepseek-reasoner")
            .put(
                "choices",
                JSONArray().put(
                    JSONObject()
                        .put("finish_reason", "length")
                        .put(
                            "message",
                            JSONObject()
                                .put("role", "assistant")
                                .put("reasoning_content", "long internal chain of thought")
                                .put("content", ""),
                        ),
                ),
            )
            .put(
                "usage",
                JSONObject()
                    .put("prompt_tokens", 120)
                    .put("completion_tokens", 4096)
                    .put("completion_tokens_details", JSONObject().put("reasoning_tokens", 4096)),
            )
            .toString()
        val dsEmptyErr = runCatching {
            AiCompanionClient.parseProviderResponse("deepseek", "deepseek-reasoner", dsEmptyLengthResp)
        }.exceptionOrNull()?.message.orEmpty()
        assertTrue("Expected finish_reason=length, got: $dsEmptyErr", dsEmptyErr.contains("finish_reason=length"))
        assertTrue("Expected reasoning_tokens=4096, got: $dsEmptyErr", dsEmptyErr.contains("reasoning_tokens=4096"))
        assertTrue("Expected reasoning_content=present, got: $dsEmptyErr", dsEmptyErr.contains("reasoning_content=present"))

        // Gemini response mixing internal thought parts and visible answer parts returns visible text only
        val mixedThinkingResp = JSONObject()
            .put(
                "candidates",
                JSONArray().put(
                    JSONObject()
                        .put("finishReason", "STOP")
                        .put(
                            "content",
                            JSONObject().put(
                                "parts",
                                JSONArray()
                                    .put(JSONObject().put("thought", true).put("text", "secret reasoning"))
                                    .put(JSONObject().put("text", "visible answer")),
                            ),
                        ),
                ),
            )
            .put(
                "usageMetadata",
                JSONObject()
                    .put("promptTokenCount", 30)
                    .put("candidatesTokenCount", 14)
                    .put("thoughtsTokenCount", 210),
            )
            .toString()
        val parsedMixed = AiCompanionClient.parseProviderResponse("gemini", "gemini-2.5-pro", mixedThinkingResp)
        assertEquals("visible answer", parsedMixed.getString("reply"))
        assertEquals("visible answer", parsedMixed.getString("text"))
        assertFalse(parsedMixed.getString("reply").contains("secret reasoning"))

        // Empty / thought-only MAX_TOKENS response produces descriptive diagnostic error
        val maxTokensEmptyResp = JSONObject()
            .put(
                "candidates",
                JSONArray().put(
                    JSONObject()
                        .put("finishReason", "MAX_TOKENS")
                        .put(
                            "content",
                            JSONObject().put(
                                "parts",
                                JSONArray().put(JSONObject().put("thought", true).put("text", "still thinking")),
                            ),
                        ),
                ),
            )
            .put("usageMetadata", JSONObject().put("thoughtsTokenCount", 700))
            .toString()
        val maxTokensErr = runCatching {
            AiCompanionClient.parseProviderResponse("gemini", "gemini-2.5-pro", maxTokensEmptyResp)
        }.exceptionOrNull()?.message.orEmpty()
        assertTrue("Expected MAX_TOKENS in error, got: $maxTokensErr", maxTokensErr.contains("finishReason=MAX_TOKENS"))
        assertTrue("Expected thoughtsTokens=700 in error, got: $maxTokensErr", maxTokensErr.contains("thoughtsTokens=700"))

        // Empty candidates with promptFeedback.blockReason=SAFETY surfaces SAFETY clearly
        val safetyBlockedResp = JSONObject()
            .put("candidates", JSONArray())
            .put("promptFeedback", JSONObject().put("blockReason", "SAFETY"))
            .toString()
        val safetyErr = runCatching {
            AiCompanionClient.parseProviderResponse("gemini", "gemini-2.5-pro", safetyBlockedResp)
        }.exceptionOrNull()?.message.orEmpty()
        assertTrue("Expected blockReason=SAFETY in error, got: $safetyErr", safetyErr.contains("blockReason=SAFETY"))
    }

    @Test
    fun supportsSingleSlashNamespacedModelsForOpenAiCompatibleWhileBlockingUnsafePaths() {
        // OpenAI-compatible & DeepSeek providers allow single-slash vendor/model IDs (OpenRouter / SiliconFlow)
        assertEquals("deepseek/deepseek-r1", AiCompanionClient.normalizeModel("deepseek/deepseek-r1", "openai"))
        assertEquals("openai/gpt-5", AiCompanionClient.normalizeModel("openai/gpt-5", "openai"))
        assertEquals("openai/gpt-6", AiCompanionClient.normalizeModel("openai/gpt-6", "openai"))
        assertEquals("deepseek/deepseek-reasoner", AiCompanionClient.normalizeModel("deepseek/deepseek-reasoner", "deepseek"))

        // Gemini MUST continue rejecting any slash (model is interpolated into URL path)
        for (badGemini in listOf("google/gemini-2.5-pro", "models/gemini-2.5-flash", "../evil")) {
            val rejected = runCatching { AiCompanionClient.normalizeModel(badGemini, "gemini") }.isFailure
            assertTrue("Gemini must reject slash/traversal model: $badGemini", rejected)
        }

        // Reject malformed slash / traversal patterns on OpenAI-compatible providers too
        for (badOpenAi in listOf(
            "/deepseek-r1",
            "deepseek/",
            "deepseek//deepseek-r1",
            "a/b/c",
            "../evil",
            "vendor/..",
            "vendor/a..b",
            "vendor/model?key=1",
        )) {
            val rejected = runCatching { AiCompanionClient.normalizeModel(badOpenAi, "openai") }.isFailure
            assertTrue("OpenAI-compatible must reject malformed model: $badOpenAi", rejected)
        }

        // parseModelsResponse keeps valid single-slash vendor/model IDs and drops unsafe ones
        val aggregatorModelsBody = JSONObject()
            .put(
                "data",
                JSONArray()
                    .put(JSONObject().put("id", "deepseek/deepseek-r1"))
                    .put(JSONObject().put("id", "openai/gpt-5"))
                    .put(JSONObject().put("id", "openai/gpt-4o-mini"))
                    .put(JSONObject().put("id", "bad//double"))
                    .put(JSONObject().put("id", "/leading"))
                    .put(JSONObject().put("id", "trailing/"))
                    .put(JSONObject().put("id", "a/b/c"))
                    .put(JSONObject().put("id", "../escape")),
            )
            .toString()
        val parsedAggregator = AiCompanionClient.parseModelsResponse("openai", aggregatorModelsBody)
        val aggList = (0 until parsedAggregator.getJSONArray("models").length())
            .map { parsedAggregator.getJSONArray("models").getString(it) }
        assertEquals(listOf("openai/gpt-4o-mini", "openai/gpt-5", "deepseek/deepseek-r1"), aggList)

        // Namespaced reasoning models trigger reasoning detection (omit max_tokens & temperature)
        val userMsg = JSONArray().put(JSONObject().put("role", "user").put("content", "Hello"))
        for (mdl in listOf("deepseek/deepseek-r1", "openai/gpt-5", "openai/gpt-6-pro", "openai/o3-mini")) {
            assertTrue("$mdl must be detected as reasoning model", AiCompanionClient.isReasoningModel(mdl))
            val spec = AiCompanionClient.buildRequestSpec(
                VpnSettings(aiEnabled = true, aiProvider = "openai", aiModel = mdl),
                "sk-" + "router-unit-key-123456",
                JSONObject().put("messages", userMsg).put("maxTokens", 700).put("temperature", 0.4),
            )
            val body = JSONObject(spec.bodyJson)
            assertFalse("$mdl must omit max_tokens", body.has("max_tokens"))
            assertFalse("$mdl must omit temperature", body.has("temperature"))
        }

        // Non-reasoning namespaced model keeps temperature and omits default max_tokens
        assertFalse(AiCompanionClient.isReasoningModel("openai/gpt-4o-mini"))
        val normalNamespaced = AiCompanionClient.buildRequestSpec(
            VpnSettings(aiEnabled = true, aiProvider = "openai", aiModel = "openai/gpt-4o-mini"),
            "sk-" + "router-unit-key-123456",
            JSONObject().put("messages", userMsg),
        )
        val normalBody = JSONObject(normalNamespaced.bodyJson)
        assertTrue(normalBody.has("temperature"))
        assertFalse(normalBody.has("max_tokens"))
    }

    @Test
    fun blocksTrailingDotAndNonStandardIpv4SsrfAndMergesPaginatedGeminiModels() {
        val sneakySsrfUrls = listOf(
            "https://metadata.google.internal./computeMetadata/v1",
            "https://169.254.169.254./latest/meta-data",
            "https://2852039166/latest/meta-data",
            "https://0xa9fea9fe/latest/meta-data",
            "https://0x7f.0.0.1/v1",
            "https://0177.0.0.1/v1",
            "https://0251.0376.0251.0376/v1",
            "https://127.1/v1",
        )
        for (url in sneakySsrfUrls) {
            val rejected = runCatching { AiCompanionClient.validateAndNormalizeBaseUrl(url, "openai") }.isFailure
            assertTrue("Must reject obfuscated SSRF URL: $url", rejected)
        }

        val page1 = JSONObject()
            .put(
                "models",
                JSONArray()
                    .put(
                        JSONObject()
                            .put("name", "models/gemini-2.0-flash")
                            .put("supportedGenerationMethods", JSONArray().put("generateContent")),
                    )
                    .put(
                        JSONObject()
                            .put("name", "models/gemini-2.5-pro")
                            .put("supportedGenerationMethods", JSONArray().put("generateContent")),
                    ),
            )
            .put("nextPageToken", "tok_page_2")
            .toString()
        val page2 = JSONObject()
            .put(
                "models",
                JSONArray()
                    .put(
                        JSONObject()
                            .put("name", "models/gemini-3.0-flash")
                            .put("supportedGenerationMethods", JSONArray().put("generateContent")),
                    )
                    .put(
                        JSONObject()
                            .put("name", "models/gemini-4-pro")
                            .put("supportedGenerationMethods", JSONArray().put("generateContent")),
                    )
                    .put(
                        JSONObject()
                            .put("name", "models/gemini-2.5-flash")
                            .put("supportedGenerationMethods", JSONArray().put("generateContent")),
                    ),
            )
            .toString()

        // Verify per-page streaming extractor as well as merged sorting
        val streamedIds = LinkedHashSet<String>()
        val (saw1, next1) = AiCompanionClient.extractGeminiPageInto(page1, streamedIds)
        assertTrue(saw1)
        assertEquals("tok_page_2", next1)
        val (saw2, next2) = AiCompanionClient.extractGeminiPageInto(page2, streamedIds)
        assertTrue(saw2)
        assertEquals(null, next2)
        assertEquals(5, streamedIds.size)

        val merged = AiCompanionClient.parseGeminiModelsPages(listOf(page1, page2))
        val list = (0 until merged.getJSONArray("models").length())
            .map { merged.getJSONArray("models").getString(it) }
        assertEquals(
            listOf("gemini-2.5-flash", "gemini-4-pro", "gemini-3.0-flash", "gemini-2.5-pro", "gemini-2.0-flash"),
            list,
        )
    }

    @Test
    fun blocksIpv6EmbeddedFakeIpInternalSuffixSsrfAndNormalizes33TurnMessageWindow() {
        val advancedSsrfUrls = listOf(
            "https://[64:ff9b::169.254.169.254]/latest",
            "https://[64:ff9b::192.168.1.1]/v1",
            "https://[64:ff9b:1::1]/v1",
            "https://[::169.254.169.254]/latest",
            "https://[::127.0.0.1]/v1",
            "https://[2002:a9fe:a9fe::1]/v1",
            "https://198.18.0.5/v1",
            "https://198.19.255.1/v1",
            "https://240.0.0.1/v1",
            "https://255.255.255.255/v1",
            "https://my-node.tail1234.ts.net/v1",
            "https://router.lan/v1",
            "https://printer.local/v1",
        )
        for (url in advancedSsrfUrls) {
            val rejected = runCatching { AiCompanionClient.validateAndNormalizeBaseUrl(url, "openai") }.isFailure
            assertTrue("Must reject advanced SSRF URL: $url", rejected)
        }

        // 33 alternating turns (16 user + 16 assistant + 1 user): slicing last 32 starts on assistant -> must drop leading assistant!
        val msgs = JSONArray()
        for (i in 0 until 16) {
            msgs.put(JSONObject().put("role", "user").put("content", "u$i"))
            msgs.put(JSONObject().put("role", "assistant").put("content", "a$i"))
        }
        msgs.put(JSONObject().put("role", "user").put("content", "final-user"))
        val validated = AiCompanionClient.extractValidatedMessages(msgs)
        assertEquals("user", validated.first().first)
        assertEquals("u1", validated.first().second)
        assertEquals("user", validated.last().first)
        assertEquals("final-user", validated.last().second)

        // Consecutive same-role turns must be coalesced
        val consecutive = JSONArray()
            .put(JSONObject().put("role", "assistant").put("content", "stale-leading"))
            .put(JSONObject().put("role", "user").put("content", "part1"))
            .put(JSONObject().put("role", "user").put("content", "part2"))
            .put(JSONObject().put("role", "assistant").put("content", "reply1"))
            .put(JSONObject().put("role", "assistant").put("content", "reply2"))
        val coalesced = AiCompanionClient.extractValidatedMessages(consecutive)
        assertEquals(2, coalesced.size)
        assertEquals("user" to "part1\n\npart2", coalesced[0])
        assertEquals("assistant" to "reply1\n\nreply2", coalesced[1])
    }

    @Test
    fun blocksIpv6ZoneIdsMalformedIpLiteralsSpecialIpv6RangesAndEnforcesFailClosedProxy() {
        // 1. IPv6 Zone ID (% / %25) and malformed IP literals MUST Fail-Closed (isBlockedHostLiteral == true)
        for (badHost in listOf(
            "[::1%250]",
            "::1%250",
            "::1%0",
            "fe80::1%wlan0",
            "fd00::1%25wlan0",
            "[2001:4860:4860::8888%25eth0]",
            "999.999.999.999",
            "127.0.0.999",
            "::1::1",
            "2001:db8:::1",
            "[::1",
            "::1]",
        )) {
            assertTrue(
                "isBlockedHostLiteral must Fail-Closed on $badHost",
                AiCompanionClient.isBlockedHostLiteral(badHost),
            )
        }

        for (zoneOrSpecialUrl in listOf(
            "https://[::1%250]/v1",
            "https://[fe80::1%25wlan0]/v1",
            "https://[fd00::1%25eth0]:8443/v1",
            "https://[2001:0::1]/v1",
            "https://[2001:0000:4136:e378:8000:63bf:f7f7:f7f7]/v1",
            "https://[2001:2::1]/v1",
            "https://[2001:2:0:ffff::1]/v1",
            "https://[2001:db8::1]/v1",
            "https://[2001:db8:abcd::1]/v1",
            "https://999.999.999.999/v1",
        )) {
            val rejected = runCatching {
                AiCompanionClient.validateAndNormalizeBaseUrl(zoneOrSpecialUrl, "openai")
            }.isFailure
            assertTrue("Must reject scoped/special/malformed URL: $zoneOrSpecialUrl", rejected)
        }

        // Public global IPv6 addresses outside 2001:0::/32, 2001:2::/48, 2001:db8::/32 remain permitted
        assertFalse(AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName("2001:4860:4860::8888")))
        assertFalse(AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName("2606:4700:4700::1111")))
        assertFalse(AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName("2001:2:1::1")))
        assertTrue(AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName("2001:0::1")))
        assertTrue(AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName("2001:2::1")))
        assertTrue(AiCompanionClient.isBlockedResolvedAddress(InetAddress.getByName("2001:db8::1")))

        // 2. Fail-Closed proxy behavior: remote AI endpoints refuse NO_PROXY when VPN requires proxy,
        // while loopback Ollama endpoints (127.0.0.1 / localhost / ::1) still permit direct connection.
        val remoteEndpoint = AiCompanionClient.validateAndNormalizeBaseUrl("https://api.openai.com/v1", "openai")
        val failClosedSelect = runCatching {
            AiCompanionClient.selectProxy(
                endpoint = remoteEndpoint,
                localHttpProxyPort = 0,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue("Expected IOException when remote proxy unavailable", failClosedSelect is IOException)

        for (loopbackUrl in listOf(
            "http://127.0.0.1:11434/v1",
            "http://localhost:11434/v1",
            "http://[::1]:11434/v1",
        )) {
            val localEp = AiCompanionClient.validateAndNormalizeBaseUrl(loopbackUrl, "openai")
            assertEquals(
                "Loopback LLM $loopbackUrl must stay direct even under failClosedWhenProxyUnavailable",
                Proxy.NO_PROXY,
                AiCompanionClient.selectProxy(localEp, localHttpProxyPort = 0, failClosedWhenProxyUnavailable = true),
            )
        }

        val remoteSettings = VpnSettings(
            aiEnabled = true,
            aiProvider = "openai",
            aiBaseUrl = "https://api.openai.com/v1",
            aiModel = "gpt-4o-mini",
        )
        val dummyKey = "sk-" + "failclosed-unit-test-key-123456"
        val userPayload = JSONObject().put(
            "messages",
            JSONArray().put(JSONObject().put("role", "user").put("content", "Ping")),
        )

        val chatNoProxyErr = runCatching {
            AiCompanionClient.chat(
                settings = remoteSettings,
                apiKey = dummyKey,
                payload = userPayload,
                localHttpProxyPort = 0,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue("chat() must fail-closed with IOException when proxy port is 0", chatNoProxyErr is IOException)
        assertFalse(chatNoProxyErr!!.message.orEmpty().contains(dummyKey))

        val listNoProxyErr = runCatching {
            AiCompanionClient.listModels(
                settings = remoteSettings,
                apiKey = dummyKey,
                localHttpProxyPort = 0,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue("listModels() must fail-closed with IOException when proxy port is 0", listNoProxyErr is IOException)

        // Dead local proxy port must ALSO fail-closed (never silently fall back to direct)
        val closedPort = ServerSocket(0).use { it.localPort }
        val chatDeadProxyErr = runCatching {
            AiCompanionClient.chat(
                settings = remoteSettings,
                apiKey = dummyKey,
                payload = userPayload,
                localHttpProxyPort = closedPort,
                failClosedWhenProxyUnavailable = true,
            )
        }.exceptionOrNull()
        assertTrue("chat() must fail-closed when local proxy port refuses connection", chatDeadProxyErr is IOException)

        // Loopback local LLM server succeeds directly even when failClosedWhenProxyUnavailable = true and proxyPort = 0!
        ServerSocket(0, 4, InetAddress.getByName("127.0.0.1")).use { server ->
            val port = server.localPort
            val worker = Thread {
                runCatching {
                    server.accept().use { sock ->
                        val reader = sock.getInputStream().bufferedReader(Charsets.UTF_8)
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val jsonBody = JSONObject()
                            .put("data", JSONArray().put(JSONObject().put("id", "llama3.2")))
                            .toString()
                        val bodyBytes = jsonBody.toByteArray(Charsets.UTF_8)
                        val respHeader = "HTTP/1.1 200 OK\r\n" +
                            "Content-Type: application/json\r\n" +
                            "Content-Length: ${bodyBytes.size}\r\n" +
                            "Connection: close\r\n\r\n"
                        sock.getOutputStream().apply {
                            write(respHeader.toByteArray(Charsets.UTF_8))
                            write(bodyBytes)
                            flush()
                        }
                    }
                }
            }
            worker.isDaemon = true
            worker.start()

            val ollamaSettings = VpnSettings(
                aiEnabled = true,
                aiProvider = "openai",
                aiBaseUrl = "http://127.0.0.1:$port/v1",
                aiModel = "llama3.2",
            )
            val modelsResp = AiCompanionClient.listModels(
                settings = ollamaSettings,
                apiKey = dummyKey,
                localHttpProxyPort = 0,
                failClosedWhenProxyUnavailable = true,
            )
            assertEquals("llama3.2", modelsResp.getJSONArray("models").getString(0))
        }

        // 3. Exception formatting supplements class simpleName when message is null or blank
        val timeoutMsg = AiCompanionClient.formatSafeFailureMessage(SocketTimeoutException(), dummyKey)
        assertTrue("Expected SocketTimeoutException in '$timeoutMsg'", timeoutMsg.contains("SocketTimeoutException"))

        val blankEofMsg = AiCompanionClient.formatSafeFailureMessage(EOFException("   "), dummyKey)
        assertTrue("Expected EOFException in '$blankEofMsg'", blankEofMsg.contains("EOFException"))

        val secretErrMsg = AiCompanionClient.formatSafeFailureMessage(
            IllegalStateException("Rejected Bearer $dummyKey"),
            dummyKey,
        )
        assertFalse(secretErrMsg.contains(dummyKey))
        assertTrue(secretErrMsg.contains("[REDACTED]"))
    }

    @Test
    fun malformedAndObfuscatedIpLiteralsFailClosedWithZeroOsDnsInvocations() {
        val dnsCalls = AtomicInteger(0)
        val originalResolver = AiCompanionClient.dnsResolver
        AiCompanionClient.dnsResolver = { host ->
            dnsCalls.incrementAndGet()
            throw AssertionError("OS DNS must NEVER be invoked for literal check: $host")
        }
        try {
            for (badLiteral in listOf(
                "999.999.999.999",
                "127.0.0.999",
                "256.1.1.1",
                "01.1.1.1",
                "127.1",
                "1.1",
                "2852039166",
                "0x7f000001",
                "127.0.0.0x1",
                "127.0.0.0x1g",
                "127..0x1",
                "1..1.1.1",
                "::1::1",
                "2001:db8:::1",
                "1:2:3:4:5:6:7:8:9",
                "1:2:3:4:5:6:7::8",
                "[not-an-ipv6]",
                "::ffff:999.999.999.999",
                "::ffff:127.1",
            )) {
                assertTrue(
                    "Malformed/non-standard literal $badLiteral must Fail-Closed",
                    AiCompanionClient.isBlockedHostLiteral(badLiteral),
                )
                val directErr = runCatching {
                    AiCompanionClient.resolveAndVerifySafeAddresses(badLiteral, usingProxy = false)
                }.exceptionOrNull()
                assertTrue(
                    "resolveAndVerifySafeAddresses(usingProxy=false) must throw SecurityException for $badLiteral, got $directErr",
                    directErr is SecurityException,
                )
                val proxiedErr = runCatching {
                    AiCompanionClient.resolveAndVerifySafeAddresses(badLiteral, usingProxy = true)
                }.exceptionOrNull()
                assertTrue(
                    "resolveAndVerifySafeAddresses(usingProxy=true) must throw SecurityException for $badLiteral, got $proxiedErr",
                    proxiedErr is SecurityException,
                )
            }

            // Valid public IPv4 and IPv6 literals must also resolve strictly in-memory without OS DNS!
            assertFalse(AiCompanionClient.isBlockedHostLiteral("1.1.1.1"))
            assertFalse(AiCompanionClient.isBlockedHostLiteral("[2001:4860:4860::8888]"))
            val resolvedV4 = AiCompanionClient.resolveAndVerifySafeAddresses("1.1.1.1", usingProxy = false)
            assertEquals(1, resolvedV4.size)
            assertEquals("1.1.1.1", resolvedV4.single().hostAddress)

            val resolvedV6 = AiCompanionClient.resolveAndVerifySafeAddresses("2001:4860:4860::8888", usingProxy = false)
            assertEquals(1, resolvedV6.size)

            // Domain name with usingProxy = true must also skip OS DNS!
            val proxiedDomain = AiCompanionClient.resolveAndVerifySafeAddresses("api.openai.com", usingProxy = true)
            assertTrue(proxiedDomain.isEmpty())

            assertEquals("Zero OS DNS lookups may occur across literal and proxied checks", 0, dnsCalls.get())
        } finally {
            AiCompanionClient.dnsResolver = originalResolver
        }
    }

    @Test
    fun pinnedSslSocketFactoryAndPinnedConnectSslSocketFallbackAcrossAllDualStackAddresses() {
        val ipv6Addr = InetAddress.getByAddress(
            "api.openai.com",
            AiCompanionClient.parseIpLiteralBytes("2001:4860:4860::8888")!!,
        )
        val ipv4Addr = InetAddress.getByAddress(
            "api.openai.com",
            AiCompanionClient.parseIpLiteralBytes("1.1.1.1")!!,
        )
        val altCdnIpv4 = InetAddress.getByAddress(
            "api.openai.com",
            AiCompanionClient.parseIpLiteralBytes("8.8.8.8")!!,
        )

        // 1. Test openPinnedRawSocket dual-stack fallback (IPv6 fails & closes -> fresh Socket connects to IPv4)
        //    and autoClose preservation on createSocket(s, host, port, autoClose).
        val rawAttempted = ArrayList<InetSocketAddress>()
        val rawCreatedCount = AtomicInteger(0)
        val wrappedAutoCloseFlags = ArrayList<Boolean>()

        class FakeRawSocket(private val presetPeer: InetAddress? = null) : Socket() {
            private var closedFlag = false
            private var connectedEndpoint: InetSocketAddress? = null

            override fun connect(endpoint: SocketAddress?, timeout: Int) {
                if (closedFlag) {
                    throw SocketException("Socket is already closed")
                }
                val isa = endpoint as InetSocketAddress
                rawAttempted.add(isa)
                if (isa.address == ipv6Addr) {
                    closedFlag = true
                    throw ConnectException("Simulated IPv6 ENETUNREACH")
                }
                connectedEndpoint = isa
            }

            override fun getInetAddress(): InetAddress? = presetPeer ?: connectedEndpoint?.address
            override fun close() {
                closedFlag = true
            }
            override fun isClosed(): Boolean = closedFlag
        }

        class FakeSslSocket : SSLSocket() {
            var connectFailedOnce = false
            var closedFlag = false
            var connectedTarget: InetSocketAddress? = null
            private var params = SSLParameters()
            private var protocols = arrayOf("TLSv1.2", "TLSv1.3")
            private var ciphers = arrayOf("TLS_AES_128_GCM_SHA256")
            private var clientMode = true
            private var needAuth = false
            private var wantAuth = false
            private var sessionCreation = true
            private var alpnSelector: BiFunction<SSLSocket, MutableList<String>, String>? = null

            override fun connect(endpoint: SocketAddress?, timeout: Int) {
                if (closedFlag || connectFailedOnce) {
                    throw SocketException("Cannot reuse SSLSocket after failed connect")
                }
                val isa = endpoint as InetSocketAddress
                if (isa.address == ipv6Addr) {
                    connectFailedOnce = true
                    closedFlag = true
                    throw ConnectException("Simulated IPv6 ENETUNREACH on SSLSocket")
                }
                connectedTarget = isa
            }

            override fun close() {
                closedFlag = true
            }
            override fun isClosed(): Boolean = closedFlag
            override fun getInetAddress(): InetAddress? = connectedTarget?.address
            override fun getSupportedCipherSuites(): Array<String> = ciphers
            override fun getEnabledCipherSuites(): Array<String> = ciphers
            override fun setEnabledCipherSuites(suites: Array<String>) { ciphers = suites }
            override fun getSupportedProtocols(): Array<String> = protocols
            override fun getEnabledProtocols(): Array<String> = protocols
            override fun setEnabledProtocols(p: Array<String>) { protocols = p }
            override fun getSession(): SSLSession = throw UnsupportedOperationException()
            override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
            override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
            override fun startHandshake() {}
            override fun setUseClientMode(mode: Boolean) { clientMode = mode }
            override fun getUseClientMode(): Boolean = clientMode
            override fun setNeedClientAuth(need: Boolean) { needAuth = need }
            override fun getNeedClientAuth(): Boolean = needAuth
            override fun setWantClientAuth(want: Boolean) { wantAuth = want }
            override fun getWantClientAuth(): Boolean = wantAuth
            override fun setEnableSessionCreation(flag: Boolean) { sessionCreation = flag }
            override fun getEnableSessionCreation(): Boolean = sessionCreation
            override fun getSSLParameters(): SSLParameters = params
            override fun setSSLParameters(p: SSLParameters?) { if (p != null) params = p }
            override fun getApplicationProtocol(): String? = "h2"
            override fun getHandshakeApplicationProtocol(): String? = null
            override fun setHandshakeApplicationProtocolSelector(
                selector: BiFunction<SSLSocket, MutableList<String>, String>?,
            ) {
                alpnSelector = selector
            }
            override fun getHandshakeApplicationProtocolSelector(): BiFunction<SSLSocket, MutableList<String>, String>? =
                alpnSelector
            override fun getInputStream(): InputStream = throw UnsupportedOperationException()
            override fun getOutputStream(): OutputStream = throw UnsupportedOperationException()
        }

        val createdSslSockets = ArrayList<FakeSslSocket>()
        val fakeDelegate = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = FakeSslSocket().also { createdSslSockets.add(it) }
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket {
                wrappedAutoCloseFlags.add(autoClose)
                return FakeSslSocket().also { createdSslSockets.add(it) }
            }
            override fun createSocket(host: String, port: Int): Socket = createSocket()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = createSocket()
            override fun createSocket(host: InetAddress, port: Int): Socket = createSocket()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = createSocket()
        }

        val pinnedFactory = AiCompanionClient.PinnedHostSslSocketFactory(
            delegate = fakeDelegate,
            expectedHost = "api.openai.com",
            verifiedAddresses = listOf(ipv6Addr, ipv4Addr),
            connectTimeoutMs = 4_000,
            rawSocketSupplier = {
                rawCreatedCount.incrementAndGet()
                FakeRawSocket()
            },
        )

        // (a) createSocket(host, port) -> tries IPv6 first, fails over cleanly to IPv4 on a 2nd raw socket!
        val sslFromHostPort = pinnedFactory.createSocket("api.openai.com", 443) as SSLSocket
        assertEquals(listOf(ipv6Addr, ipv4Addr), rawAttempted.map { it.address })
        assertEquals(2, rawCreatedCount.get())
        val sniNames = sslFromHostPort.sslParameters.serverNames
        assertEquals("api.openai.com", (sniNames.single() as SNIHostName).asciiName)

        // (b) createSocket(existingSocket, host, port, autoClose = false) preserves autoClose = false when peer matches
        val matchingExisting = FakeRawSocket(presetPeer = ipv4Addr)
        wrappedAutoCloseFlags.clear()
        pinnedFactory.createSocket(matchingExisting, "api.openai.com", 443, false)
        assertEquals(listOf(false), wrappedAutoCloseFlags)
        assertFalse("Existing matching socket must not be closed when autoClose=false", matchingExisting.isClosed)

        // (c) createSocket(unverifiedPeerSocket, host, port, autoClose = false) opens pinned replacement with autoClose=true
        val rotatedCdnSocket = FakeRawSocket(presetPeer = altCdnIpv4)
        wrappedAutoCloseFlags.clear()
        rawAttempted.clear()
        pinnedFactory.createSocket(rotatedCdnSocket, "api.openai.com", 443, false)
        assertEquals(listOf(true), wrappedAutoCloseFlags)
        assertFalse("Caller-owned socket s must remain open when autoClose=false", rotatedCdnSocket.isClosed)
        assertEquals(listOf(ipv6Addr, ipv4Addr), rawAttempted.map { it.address })

        // 2. Test PinnedConnectSslSocket.connect dual-stack fallback + option/ALPN replay onto fresh SSLSocket!
        createdSslSockets.clear()
        val unconnectedPinned = pinnedFactory.createSocket() as SSLSocket
        val selector = BiFunction<SSLSocket, MutableList<String>, String> { _, protos -> protos.firstOrNull() ?: "http/1.1" }
        unconnectedPinned.tcpNoDelay = true
        unconnectedPinned.soTimeout = 3210
        unconnectedPinned.enabledProtocols = arrayOf("TLSv1.3")
        unconnectedPinned.handshakeApplicationProtocolSelector = selector

        unconnectedPinned.connect(InetSocketAddress.createUnresolved("api.openai.com", 443), 4_000)
        assertEquals("Must allocate a 2nd inner SSLSocket after 1st connect fails", 2, createdSslSockets.size)
        assertTrue(createdSslSockets[0].isClosed)
        assertEquals(ipv4Addr, unconnectedPinned.inetAddress)
        assertEquals(listOf("TLSv1.3"), unconnectedPinned.enabledProtocols.toList())
        assertEquals("h2", unconnectedPinned.applicationProtocol)
        assertEquals(selector, unconnectedPinned.handshakeApplicationProtocolSelector)
        assertEquals(
            "api.openai.com",
            (unconnectedPinned.sslParameters.serverNames.single() as SNIHostName).asciiName,
        )
    }

    @Test
    fun allowsValidDomainsStartingWithFe9FeaFebWhileBlockingLinkLocalIpv6() {
        for (allowedUrl in listOf(
            "https://featherless.ai/v1",
            "https://feature.example.com/sub.yaml",
            "https://feb.example.com/",
            "https://fe9.example.com/v1",
            "https://fea.example.com/v1",
        )) {
            val ep = AiCompanionClient.validateAndNormalizeBaseUrl(allowedUrl, "openai")
            assertFalse("Valid domain must not be blocked: $allowedUrl", AiCompanionClient.isBlockedHostLiteral(ep.host))
        }

        for (blockedIpv6Url in listOf(
            "https://[fe80::1]/v1",
            "https://[fe8a::1]/v1",
            "https://[fe90::1]/v1",
            "https://[fea0::1]/v1",
            "https://[febf::1]/v1",
        )) {
            val rejected = runCatching {
                AiCompanionClient.validateAndNormalizeBaseUrl(blockedIpv6Url, "openai")
            }.isFailure
            assertTrue("Link-local IPv6 fe80::/10 must remain blocked: $blockedIpv6Url", rejected)
        }
    }

    @Test
    fun pinnedConnectSslSocketPreventsCloseRevivalAndClosesLeakedSocketsOnErrors() {
        val ipv6Addr = InetAddress.getByAddress(
            "api.openai.com",
            AiCompanionClient.parseIpLiteralBytes("2001:4860:4860::8888")!!,
        )
        val ipv4Addr = InetAddress.getByAddress(
            "api.openai.com",
            AiCompanionClient.parseIpLiteralBytes("1.1.1.1")!!,
        )

        class TrackingSslSocket(
            private val onConnect: (TrackingSslSocket, InetSocketAddress) -> Unit,
            private val failOnSetProtocols: Boolean = false,
        ) : SSLSocket() {
            var closedFlag = false
            var handshakeStarted = false
            private var params = SSLParameters()
            private var protocols = arrayOf("TLSv1.2", "TLSv1.3")
            private var ciphers = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun connect(endpoint: SocketAddress?, timeout: Int) {
                onConnect(this, endpoint as InetSocketAddress)
            }
            override fun close() { closedFlag = true }
            override fun isClosed(): Boolean = closedFlag
            override fun getSupportedCipherSuites(): Array<String> = ciphers
            override fun getEnabledCipherSuites(): Array<String> = ciphers
            override fun setEnabledCipherSuites(suites: Array<String>) { ciphers = suites }
            override fun getSupportedProtocols(): Array<String> = protocols
            override fun getEnabledProtocols(): Array<String> = protocols
            override fun setEnabledProtocols(p: Array<String>) {
                if (failOnSetProtocols) throw IllegalArgumentException("Simulated replay failure")
                protocols = p
            }
            override fun getSession(): SSLSession = throw UnsupportedOperationException()
            override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
            override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
            override fun startHandshake() { handshakeStarted = true }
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
            override fun getInputStream(): InputStream = throw UnsupportedOperationException()
            override fun getOutputStream(): OutputStream = throw UnsupportedOperationException()
        }

        // 1. Concurrent close() during candidates[0] connect must NOT revive a 2nd socket for candidates[1].
        val allocatedForCloseTest = ArrayList<TrackingSslSocket>()
        lateinit var pinnedCloseTest: AiCompanionClient.PinnedConnectSslSocket
        val closeDelegate = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = TrackingSslSocket(
                onConnect = { sock, isa ->
                    assertEquals(ipv6Addr, isa.address)
                    // Simulate another thread calling conn.disconnect() -> close() mid-connect.
                    pinnedCloseTest.close()
                    sock.close()
                    throw SocketException("Socket closed")
                },
            ).also { allocatedForCloseTest.add(it) }
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket = createSocket()
            override fun createSocket(host: String, port: Int): Socket = createSocket()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = createSocket()
            override fun createSocket(host: InetAddress, port: Int): Socket = createSocket()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = createSocket()
        }
        pinnedCloseTest = AiCompanionClient.PinnedConnectSslSocket(
            delegateFactory = closeDelegate,
            expectedHost = "api.openai.com",
            pinnedAddresses = listOf(ipv6Addr, ipv4Addr),
            defaultConnectTimeoutMs = 2_000,
        )
        val closeErr = runCatching {
            pinnedCloseTest.connect(InetSocketAddress.createUnresolved("api.openai.com", 443), 2_000)
        }.exceptionOrNull()
        assertTrue("Expected SocketException after concurrent close(), got $closeErr", closeErr is SocketException)
        assertEquals("Must NOT allocate 2nd inner socket after close()", 1, allocatedForCloseTest.size)
        assertTrue(allocatedForCloseTest[0].isClosed)
        assertTrue(pinnedCloseTest.isClosed)

        // 2. Settings replay failure on 2nd candidate closes the newly created inner socket (no leak).
        val allocatedForReplayFail = ArrayList<TrackingSslSocket>()
        val replayFailDelegate = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket {
                val idx = allocatedForReplayFail.size
                return TrackingSslSocket(
                    onConnect = { _, _ -> throw ConnectException("Simulated IPv6 fail") },
                    failOnSetProtocols = idx == 1,
                ).also { allocatedForReplayFail.add(it) }
            }
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket = createSocket()
            override fun createSocket(host: String, port: Int): Socket = createSocket()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = createSocket()
            override fun createSocket(host: InetAddress, port: Int): Socket = createSocket()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = createSocket()
        }
        val pinnedReplayFail = AiCompanionClient.PinnedConnectSslSocket(
            delegateFactory = replayFailDelegate,
            expectedHost = "api.openai.com",
            pinnedAddresses = listOf(ipv6Addr, ipv4Addr),
        )
        pinnedReplayFail.enabledProtocols = arrayOf("TLSv1.3")
        val replayErr = runCatching {
            pinnedReplayFail.connect(InetSocketAddress.createUnresolved("api.openai.com", 443), 2_000)
        }.exceptionOrNull()
        assertTrue("Expected replay failure to surface, got $replayErr", replayErr is IllegalArgumentException)
        assertEquals(2, allocatedForReplayFail.size)
        assertTrue("1st failed inner socket must be closed", allocatedForReplayFail[0].isClosed)
        assertTrue("2nd inner socket failing replay must be closed (no FD leak)", allocatedForReplayFail[1].isClosed)

        // 3. PinnedHostSslSocketFactory closes opened raw socket if delegate.createSocket throws.
        val rawClosed = AtomicBoolean(false)
        val rawStub = object : Socket() {
            override fun connect(endpoint: SocketAddress?, timeout: Int) {}
            override fun close() { rawClosed.set(true) }
            override fun isClosed(): Boolean = rawClosed.get()
        }
        val failingWrapDelegate = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = emptyArray()
            override fun getSupportedCipherSuites(): Array<String> = emptyArray()
            override fun createSocket(): Socket = throw IOException("wrap fail")
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
                throw IOException("Simulated TLS wrap failure")
            override fun createSocket(host: String, port: Int): Socket = throw IOException("wrap fail")
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = throw IOException("wrap fail")
            override fun createSocket(host: InetAddress, port: Int): Socket = throw IOException("wrap fail")
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = throw IOException("wrap fail")
        }
        val leakCheckFactory = AiCompanionClient.PinnedHostSslSocketFactory(
            delegate = failingWrapDelegate,
            expectedHost = "api.openai.com",
            verifiedAddresses = listOf(ipv4Addr),
            connectTimeoutMs = 2_000,
            rawSocketSupplier = { rawStub },
        )
        assertTrue(runCatching { leakCheckFactory.createSocket("api.openai.com", 443) }.isFailure)
        assertTrue("Opened raw socket must be closed when delegate.createSocket fails", rawClosed.get())

        // 4. startHandshake() re-applies default SNI even if caller cleared SSLParameters.serverNames.
        val sniSocketHolder = ArrayList<TrackingSslSocket>()
        val sniDelegate = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = TrackingSslSocket(onConnect = { _, _ -> }).also { sniSocketHolder.add(it) }
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket = createSocket()
            override fun createSocket(host: String, port: Int): Socket = createSocket()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = createSocket()
            override fun createSocket(host: InetAddress, port: Int): Socket = createSocket()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = createSocket()
        }
        val pinnedSni = AiCompanionClient.PinnedConnectSslSocket(
            delegateFactory = sniDelegate,
            expectedHost = "api.openai.com",
            pinnedAddresses = listOf(ipv4Addr),
        )
        pinnedSni.sslParameters = SSLParameters()
        assertTrue(sniSocketHolder.single().sslParameters.serverNames.isNullOrEmpty())
        pinnedSni.startHandshake()
        assertTrue(sniSocketHolder.single().handshakeStarted)
        assertEquals(
            "api.openai.com",
            (sniSocketHolder.single().sslParameters.serverNames.single() as SNIHostName).asciiName,
        )
    }

    @Test
    fun loopbackConnectProxyAuthenticatesWithout407LeakOrOsDns() {
        val expectedAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "unit_secret_98765")
        val wrongAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "wrong_pass")
        val dummyKey = "sk-" + "proxy-auth-unit-test-key-123456"

        val recordedConnectHeads = CopyOnWriteArrayList<String>()
        val recordedInnerHeads = CopyOnWriteArrayList<String>()
        val recordedSniHosts = CopyOnWriteArrayList<String>()
        val verifiedHosts = CopyOnWriteArrayList<String>()
        val dnsCalls = AtomicInteger(0)

        class PassthroughTlsSocket(private val raw: Socket) : SSLSocket() {
            private var params = SSLParameters()
            override fun getInputStream(): InputStream = raw.getInputStream()
            override fun getOutputStream(): OutputStream = raw.getOutputStream()
            override fun close() = raw.close()
            override fun isClosed(): Boolean = raw.isClosed
            override fun isConnected(): Boolean = raw.isConnected
            override fun getInetAddress(): InetAddress? = raw.inetAddress
            override fun getPort(): Int = raw.port
            override fun setSoTimeout(timeout: Int) { raw.soTimeout = timeout }
            override fun getSoTimeout(): Int = raw.soTimeout
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getEnabledCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun setEnabledCipherSuites(suites: Array<String>) {}
            override fun getSupportedProtocols(): Array<String> = arrayOf("TLSv1.3")
            override fun getEnabledProtocols(): Array<String> = arrayOf("TLSv1.3")
            override fun setEnabledProtocols(protocols: Array<String>) {}
            override fun getSession(): SSLSession = java.lang.reflect.Proxy.newProxyInstance(
                SSLSession::class.java.classLoader,
                arrayOf(SSLSession::class.java),
            ) { _, method, _ ->
                when (method.name) {
                    "getProtocol" -> "TLSv1.3"
                    "getCipherSuite" -> "TLS_AES_128_GCM_SHA256"
                    "isValid" -> true
                    else -> null
                }
            } as SSLSession
            override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
            override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
            override fun startHandshake() {
                val sni = params.serverNames?.firstOrNull() as? SNIHostName
                if (sni != null) {
                    recordedSniHosts.add(sni.asciiName)
                }
            }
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
            override fun getApplicationProtocol(): String? = "http/1.1"
            override fun getHandshakeApplicationProtocol(): String? = null
            override fun setHandshakeApplicationProtocolSelector(
                selector: BiFunction<SSLSocket, MutableList<String>, String>?,
            ) {}
            override fun getHandshakeApplicationProtocolSelector(): BiFunction<SSLSocket, MutableList<String>, String>? = null
        }

        val passthroughSslFactory = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = throw UnsupportedOperationException()
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
                PassthroughTlsSocket(s)
            override fun createSocket(host: String, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: InetAddress, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
        }

        fun readHeadersUntilCrLfCrLf(input: InputStream): String {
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
        val prevSslProvider = AiCompanionClient.tunneledSslSocketFactoryProvider
        val prevVerifier = AiCompanionClient.tunneledHostnameVerifier
        AiCompanionClient.dnsResolver = { host ->
            dnsCalls.incrementAndGet()
            throw AssertionError("OS DNS must NEVER be invoked for loopback CONNECT tunnel: $host")
        }
        AiCompanionClient.tunneledSslSocketFactoryProvider = { passthroughSslFactory }
        AiCompanionClient.tunneledHostnameVerifier = HostnameVerifier { host, _ ->
            verifiedHosts.add(host)
            true
        }

        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val proxyPort = server.localPort
        val serverThread = Thread {
            while (!server.isClosed) {
                val client = try {
                    server.accept()
                } catch (_: Throwable) {
                    break
                }
                Thread {
                    client.use { sock ->
                        runCatching {
                            val input = sock.getInputStream()
                            val output = sock.getOutputStream()
                            val connectHead = readHeadersUntilCrLfCrLf(input)
                            recordedConnectHeads.add(connectHead)
                            val authLine = connectHead.split("\r\n")
                                .firstOrNull { it.startsWith("Proxy-Authorization:", ignoreCase = true) }
                                ?.substringAfter(':')
                                ?.trim()
                            if (authLine != expectedAuth) {
                                // Exact Concord 407 wire response without realm="..."
                                val reject = "HTTP/1.1 407 Proxy Authentication Required\r\n" +
                                    "Proxy-Authenticate: Basic\r\n" +
                                    "Content-Length: 0\r\n" +
                                    "Connection: close\r\n\r\n"
                                output.write(reject.toByteArray(Charsets.ISO_8859_1))
                                output.flush()
                                return@runCatching
                            }
                            if (connectHead.startsWith("CONNECT raw-boundary.invalid:443 ") ||
                                connectHead.startsWith("CONNECT [2001:4860:4860::8888]:443 ")
                            ) {
                                // Write immediate sentinel bytes right after \r\n\r\n to verify zero over-read!
                                output.write("HTTP/1.1 200 Connection Established\r\n\r\nTLS-SENTINEL".toByteArray(Charsets.ISO_8859_1))
                                output.flush()
                                return@runCatching
                            }
                            output.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                            output.flush()

                            val innerHead = readHeadersUntilCrLfCrLf(input)
                            recordedInnerHeads.add(innerHead)
                            val contentLen = innerHead.split("\r\n")
                                .firstOrNull { it.startsWith("Content-Length:", ignoreCase = true) }
                                ?.substringAfter(':')
                                ?.trim()
                                ?.toIntOrNull() ?: 0
                            if (contentLen > 0) {
                                val reqBody = ByteArray(contentLen)
                                var off = 0
                                while (off < contentLen) {
                                    val r = input.read(reqBody, off, contentLen - off)
                                    if (r < 0) break
                                    off += r
                                }
                            }

                            if (innerHead.startsWith("POST /v1/chat/completions ")) {
                                val respJson = JSONObject()
                                    .put("model", "gpt-4o-mini")
                                    .put(
                                        "choices",
                                        JSONArray().put(
                                            JSONObject().put(
                                                "message",
                                                JSONObject().put("role", "assistant").put("content", "Authed via CONNECT!"),
                                            ),
                                        ),
                                    )
                                    .toString()
                                val bodyBytes = respJson.toByteArray(Charsets.UTF_8)
                                val resp = "HTTP/1.1 200 OK\r\n" +
                                    "Content-Type: application/json\r\n" +
                                    "Content-Length: ${bodyBytes.size}\r\n" +
                                    "Connection: close\r\n\r\n"
                                output.write(resp.toByteArray(Charsets.ISO_8859_1))
                                output.write(bodyBytes)
                                output.flush()
                            } else if (innerHead.startsWith("GET /v1/models ")) {
                                val modelsJson = JSONObject()
                                    .put("data", JSONArray().put(JSONObject().put("id", "gpt-4o-mini")))
                                    .toString()
                                val gzBuf = ByteArrayOutputStream()
                                GZIPOutputStream(gzBuf).use { it.write(modelsJson.toByteArray(Charsets.UTF_8)) }
                                val gzBytes = gzBuf.toByteArray()
                                val hexLen = Integer.toHexString(gzBytes.size)
                                val respHead = "HTTP/1.1 200 OK\r\n" +
                                    "Content-Type: application/json\r\n" +
                                    "Content-Encoding: gzip\r\n" +
                                    "Transfer-Encoding: chunked\r\n" +
                                    "Connection: close\r\n\r\n"
                                output.write(respHead.toByteArray(Charsets.ISO_8859_1))
                                output.write("$hexLen\r\n".toByteArray(Charsets.ISO_8859_1))
                                output.write(gzBytes)
                                output.write("\r\n0\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                                output.flush()
                            }
                        }
                    }
                }.apply { isDaemon = true; start() }
            }
        }.apply { isDaemon = true; start() }

        try {
            // 1. Direct factory test: missing auth -> 407 IOException
            val noAuthErr = runCatching {
                AiCompanionClient.LoopbackConnectProxySslSocketFactory(
                    proxyPort = proxyPort,
                    targetHost = "api.openai.invalid",
                    targetPort = 443,
                    proxyBasicAuthHeader = null,
                    connectTimeoutMs = 3_000,
                    delegate = passthroughSslFactory,
                ).openTunneledSslSocket()
            }.exceptionOrNull()
            assertTrue("Expected 407 IOException without Proxy-Authorization, got $noAuthErr", noAuthErr is IOException)
            assertTrue(
                "Error message must mention Local VPN proxy CONNECT failed: HTTP 407, got ${noAuthErr?.message}",
                noAuthErr!!.message.orEmpty().contains("Local VPN proxy CONNECT failed: HTTP 407"),
            )

            // 2. Wrong auth -> 407 IOException
            val wrongAuthErr = runCatching {
                AiCompanionClient.LoopbackConnectProxySslSocketFactory(
                    proxyPort = proxyPort,
                    targetHost = "api.openai.invalid",
                    targetPort = 443,
                    proxyBasicAuthHeader = wrongAuth,
                    connectTimeoutMs = 3_000,
                    delegate = passthroughSslFactory,
                ).openTunneledSslSocket()
            }.exceptionOrNull()
            assertTrue("Expected 407 IOException with wrong auth, got $wrongAuthErr", wrongAuthErr is IOException)

            // 3. Exact \r\n\r\n boundary test: zero over-read into TLS stream
            val boundarySock = AiCompanionClient.LoopbackConnectProxySslSocketFactory(
                proxyPort = proxyPort,
                targetHost = "raw-boundary.invalid",
                targetPort = 443,
                proxyBasicAuthHeader = expectedAuth,
                connectTimeoutMs = 3_000,
                delegate = passthroughSslFactory,
            ).openTunneledSslSocket(readTimeoutMs = 3_000)
            boundarySock.use { sock ->
                val sentinel = ByteArray(12)
                var read = 0
                while (read < sentinel.size) {
                    val n = sock.inputStream.read(sentinel, read, sentinel.size - read)
                    if (n < 0) break
                    read += n
                }
                assertEquals("TLS-SENTINEL", String(sentinel, 0, read, Charsets.ISO_8859_1))
            }

            // 3b. 0-arg createSocket() + IPv6 authority bracketing + ALPN getter safety
            val ipv6Factory = AiCompanionClient.LoopbackConnectProxySslSocketFactory(
                proxyPort = proxyPort,
                targetHost = "2001:4860:4860::8888",
                targetPort = 443,
                proxyBasicAuthHeader = expectedAuth,
                connectTimeoutMs = 3_000,
                delegate = passthroughSslFactory,
            )
            (ipv6Factory.createSocket() as SSLSocket).use { v6Sock ->
                v6Sock.soTimeout = 3_000
                v6Sock.connect(InetSocketAddress.createUnresolved("2001:4860:4860::8888", 443), 3_000)
                v6Sock.startHandshake()
                assertEquals(null, v6Sock.handshakeApplicationProtocol)
                val sentinel = ByteArray(12)
                var read = 0
                while (read < sentinel.size) {
                    val n = v6Sock.inputStream.read(sentinel, read, sentinel.size - read)
                    if (n < 0) break
                    read += n
                }
                assertEquals("TLS-SENTINEL", String(sentinel, 0, read, Charsets.ISO_8859_1))
            }
            assertTrue(
                "IPv6 target must be bracketed in CONNECT request",
                recordedConnectHeads.any { it.startsWith("CONNECT [2001:4860:4860::8888]:443 HTTP/1.1") },
            )

            // 4. Full AiCompanionClient.chat() over authenticated loopback CONNECT proxy
            val settings = VpnSettings(
                aiEnabled = true,
                aiProvider = "openai",
                aiBaseUrl = "https://api.openai.invalid/v1",
                aiModel = "gpt-4o-mini",
            )
            val payload = JSONObject().put(
                "messages",
                JSONArray().put(JSONObject().put("role", "user").put("content", "Hello")),
            )
            val chatResp = AiCompanionClient.chat(
                settings = settings,
                apiKey = dummyKey,
                payload = payload,
                localHttpProxyPort = proxyPort,
                failClosedWhenProxyUnavailable = true,
                localProxyBasicAuth = expectedAuth,
            )
            assertEquals("Authed via CONNECT!", chatResp.getString("reply"))

            // 5. Full AiCompanionClient.listModels() with gzip + chunked transfer encoding
            val modelsResp = AiCompanionClient.listModels(
                settings = settings,
                apiKey = dummyKey,
                localHttpProxyPort = proxyPort,
                failClosedWhenProxyUnavailable = true,
                localProxyBasicAuth = expectedAuth,
            )
            assertEquals("gpt-4o-mini", modelsResp.getJSONArray("models").getString(0))

            // 6. Verify strict credential isolation:
            //    - Outer CONNECT has Proxy-Authorization and NEVER contains origin API key / Authorization: Bearer
            //    - Inner origin requests have Authorization: Bearer and NEVER contain Proxy-Authorization
            val chatConnectHead = recordedConnectHeads.firstOrNull {
                it.startsWith("CONNECT api.openai.invalid:443 HTTP/1.1") && it.contains(expectedAuth)
            }
            assertTrue("Expected authenticated CONNECT api.openai.invalid:443", chatConnectHead != null)
            assertFalse("Outer CONNECT must NEVER leak origin API key", chatConnectHead!!.contains(dummyKey))
            assertFalse("Outer CONNECT must NEVER send Authorization: Bearer", chatConnectHead.contains("Bearer "))

            assertEquals(2, recordedInnerHeads.size)
            for (innerHead in recordedInnerHeads) {
                assertFalse(
                    "Inner origin HTTP request must NEVER contain Proxy-Authorization: $innerHead",
                    innerHead.contains("Proxy-Authorization", ignoreCase = true),
                )
                assertFalse(
                    "Inner origin HTTP request must NEVER contain proxy credential",
                    innerHead.contains(expectedAuth),
                )
                assertTrue("Inner origin HTTP request must carry Bearer auth", innerHead.contains("Authorization: Bearer $dummyKey"))
                assertTrue("Inner origin HTTP request must carry origin Host header", innerHead.contains("Host: api.openai.invalid"))
            }
            assertTrue("SNI must carry api.openai.invalid", recordedSniHosts.contains("api.openai.invalid"))
            assertTrue("HostnameVerifier must verify api.openai.invalid", verifiedHosts.contains("api.openai.invalid"))
            assertEquals("Zero OS DNS lookups allowed during proxied CONNECT calls", 0, dnsCalls.get())
        } finally {
            AiCompanionClient.dnsResolver = prevDns
            AiCompanionClient.tunneledSslSocketFactoryProvider = prevSslProvider
            AiCompanionClient.tunneledHostnameVerifier = prevVerifier
            runCatching { server.close() }
            serverThread.interrupt()
        }
    }
}
