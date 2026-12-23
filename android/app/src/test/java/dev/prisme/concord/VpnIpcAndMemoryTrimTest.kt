package dev.prisme.concord

import android.content.ComponentCallbacks2
import android.content.ServiceConnection
import android.graphics.Bitmap
import android.os.Build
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
    fun mainActivityIconCacheIsByteBoundedAt512KiBAndTrimMemoryContractMatches() {
        assertEquals(512 * 1024, MainActivity.ICON_CACHE_MAX_BYTES)
        assertEquals(72, MainActivity.APP_ICON_SIZE_PX)
        assertEquals(80, MainActivity.APP_ICON_WEBP_QUALITY)
        assertEquals("image/webp", MainActivity.APP_ICON_MIME_TYPE)
        assertEquals(Bitmap.CompressFormat.WEBP_LOSSY, MainActivity.iconCompressFormat(Build.VERSION_CODES.R))
        assertEquals(Bitmap.CompressFormat.WEBP, MainActivity.iconCompressFormat(Build.VERSION_CODES.Q))

        // Verify byte-bounded LruCache sizeOf, LRU eviction, zero-byte floor, and evictAll().
        val cache = MainActivity.createIconCache()
        assertEquals(512 * 1024, cache.maxSize())

        cache.put("pkg.empty", ByteArray(0))
        assertEquals(1, cache.size())
        cache.evictAll()
        assertEquals(0, cache.size())

        val chunk200k = ByteArray(200 * 1024) { 1 }
        cache.put("pkg.a", chunk200k)
        cache.put("pkg.b", ByteArray(200 * 1024) { 2 })
        assertEquals(400 * 1024, cache.size())

        // Touch pkg.a so pkg.b becomes LRU; inserting 200 KiB more exceeds 512 KiB and must evict pkg.b.
        assertNotNull(cache.get("pkg.a"))
        cache.put("pkg.c", ByteArray(200 * 1024) { 3 })
        assertNull("LRU entry pkg.b must be evicted to stay within 512 KiB budget", cache.get("pkg.b"))
        assertNotNull(cache.get("pkg.a"))
        assertNotNull(cache.get("pkg.c"))
        assertEquals(400 * 1024, cache.size())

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
    }
}
