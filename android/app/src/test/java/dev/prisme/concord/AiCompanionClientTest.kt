package dev.prisme.concord

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy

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

        // Plaintext http://127.0.0.1 / localhost must NEVER receive the stored cloud API key!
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

        // Proxy selection: remote routes via 127.0.0.1:<mixedPort>; localhost or mixedPort=0 stays direct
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
}
