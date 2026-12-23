package dev.prisme.concord

import android.util.Log

/**
 * Low-level JNI bindings to libprisme_jni.so and libconcord.so.
 *
 * Methods on [PlatformHostCallback] and [RpcMessageCallback] are invoked directly from
 * Concord Tokio runtime threads (attached as JVM daemon threads). Implementations must
 * be thread-safe and must never throw uncaught exceptions across JNI.
 */
object ConcordNative {
    private const val TAG = "ConcordNative"

    @Volatile
    private var librariesLoaded = false

    @Volatile
    private var loadError: Throwable? = null

    interface PlatformHostCallback {
        fun protect(fd: Int): Boolean
        fun resolveUid(protocol: Int, source: String, target: String): Int
        fun resolvePackage(uid: Int): ByteArray?
    }

    interface RpcMessageCallback {
        fun onMessage(utf8Bytes: ByteArray): Boolean
    }

    @Synchronized
    fun ensureLoaded(): Result<Unit> {
        if (librariesLoaded) {
            return Result.success(Unit)
        }
        loadError?.let { return Result.failure(it) }
        return try {
            System.loadLibrary("concord")
            System.loadLibrary("prisme_jni")
            librariesLoaded = true
            Result.success(Unit)
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to load native Concord libraries", t)
            loadError = t
            Result.failure(t)
        }
    }

    external fun nativeStart(): Int
    external fun nativeSetPlatformHost(host: PlatformHostCallback?): Int
    external fun nativeAdoptFd(fd: Int): Long
    external fun nativeOpenCallback(callback: RpcMessageCallback): Long
    external fun nativeSend(session: Long, data: ByteArray): Boolean
    external fun nativeClose(session: Long)
}
