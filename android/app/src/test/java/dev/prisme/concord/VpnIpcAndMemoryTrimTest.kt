package dev.prisme.concord

import android.content.ComponentCallbacks2
import android.content.ServiceConnection
import android.graphics.Bitmap
import android.os.Build
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class VpnIpcAndMemoryTrimTest {

    @Test
    fun vpnIpcProtocolWriteFrameBytesAndReadFrameRoundtripAndEnforceBounds() {
        val payloadObj = JSONObject()
            .put("type", "rpc")
            .put("payload", """{"jsonrpc":"2.0","id":7,"result":{"city":"東京 🚀","ok":true}}""")
        val encodedBytes = VpnIpcServer.encodeBoundedFrameBytes(payloadObj)
        assertNotNull(encodedBytes)

        val wire = ByteArrayOutputStream()
        val lock = Any()
        VpnIpcProtocol.writeFrameBytes(DataOutputStream(wire), lock, encodedBytes!!)
        VpnIpcProtocol.writeFrame(DataOutputStream(wire), lock, """{"type":"ping"}""")

        val rawBytes = wire.toByteArray()
        val input = DataInputStream(ByteArrayInputStream(rawBytes))

        val firstFrame = VpnIpcProtocol.readFrame(input)
        assertEquals(String(encodedBytes, Charsets.UTF_8), firstFrame)
        assertArrayEquals(encodedBytes, firstFrame!!.toByteArray(Charsets.UTF_8))

        val secondFrame = VpnIpcProtocol.readFrame(input)
        assertEquals("""{"type":"ping"}""", secondFrame)

        // Clean EOF returns null.
        assertNull(VpnIpcProtocol.readFrame(input))

        // Empty ByteArray is rejected.
        val emptyErr = runCatching {
            VpnIpcProtocol.writeFrameBytes(DataOutputStream(ByteArrayOutputStream()), lock, ByteArray(0))
        }.exceptionOrNull()
        assertTrue("Expected IOException for empty frame, got $emptyErr", emptyErr is IOException)

        // Frames exceeding MAX_FRAME_BYTES are rejected with the exact 20 MiB error contract.
        val oversized = ByteArray(VpnIpcProtocol.MAX_FRAME_BYTES + 1) { 'x'.code.toByte() }
        val oversizeErr = runCatching {
            VpnIpcProtocol.writeFrameBytes(DataOutputStream(ByteArrayOutputStream()), lock, oversized)
        }.exceptionOrNull()
        assertTrue("Expected IOException for oversized frame, got $oversizeErr", oversizeErr is IOException)
        assertTrue(oversizeErr!!.message.orEmpty().contains("exceeds 20 MiB"))
    }

    @Test
    fun encodeBoundedFrameBytesMatchesSingleEncodedPayloadAndBoundsOversizedResponses() {
        val small = JSONObject().put("type", "event").put("name", "vpnState").put("data", JSONObject().put("state", "OFF"))
        val smallBytes = VpnIpcServer.encodeBoundedFrameBytes(small)
        assertNotNull(smallBytes)
        assertEquals(small.toString(), String(smallBytes!!, Charsets.UTF_8))

        val oversizedCtl = JSONObject()
            .put("type", "ctlReply")
            .put("id", 88L)
            .put("ok", true)
            .put("data", JSONObject().put("blob", "Z".repeat(512)))
        val boundedCtlBytes = VpnIpcServer.encodeBoundedFrameBytes(oversizedCtl, maxBytes = 128)
        assertNotNull(boundedCtlBytes)
        val parsedCtl = JSONObject(String(boundedCtlBytes!!, Charsets.UTF_8))
        assertEquals(88L, parsedCtl.getLong("id"))
        assertFalse(parsedCtl.getBoolean("ok"))
        assertTrue(parsedCtl.getString("error").contains("20 MiB"))

        val oversizedEvent = JSONObject()
            .put("type", "rpc")
            .put("payload", """{"jsonrpc":"2.0","method":"$/event","params":{"blob":"${"Y".repeat(512)}"}}""")
        assertNull(VpnIpcServer.encodeBoundedFrameBytes(oversizedEvent, maxBytes = 128))
    }

    @Test
    fun serviceBindControllerUnbindsOnBackgroundAndIgnoresStaleCallbacksAfterRebind() {
        val active = AtomicBoolean(true)
        val boundConns = ArrayList<ServiceConnection>()
        val unboundConns = ArrayList<ServiceConnection>()
        val disconnectCount = AtomicInteger(0)
        val rebindCount = AtomicInteger(0)

        val controller = VpnIpcClient.ServiceBindController(
            bindFn = { conn ->
                boundConns.add(conn)
                true
            },
            unbindFn = { conn ->
                unboundConns.add(conn)
            },
            onDisconnected = { disconnectCount.incrementAndGet() },
            onBindingDiedWhileActive = { rebindCount.incrementAndGet() },
        )

        // 1. Initial bind succeeds and is idempotent while already bound.
        assertTrue(controller.ensureBound { active.get() })
        assertTrue(controller.isBound())
        assertEquals(1, boundConns.size)
        val firstConn = boundConns[0]
        val firstSignal = controller.currentConnectedSignal()
        assertFalse(firstSignal.isCompleted)
        assertTrue(controller.ensureBound { active.get() })
        assertEquals(1, boundConns.size)

        // 2. Background pause unbinds firstConn and completes its pending signal so waiters unblock immediately.
        active.set(false)
        assertTrue(controller.unbind())
        assertFalse(controller.isBound())
        assertTrue(firstSignal.isCompleted)
        assertEquals(listOf(firstConn), unboundConns)
        assertFalse(controller.unbind()) // idempotent double-unbind

        // Cannot bind while paused/closed.
        assertFalse(controller.ensureBound { active.get() })
        assertEquals(1, boundConns.size)

        // 3. Foreground resume re-binds with a distinct ServiceConnection and fresh incomplete signal.
        active.set(true)
        assertTrue(controller.ensureBound { active.get() })
        assertTrue(controller.isBound())
        assertEquals(2, boundConns.size)
        val secondConn = boundConns[1]
        assertNotSame(firstConn, secondConn)
        val secondSignal = controller.currentConnectedSignal()
        assertFalse(secondSignal.isCompleted)

        // 4. Stale/concurrent callbacks from firstConn arriving AFTER unbind+rebind MUST NOT affect secondConn.
        firstConn.onServiceConnected(null, null)
        assertFalse("Stale onServiceConnected must not complete new binding signal", secondSignal.isCompleted)
        firstConn.onServiceDisconnected(null)
        assertEquals("Stale onServiceDisconnected must be ignored", 0, disconnectCount.get())
        firstConn.onBindingDied(null)
        assertEquals("Stale onBindingDied must be ignored", 0, disconnectCount.get())
        assertEquals("Stale onBindingDied must not trigger rebind", 0, rebindCount.get())
        assertTrue("New binding must remain active", controller.isBound())
        assertEquals(1, unboundConns.size)

        // 5. Genuine onServiceConnected on secondConn completes secondSignal.
        secondConn.onServiceConnected(null, null)
        assertTrue(secondSignal.isCompleted)

        // 6. Active onBindingDied tears down secondConn cleanly and notifies active rebind hook.
        secondConn.onBindingDied(null)
        assertFalse(controller.isBound())
        assertEquals(1, disconnectCount.get())
        assertEquals(1, rebindCount.get())
        assertEquals(2, unboundConns.size)
        assertEquals(secondConn, unboundConns[1])
    }

    @Test
    fun serviceBindControllerNeverLeaksBindingWhenPauseRacesInFlightBindService() {
        val active = AtomicBoolean(true)
        val unboundConns = ArrayList<ServiceConnection>()
        lateinit var controller: VpnIpcClient.ServiceBindController

        // Simulate pauseForBackground() flipping active=false and calling unbind() while bindService() is in flight.
        controller = VpnIpcClient.ServiceBindController(
            bindFn = { _ ->
                active.set(false)
                controller.unbind()
                true
            },
            unbindFn = { conn ->
                unboundConns.add(conn)
            },
            onDisconnected = {},
            onBindingDiedWhileActive = {},
        )

        assertFalse(controller.ensureBound { active.get() })
        assertFalse(controller.isBound())
        // Both the racing unbind() and the post-bindFn cleanup unbind the exact in-flight connection so AMS cannot leak it.
        assertTrue(unboundConns.size >= 2)
    }

    @Test
    fun serviceBindControllerCleansUpWhenBindServiceFailsOrThrows() {
        val unbound = AtomicInteger(0)
        val failController = VpnIpcClient.ServiceBindController(
            bindFn = { false },
            unbindFn = { unbound.incrementAndGet() },
            onDisconnected = {},
            onBindingDiedWhileActive = {},
        )
        assertFalse(failController.ensureBound { true })
        assertFalse(failController.isBound())
        assertEquals(1, unbound.get())

        val throwingController = VpnIpcClient.ServiceBindController(
            bindFn = { throw SecurityException("denied") },
            unbindFn = { unbound.incrementAndGet() },
            onDisconnected = {},
            onBindingDiedWhileActive = {},
        )
        assertFalse(throwingController.ensureBound { true })
        assertFalse(throwingController.isBound())
        assertEquals(2, unbound.get())
    }

    @Test
    @Suppress("DEPRECATION")
    fun mainActivityIconCacheIsByteBoundedAt2MiBAndTrimMemoryContractMatches() {
        assertEquals(2 * 1024 * 1024, MainActivity.ICON_CACHE_MAX_BYTES)
        assertEquals(72, MainActivity.APP_ICON_SIZE_PX)
        assertEquals(80, MainActivity.APP_ICON_WEBP_QUALITY)
        assertEquals("image/webp", MainActivity.APP_ICON_MIME_TYPE)
        assertEquals("private, max-age=300", MainActivity.APP_ICON_RESPONSE_HEADERS["Cache-Control"])
        assertEquals(Bitmap.CompressFormat.WEBP_LOSSY, MainActivity.iconCompressFormat(Build.VERSION_CODES.R))
        assertEquals(Bitmap.CompressFormat.WEBP, MainActivity.iconCompressFormat(Build.VERSION_CODES.Q))

        // Verify byte-bounded LruCache sizeOf, LRU eviction, zero-byte floor, and evictAll().
        val cache = MainActivity.createIconCache()
        assertEquals(2 * 1024 * 1024, cache.maxSize())

        cache.put("pkg.empty", ByteArray(0))
        assertEquals(1, cache.size())
        cache.evictAll()
        assertEquals(0, cache.size())

        val chunk800k = ByteArray(800 * 1024) { 1 }
        cache.put("pkg.a", chunk800k)
        cache.put("pkg.b", ByteArray(800 * 1024) { 2 })
        assertEquals(1600 * 1024, cache.size())

        // Touch pkg.a so pkg.b becomes LRU; inserting 800 KiB more exceeds 2 MiB and must evict pkg.b.
        assertNotNull(cache.get("pkg.a"))
        cache.put("pkg.c", ByteArray(800 * 1024) { 3 })
        assertNull("LRU entry pkg.b must be evicted to stay within 2 MiB budget", cache.get("pkg.b"))
        assertNotNull(cache.get("pkg.a"))
        assertNotNull(cache.get("pkg.c"))
        assertEquals(1600 * 1024, cache.size())

        cache.evictAll()
        assertEquals(0, cache.size())
        assertNull(cache.get("pkg.a"))
        assertNull(cache.get("pkg.c"))

        // Verify onTrimMemory thresholds and JS bridge callback string.
        assertFalse(MainActivity.shouldTrimUiMemory(0))
        assertFalse(MainActivity.shouldTrimUiMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
        assertTrue(MainActivity.shouldTrimUiMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW))
        assertTrue(MainActivity.shouldTrimUiMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL))
        assertTrue(MainActivity.shouldTrimUiMemory(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        assertTrue(MainActivity.shouldTrimUiMemory(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND))
        assertTrue(MainActivity.shouldTrimUiMemory(ComponentCallbacks2.TRIM_MEMORY_MODERATE))
        assertTrue(MainActivity.shouldTrimUiMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE))

        assertEquals(
            "window.__prismeMemoryTrim && window.__prismeMemoryTrim(20);",
            MainActivity.buildMemoryTrimJs(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN),
        )
        assertEquals(
            "window.__prismeAppResume && window.__prismeAppResume();",
            MainActivity.buildAppResumeJs(),
        )
        assertTrue(
            MainActivity.shouldExecuteDeferredPause(
                pending = true,
                activeGen = 3L,
                expectedGen = 3L,
                isStarted = false,
                isResumed = false,
            ),
        )
        assertFalse(
            MainActivity.shouldExecuteDeferredPause(
                pending = true,
                activeGen = 4L,
                expectedGen = 3L,
                isStarted = false,
                isResumed = false,
            ),
        )
        assertFalse(
            MainActivity.shouldExecuteDeferredPause(
                pending = true,
                activeGen = 3L,
                expectedGen = 3L,
                isStarted = true,
                isResumed = false,
            ),
        )
        assertFalse(
            MainActivity.shouldExecuteDeferredPause(
                pending = false,
                activeGen = 3L,
                expectedGen = 3L,
                isStarted = false,
                isResumed = false,
            ),
        )
    }

    @Test
    fun mainActivityLocalResponsesEnforceNoStoreHeadersAndSafeMimeCharset() {
        assertEquals(200, MainActivity.LOCAL_RESPONSE_STATUS_CODE)
        assertEquals("OK", MainActivity.LOCAL_RESPONSE_REASON_PHRASE)
        assertEquals("no-store", MainActivity.NO_STORE_RESPONSE_HEADERS["Cache-Control"])

        val defaultHeaders = MainActivity.buildNoStoreResponseHeaders()
        assertEquals(mapOf("Cache-Control" to "no-store"), defaultHeaders)

        val packHeaders = MainActivity.buildNoStoreResponseHeaders(MainActivity.PACK_RESPONSE_EXTRA_HEADERS)
        assertEquals("no-store", packHeaders["Cache-Control"])
        assertEquals("nosniff", packHeaders["X-Content-Type-Options"])
        assertTrue(packHeaders["Content-Security-Policy"].orEmpty().contains("sandbox"))

        // Caller-provided Cache-Control header (any casing) must never override no-store.
        val hardened = MainActivity.buildNoStoreResponseHeaders(
            mapOf("cache-control" to "public, max-age=3600", "X-Custom" to "ok"),
        )
        assertEquals("no-store", hardened["Cache-Control"])
        assertFalse(hardened.containsKey("cache-control"))
        assertEquals("ok", hardened["X-Custom"])

        // MIME and charset normalization keeps null-safe defaults.
        assertEquals("application/octet-stream" to null, MainActivity.normalizeWebResponseMimeAndCharset(null, ""))
        assertEquals("application/octet-stream" to null, MainActivity.normalizeWebResponseMimeAndCharset("   ", "   "))
        assertEquals("image/webp" to null, MainActivity.normalizeWebResponseMimeAndCharset(" image/webp ", null))
        assertEquals("text/html" to "UTF-8", MainActivity.normalizeWebResponseMimeAndCharset("text/html", "UTF-8"))

        assertEquals("text/html", MainActivity.mimeTypeFor("www/index.html"))
        assertEquals("UTF-8", MainActivity.charsetFor("www/index.html"))
        assertEquals("application/javascript", MainActivity.mimeTypeFor("www/assets/app.js"))
        assertEquals("UTF-8", MainActivity.charsetFor("www/assets/app.js"))
        assertEquals("image/webp", MainActivity.mimeTypeFor("icon.webp"))
        assertNull(MainActivity.charsetFor("icon.webp"))
        assertEquals("application/wasm", MainActivity.mimeTypeFor("core.wasm"))
        assertNull(MainActivity.charsetFor("core.wasm"))
        assertEquals("application/octet-stream", MainActivity.mimeTypeFor("blob.bin"))
        assertNull(MainActivity.charsetFor("blob.bin"))
    }

    @Test
    @Suppress("DEPRECATION")
    fun mainActivityResumeReloadsDeferredWebViewAndStopTrimsBeforePausing() {
        assertEquals(android.webkit.WebSettings.LOAD_NO_CACHE, MainActivity.WEBVIEW_CACHE_MODE)
        assertEquals(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN, MainActivity.STOP_MEMORY_TRIM_LEVEL)

        // JS memory trim only dispatches when the page has finished loading and no reload is pending.
        assertFalse(MainActivity.shouldDispatchJsMemoryTrim(webViewPageLoaded = false, pendingReload = false))
        assertFalse(MainActivity.shouldDispatchJsMemoryTrim(webViewPageLoaded = true, pendingReload = true))
        assertFalse(MainActivity.shouldDispatchJsMemoryTrim(webViewPageLoaded = false, pendingReload = true))
        assertTrue(MainActivity.shouldDispatchJsMemoryTrim(webViewPageLoaded = true, pendingReload = false))

        val events = ArrayList<String>()
        var pendingReload = true

        // Returning via onResume after a PAUSED split-screen renderer kill must reload BEFORE webView.onResume().
        assertTrue(
            MainActivity.dispatchResumeSequence(
                pendingReload = pendingReload,
                canUseWebView = true,
                clearPending = {
                    pendingReload = false
                    events.add("clearPending")
                },
                loadUrl = { events.add("loadUrl") },
                resumeWebView = { events.add("webView.onResume") },
            ),
        )
        assertFalse(pendingReload)
        assertEquals(listOf("clearPending", "loadUrl", "webView.onResume"), events)

        // Subsequent onResume without pending reload only resumes the WebView.
        events.clear()
        assertFalse(
            MainActivity.dispatchResumeSequence(
                pendingReload = pendingReload,
                canUseWebView = true,
                clearPending = { events.add("clearPending") },
                loadUrl = { events.add("loadUrl") },
                resumeWebView = { events.add("webView.onResume") },
            ),
        )
        assertEquals(listOf("webView.onResume"), events)

        // Guarded resume skips when WebView is unavailable or Activity is finishing/destroyed.
        events.clear()
        assertFalse(
            MainActivity.dispatchResumeSequence(
                pendingReload = true,
                canUseWebView = false,
                clearPending = { events.add("clearPending") },
                loadUrl = { events.add("loadUrl") },
                resumeWebView = { events.add("webView.onResume") },
            ),
        )
        assertTrue(events.isEmpty())

        // Exception inside webView.onResume() is caught cleanly so Activity resume never crashes.
        events.clear()
        assertFalse(
            MainActivity.dispatchResumeSequence(
                pendingReload = false,
                canUseWebView = true,
                clearPending = {},
                loadUrl = {},
                resumeWebView = {
                    events.add("webView.onResume-throw")
                    throw IllegalStateException("WebView already destroyed")
                },
            ),
        )
        assertEquals(listOf("webView.onResume-throw"), events)

        // Normal onStop evicts icons, flushes JS/WebGL caches BEFORE pausing WebView, clears RAM cache, then pauses IPC.
        events.clear()
        MainActivity.dispatchStopTrim(
            isChangingConfigurations = false,
            evictIcons = { events.add("evictIcons") },
            dispatchJsMemoryTrim = { events.add("jsMemoryTrim(20)") },
            pauseWebView = { events.add("webView.onPause") },
            clearWebViewRamCache = { events.add("clearCache(false)") },
            pauseIpc = { events.add("pauseIpc") },
        )
        assertEquals(
            listOf("evictIcons", "jsMemoryTrim(20)", "webView.onPause", "clearCache(false)", "pauseIpc"),
            events,
        )

        // JS trim, pauseWebView, and clearCache failures must not block subsequent cleanup or IPC pause.
        events.clear()
        MainActivity.dispatchStopTrim(
            isChangingConfigurations = false,
            evictIcons = { events.add("evictIcons") },
            dispatchJsMemoryTrim = {
                events.add("jsMemoryTrim-throw")
                throw IllegalStateException("WebView JS bridge unavailable")
            },
            pauseWebView = {
                events.add("webView.onPause-throw")
                throw IllegalStateException("WebView already destroyed")
            },
            clearWebViewRamCache = {
                events.add("clearCache-throw")
                throw IllegalStateException("WebView torn down")
            },
            pauseIpc = { events.add("pauseIpc") },
        )
        assertEquals(
            listOf("evictIcons", "jsMemoryTrim-throw", "webView.onPause-throw", "clearCache-throw", "pauseIpc"),
            events,
        )

        // Configuration change skips background stop trim, WebView pause, and IPC pause.
        events.clear()
        MainActivity.dispatchStopTrim(
            isChangingConfigurations = true,
            evictIcons = { events.add("evictIcons") },
            dispatchJsMemoryTrim = { events.add("jsMemoryTrim(20)") },
            pauseWebView = { events.add("webView.onPause") },
            clearWebViewRamCache = { events.add("clearCache(false)") },
            pauseIpc = { events.add("pauseIpc") },
        )
        assertTrue(events.isEmpty())
    }

    @Test
    fun mainActivityRenderProcessGoneDefersReloadInBackgroundAndReloadsOnStart() {
        val events = ArrayList<String>()
        var pendingReload = false

        // 1. Background render-process exit must NOT call loadUrl; it marks pendingReload and pauses the recovered WebView.
        MainActivity.dispatchRenderProcessGoneRecovery(
            isForeground = false,
            setPendingReload = { value ->
                pendingReload = value
                events.add("pending=$value")
            },
            loadUrl = { events.add("loadUrl") },
            pauseWebView = {
                assertTrue("pendingReload must be set before pausing recovered WebView", pendingReload)
                events.add("recovered.onPause")
            },
        )
        assertTrue(pendingReload)
        assertEquals(listOf("pending=true", "recovered.onPause"), events)

        // 2. If onStart fires while Activity is finishing/destroyed or WebView uninitialized, do not reload or clear flag.
        events.clear()
        assertFalse(
            MainActivity.dispatchDeferredStartReload(
                pendingReload = pendingReload,
                canLoadWebView = false,
                clearPending = {
                    pendingReload = false
                    events.add("clearPending")
                },
                loadUrl = { events.add("loadUrl") },
            ),
        )
        assertTrue(pendingReload)
        assertTrue(events.isEmpty())

        // 3. Foreground onStart clears pendingReload BEFORE calling loadUrl, and subsequent onStart is a no-op.
        assertTrue(
            MainActivity.dispatchDeferredStartReload(
                pendingReload = pendingReload,
                canLoadWebView = true,
                clearPending = {
                    pendingReload = false
                    events.add("clearPending")
                },
                loadUrl = {
                    assertFalse("pendingReload must be cleared before loadUrl runs", pendingReload)
                    events.add("loadUrl")
                },
            ),
        )
        assertFalse(pendingReload)
        assertEquals(listOf("clearPending", "loadUrl"), events)

        events.clear()
        assertFalse(
            MainActivity.dispatchDeferredStartReload(
                pendingReload = pendingReload,
                canLoadWebView = true,
                clearPending = { events.add("clearPending") },
                loadUrl = { events.add("loadUrl") },
            ),
        )
        assertTrue(events.isEmpty())

        // 4. Foreground render-process exit clears stale pendingReload and reloads immediately without pausing.
        pendingReload = true
        events.clear()
        MainActivity.dispatchRenderProcessGoneRecovery(
            isForeground = true,
            setPendingReload = { value ->
                pendingReload = value
                events.add("pending=$value")
            },
            loadUrl = {
                assertFalse("pendingReload must be false before foreground reload", pendingReload)
                events.add("loadUrl")
            },
            pauseWebView = { events.add("recovered.onPause") },
        )
        assertFalse(pendingReload)
        assertEquals(listOf("pending=false", "loadUrl"), events)

        // 5. Exceptions in pauseWebView / loadUrl are caught cleanly without breaking pendingReload state.
        MainActivity.dispatchRenderProcessGoneRecovery(
            isForeground = false,
            setPendingReload = { pendingReload = it },
            loadUrl = {},
            pauseWebView = { throw IllegalStateException("pause failed") },
        )
        assertTrue(pendingReload)
        assertTrue(
            MainActivity.dispatchDeferredStartReload(
                pendingReload = pendingReload,
                canLoadWebView = true,
                clearPending = { pendingReload = false },
                loadUrl = { throw IllegalStateException("loadUrl failed") },
            ),
        )
        assertFalse(pendingReload)
    }

    @Test
    @Suppress("DEPRECATION")
    fun vpnServiceUidPackageCacheTrimThresholdsAndEviction() {
        assertEquals(256, PrismeVpnService.UID_PACKAGE_CACHE_MAX_ENTRIES)
        assertFalse(PrismeVpnService.shouldTrimUidPackageCache(0))
        assertTrue(PrismeVpnService.shouldTrimUidPackageCache(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
        assertTrue(PrismeVpnService.shouldTrimUidPackageCache(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW))
        assertTrue(PrismeVpnService.shouldTrimUidPackageCache(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL))
        assertTrue(PrismeVpnService.shouldTrimUidPackageCache(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        assertTrue(PrismeVpnService.shouldTrimUidPackageCache(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND))
        assertTrue(PrismeVpnService.shouldTrimUidPackageCache(ComponentCallbacks2.TRIM_MEMORY_MODERATE))
        assertTrue(PrismeVpnService.shouldTrimUidPackageCache(ComponentCallbacks2.TRIM_MEMORY_COMPLETE))

        val cache = PrismeVpnService.createUidPackageCache()
        assertEquals(256, cache.maxSize())
        cache.put(10001, "com.example.alpha")
        cache.put(10002, "com.example.beta")
        assertEquals("com.example.alpha", cache.get(10001))
        assertEquals(2, cache.size())

        cache.evictAll()
        assertEquals(0, cache.size())
        assertNull(cache.get(10001))
        assertNull(cache.get(10002))
    }

    @Test
    fun memoryPressureControllerSerializesConcurrentCallsAndDropsStaleOutOfOrderUpdates() = runBlocking {
        val ready = AtomicBoolean(true)
        val inFlight = AtomicInteger(0)
        val maxConcurrent = AtomicInteger(0)
        val ops = CopyOnWriteArrayList<String>()
        val errors = CopyOnWriteArrayList<String>()
        val firstEntered = CompletableDeferred<Unit>()
        val allowFirstFinish = CompletableDeferred<Unit>()
        var blockFirst = true

        val controller = VpnIpcServer.MemoryPressureController(
            isReady = { ready.get() },
            setPressure = { level ->
                val cur = inFlight.incrementAndGet()
                maxConcurrent.updateAndGet { prev -> maxOf(prev, cur) }
                try {
                    ops.add("setPressure:$level")
                    if (blockFirst) {
                        blockFirst = false
                        firstEntered.complete(Unit)
                        allowFirstFinish.await()
                    }
                } finally {
                    inFlight.decrementAndGet()
                }
            },
            releaseMemory = {
                val cur = inFlight.incrementAndGet()
                maxConcurrent.updateAndGet { prev -> maxOf(prev, cur) }
                try {
                    ops.add("releaseMemory")
                } finally {
                    inFlight.decrementAndGet()
                }
            },
            onError = { op, _ -> errors.add(op) },
        )

        // 0. Non-positive sequences (seq <= 0) must be rejected before any valid seq is applied.
        assertFalse(controller.apply(level = 2, release = true, seq = 0L))
        assertFalse(controller.apply(level = 3, release = true, seq = -5L))
        assertTrue(ops.isEmpty())

        // 1. Concurrent callers must never overlap inside setPressure / releaseMemory.
        val job1 = launch(Dispatchers.Default) {
            assertTrue(controller.apply(level = 1, release = false))
        }
        firstEntered.await()
        val job2 = launch(Dispatchers.Default) {
            assertTrue(controller.apply(level = 2, release = false))
        }
        allowFirstFinish.complete(Unit)
        job1.join()
        job2.join()

        assertEquals("Pressure calls must be strictly serialized", 1, maxConcurrent.get())
        assertEquals(listOf("setPressure:1", "setPressure:2", "releaseMemory"), ops)

        // 2. Out-of-order stale sequence and duplicate seq == lastAppliedSeq must be dropped.
        ops.clear()
        val olderSeq = controller.allocateSeq()
        val newerSeq = controller.allocateSeq()
        assertTrue(controller.apply(level = 3, release = true, seq = newerSeq))
        assertFalse(
            "Duplicate seq == lastAppliedSeq must be skipped",
            controller.apply(level = 1, release = false, seq = newerSeq),
        )
        assertFalse(
            "Stale out-of-order pressure update must be skipped",
            controller.apply(level = 1, release = false, seq = olderSeq),
        )
        assertEquals(listOf("setPressure:3", "releaseMemory"), ops)

        // 3. Guard failure or !isReady returns false without advancing lastAppliedSeq.
        ops.clear()
        val eligibleSeq = controller.allocateSeq()
        val guardedOutSeq = controller.allocateSeq()
        assertFalse(controller.apply(level = 0, release = false, seq = guardedOutSeq, guard = { false }))
        ready.set(false)
        assertFalse(controller.apply(level = 0, release = false, seq = guardedOutSeq))
        ready.set(true)
        assertTrue(controller.apply(level = 0, release = false, seq = eligibleSeq))
        assertFalse(
            "Re-applying eligibleSeq after it succeeded must be rejected",
            controller.apply(level = 2, release = true, seq = eligibleSeq),
        )
        assertEquals(listOf("setPressure:0"), ops)

        // 4. Level clamping and error resilience: failing setPressure still executes requested releaseMemory.
        val failingOps = ArrayList<String>()
        val failingErrors = ArrayList<String>()
        val failingController = VpnIpcServer.MemoryPressureController(
            isReady = { true },
            setPressure = { level ->
                failingOps.add("setPressure:$level")
                throw IllegalStateException("transient")
            },
            releaseMemory = { failingOps.add("releaseMemory") },
            onError = { op, _ -> failingErrors.add(op) },
        )
        assertEquals(1L, failingController.allocateSeq())
        assertFalse(failingController.apply(level = 1, release = false, seq = 0L))
        assertTrue(failingController.apply(level = 99, release = false))
        assertEquals(listOf("setPressure:3", "releaseMemory"), failingOps)
        assertEquals(listOf("core.setPressure(3)"), failingErrors)
        assertTrue(errors.isEmpty())
    }

    @Test
    fun memoryPressureControllerPreservesOutOfOrderEmergencyReleaseOverLowerLevelRace() = runBlocking {
        val ops = CopyOnWriteArrayList<String>()
        val controller = VpnIpcServer.MemoryPressureController(
            isReady = { true },
            setPressure = { level -> ops.add("setPressure:$level") },
            releaseMemory = { ops.add("releaseMemory") },
        )

        // Emergency level=3 release=true allocated first (seq N), but lower level=0/1 raced ahead (seq N+1).
        val emergencySeq = controller.allocateSeq()
        val lowerSeq = controller.allocateSeq()

        assertTrue(controller.apply(level = 0, release = false, seq = lowerSeq))
        assertTrue(
            "Out-of-order emergency level=3 release=true must NOT be dropped by a lower-level race",
            controller.apply(level = 3, release = true, seq = emergencySeq),
        )
        assertEquals(listOf("setPressure:0", "setPressure:3", "releaseMemory"), ops)

        // Duplicate or lower/equal stale update after emergency must still be dropped.
        ops.clear()
        assertFalse(controller.apply(level = 3, release = true, seq = emergencySeq))
        assertFalse(controller.apply(level = 1, release = false, seq = emergencySeq))
        assertTrue(ops.isEmpty())

        // Out-of-order level=1 release=true racing behind level=1 release=false still executes releaseMemory().
        val bgReleaseSeq = controller.allocateSeq()
        val nonReleaseSeq = controller.allocateSeq()
        assertTrue(controller.apply(level = 1, release = false, seq = nonReleaseSeq))
        assertTrue(
            "Out-of-order release=true must not be dropped by a non-releasing same-level update",
            controller.apply(level = 1, release = true, seq = bgReleaseSeq),
        )
        assertEquals(listOf("setPressure:1", "setPressure:1", "releaseMemory"), ops)
    }

    @Test
    fun vpnIpcClientSkipsServiceBindWaitOnlyWhenSocketExistsAndPriorConnectDidNotFail() {
        val tempDir = java.nio.file.Files.createTempDirectory("vpn_ipc_sock_test").toFile()
        try {
            val missing = java.io.File(tempDir, "vpn.ipc.sock")
            assertFalse(VpnIpcClient.shouldSkipServiceBindWait(missing, priorConnectFailed = false))

            assertTrue(missing.createNewFile())
            assertTrue(VpnIpcClient.shouldSkipServiceBindWait(missing, priorConnectFailed = false))
            assertFalse(VpnIpcClient.shouldSkipServiceBindWait(missing, priorConnectFailed = true))

            val dirPath = java.io.File(tempDir, "not_a_socket_dir").apply { mkdirs() }
            assertFalse(VpnIpcClient.shouldSkipServiceBindWait(dirPath, priorConnectFailed = false))
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun backgroundPauseControllerProtectsInFlightPendingCtlAndTearsDownImmediatelyWhenIdle() {
        val hasPending = AtomicBoolean(false)
        val disconnectCount = AtomicInteger(0)
        val failReasons = CopyOnWriteArrayList<String>()
        val ensureBoundCount = AtomicInteger(0)
        val resumeWakeupCount = AtomicInteger(0)
        var scheduledTimeoutAction: (() -> Unit)? = null
        var timerCancelled = AtomicBoolean(false)

        val controller = VpnIpcClient.BackgroundPauseController(
            hasPendingCtl = { hasPending.get() },
            onDisconnectAndUnbind = { disconnectCount.incrementAndGet() },
            onFailPendingCtl = { reason -> failReasons.add(reason) },
            onEnsureBound = { ensureBoundCount.incrementAndGet() },
            onResumeWakeup = { resumeWakeupCount.incrementAndGet() },
            scheduleGraceTimeout = { _, onTimeout ->
                scheduledTimeoutAction = onTimeout
                timerCancelled = AtomicBoolean(false)
                kotlinx.coroutines.Job().also { job ->
                    job.invokeOnCompletion { timerCancelled.set(true) }
                }
            },
            graceTimeoutMs = 45_000L,
        )

        // 1. Idle background pause disconnects & unbinds immediately.
        controller.requestPause()
        assertEquals(VpnIpcClient.BackgroundPauseState.PAUSED, controller.currentState())
        assertEquals(1, disconnectCount.get())
        assertEquals(listOf("UI process paused in background"), failReasons)
        assertTrue(controller.resume())
        assertEquals(VpnIpcClient.BackgroundPauseState.ACTIVE, controller.currentState())
        assertEquals(1, ensureBoundCount.get())
        assertEquals(1, resumeWakeupCount.get())

        // 2. Background pause while pendingCtl is in flight enters DRAINING without disconnecting;
        //    returning to foreground cancels the grace timer and preserves the in-flight request.
        disconnectCount.set(0)
        failReasons.clear()
        hasPending.set(true)
        controller.requestPause()
        assertEquals(VpnIpcClient.BackgroundPauseState.DRAINING, controller.currentState())
        assertTrue(controller.isPausedOrDraining())
        assertFalse(controller.isHardPaused())
        assertEquals(0, disconnectCount.get())
        assertTrue(failReasons.isEmpty())

        assertTrue(controller.resume())
        assertEquals(VpnIpcClient.BackgroundPauseState.ACTIVE, controller.currentState())
        assertTrue("Grace timer must be cancelled on resume", timerCancelled.get())
        // Stale timeout callback firing after resume must be a no-op.
        scheduledTimeoutAction?.invoke()
        assertEquals(VpnIpcClient.BackgroundPauseState.ACTIVE, controller.currentState())
        assertEquals(0, disconnectCount.get())

        // 3. When the last pendingCtl completes while DRAINING, immediately finalizes PAUSED without failing callers.
        controller.requestPause()
        assertEquals(VpnIpcClient.BackgroundPauseState.DRAINING, controller.currentState())
        hasPending.set(false)
        controller.onPendingCtlDrained()
        assertEquals(VpnIpcClient.BackgroundPauseState.PAUSED, controller.currentState())
        assertEquals(1, disconnectCount.get())
        assertTrue("Clean drain must not fail completed ctl calls", failReasons.isEmpty())
        assertTrue(controller.resume())

        // 4. If grace timeout expires while pendingCtl is still blocked, tears down and fails pendingCtl.
        disconnectCount.set(0)
        failReasons.clear()
        hasPending.set(true)
        controller.requestPause()
        assertEquals(VpnIpcClient.BackgroundPauseState.DRAINING, controller.currentState())
        scheduledTimeoutAction?.invoke()
        assertEquals(VpnIpcClient.BackgroundPauseState.PAUSED, controller.currentState())
        assertEquals(1, disconnectCount.get())
        assertEquals(listOf("UI process paused in background"), failReasons)
    }

    @Test
    fun webPageDeliveryCoordinatorGuardsColdStartIntentsAndPageEpochAcrossReloads() {
        val delivery = PrismeConcordBridge.WebPageDeliveryCoordinator()
        val epoch1 = delivery.onPageStartedOrWebViewAttached()
        assertFalse(delivery.isPageLoaded())

        // 1. Cold-start intents queued before onPageFinished must NOT be pushed or cleared early.
        val deepLinkJson = """{"url":"https://example.com/sub.yaml","name":"Tokyo"}"""
        delivery.queueDeepLink(deepLinkJson)
        delivery.queueOpenTab("profiles")
        assertNull(delivery.beginDeepLinkPushOnMain(epoch1))
        assertNull(delivery.beginOpenTabPushOnMain(epoch1))
        assertEquals(deepLinkJson, delivery.peekDeepLink())
        assertEquals("profiles", delivery.peekOpenTab())

        // React mount pull consumes intact payloads cleanly.
        assertEquals(deepLinkJson, delivery.consumeDeepLink())
        assertEquals("profiles", delivery.consumeOpenTab())
        assertNull(delivery.consumeDeepLink())
        assertNull(delivery.consumeOpenTab())

        // 2. After onPageFinished, failed JS push (delivered=false) keeps payload intact;
        //    successful push consumes only matching payload and requests retry if a newer one arrived.
        delivery.onPageFinished()
        delivery.queueDeepLink(deepLinkJson)
        val firstPush = delivery.beginDeepLinkPushOnMain(epoch1)
        assertEquals(deepLinkJson, firstPush)
        assertEquals("Peek must remain populated while evaluateJavascript is in flight", deepLinkJson, delivery.peekDeepLink())
        assertNull("Duplicate concurrent push for identical payload is coalesced", delivery.beginDeepLinkPushOnMain(epoch1))
        assertFalse(delivery.completeDeepLinkPushOnMain(epoch1, deepLinkJson, delivered = false))
        assertEquals(deepLinkJson, delivery.peekDeepLink())

        val secondPush = delivery.beginDeepLinkPushOnMain(epoch1)
        assertEquals(deepLinkJson, secondPush)
        val newerDeepLink = """{"url":"https://example.com/new.yaml","name":"Osaka"}"""
        delivery.queueDeepLink(newerDeepLink)
        assertTrue(
            "Completion of old payload while a newer payload is queued must request retry without consuming newer payload",
            delivery.completeDeepLinkPushOnMain(epoch1, deepLinkJson, delivered = true),
        )
        assertEquals(newerDeepLink, delivery.peekDeepLink())
        assertEquals(newerDeepLink, delivery.beginDeepLinkPushOnMain(epoch1))
        assertFalse(delivery.completeDeepLinkPushOnMain(epoch1, newerDeepLink, delivered = true))
        assertNull(delivery.peekDeepLink())

        // 3. P2-1: Stale onIpcReconnected(gen=5) callback from epoch1 completing AFTER reload (epoch2)
        //    must NOT advance epoch2's lastDeliveredGeneration.
        assertTrue(delivery.beginIpcReconnectOnMain(epoch1, generation = 5))
        val epoch2 = delivery.onPageStartedOrWebViewAttached()
        delivery.resetMainThreadInFlight(epoch2)
        // Stale epoch1 callback arrives late with delivered=true.
        delivery.completeIpcReconnectOnMain(epoch1, generation = 5, delivered = true)
        assertEquals(0, delivery.lastDeliveredGeneration())
        // Stale getBridgeInfo() from epoch1 also cannot advance epoch2.
        delivery.recordObservedReadyGeneration(epoch1, generation = 5)
        assertEquals(0, delivery.lastDeliveredGeneration())

        // New page (epoch2) receives onIpcReconnected(gen=5) cleanly onPageFinished.
        delivery.onPageFinished()
        assertTrue(delivery.shouldScheduleIpcReconnect(5))
        assertTrue(delivery.beginIpcReconnectOnMain(epoch2, generation = 5))
        delivery.completeIpcReconnectOnMain(epoch2, generation = 5, delivered = true)
        assertEquals(5, delivery.lastDeliveredGeneration())
        assertFalse(delivery.shouldScheduleIpcReconnect(5))
    }

    @Test
    @Suppress("DEPRECATION")
    fun round3TrimLevelNormalizationAndDeferredPauseGuards() {
        // Foreground trim levels >= UI_HIDDEN (20) must clamp to RUNNING_CRITICAL (15)
        // so visible UI never transitions into hidden/evicted state.
        assertEquals(
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN, isActivityStarted = true),
        )
        assertEquals(
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND, isActivityStarted = true),
        )
        assertEquals(
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_COMPLETE, isActivityStarted = true),
        )
        assertEquals(
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW,
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW, isActivityStarted = true),
        )

        // Background duplicate UI_HIDDEN immediately after onStop() is suppressed,
        // while deeper OS background trims still execute.
        assertNull(
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN, isActivityStarted = false),
        )
        assertEquals(
            ComponentCallbacks2.TRIM_MEMORY_BACKGROUND,
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND, isActivityStarted = false),
        )
        assertEquals(
            ComponentCallbacks2.TRIM_MEMORY_COMPLETE,
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_COMPLETE, isActivityStarted = false),
        )
        assertNull(
            MainActivity.resolveUiTrimLevel(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE, isActivityStarted = false),
        )

        // Deferred stop pause executes only while pending, matching generation, stopped, and paused.
        assertTrue(
            MainActivity.shouldExecuteDeferredPause(
                pending = true,
                activeGen = 7L,
                expectedGen = 7L,
                isStarted = false,
                isResumed = false,
            ),
        )
        assertFalse(
            MainActivity.shouldExecuteDeferredPause(
                pending = true,
                activeGen = 7L,
                expectedGen = 7L,
                isStarted = true,
                isResumed = false,
            ),
        )
        assertFalse(
            MainActivity.shouldExecuteDeferredPause(
                pending = true,
                activeGen = 7L,
                expectedGen = 7L,
                isStarted = false,
                isResumed = true,
            ),
        )
        assertFalse(
            MainActivity.shouldExecuteDeferredPause(
                pending = true,
                activeGen = 8L,
                expectedGen = 7L,
                isStarted = false,
                isResumed = false,
            ),
        )
        assertFalse(
            MainActivity.shouldExecuteDeferredPause(
                pending = false,
                activeGen = 7L,
                expectedGen = 7L,
                isStarted = false,
                isResumed = false,
            ),
        )
    }
}
