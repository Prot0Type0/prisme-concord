package dev.prisme.concord

import android.content.Context
import android.os.Debug
import android.os.Process
import android.system.Os
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.File
import java.io.IOException

/**
 * Framing and process-telemetry helpers shared between UI (`dev.prisme.concord`) and
 * VPN core (`dev.prisme.concord:vpn`) over an app-private filesystem Unix domain LocalSocket.
 *
 * Every frame is a 4-byte big-endian unsigned length prefix followed by UTF-8 JSON bytes
 * (capped at 20 MiB to avoid Binder's 1 MiB ceiling while keeping `:vpn` Dalvik heap bounded).
 */
internal object VpnIpcProtocol {
    const val SOCKET_FILE_NAME = "vpn.ipc.sock"
    const val MAX_FRAME_BYTES = 20 * 1024 * 1024

    fun resolveSocketFile(context: Context): File {
        val dir = context.applicationContext.noBackupFilesDir
        if (!dir.exists()) {
            dir.mkdirs()
        }
        runCatching { Os.chmod(dir.absolutePath, 0x1C0) } // 0700 owner-only
        return File(dir, SOCKET_FILE_NAME)
    }

    @Throws(IOException::class)
    fun writeFrameBytes(out: DataOutputStream, writeLock: Any, utf8Bytes: ByteArray) {
        if (utf8Bytes.isEmpty()) {
            throw IOException("IPC frame must not be empty")
        }
        if (utf8Bytes.size > MAX_FRAME_BYTES) {
            throw IOException("IPC frame exceeds 20 MiB limit (${utf8Bytes.size} bytes)")
        }
        synchronized(writeLock) {
            out.writeInt(utf8Bytes.size)
            out.write(utf8Bytes)
            out.flush()
        }
    }

    @Throws(IOException::class)
    fun writeFrame(out: DataOutputStream, writeLock: Any, utf8Json: String) {
        writeFrameBytes(out, writeLock, utf8Json.toByteArray(Charsets.UTF_8))
    }

    @Throws(IOException::class)
    fun readFrame(input: DataInputStream): String? {
        val length = try {
            input.readInt()
        } catch (_: EOFException) {
            return null
        }
        if (length <= 0 || length > MAX_FRAME_BYTES) {
            throw IOException("Invalid IPC frame length: $length")
        }
        val bytes = ByteArray(length)
        input.readFully(bytes)
        return String(bytes, Charsets.UTF_8)
    }

    fun collectCurrentProcessMemory(includeGraphics: Boolean): JSONObject {
        val info = Debug.MemoryInfo()
        Debug.getMemoryInfo(info)
        val totalPssKb = info.totalPss
        val nativePssKb = info.nativePss
        val dalvikPssKb = info.dalvikPss
        val otherPssKb = info.otherPss
        val obj = JSONObject()
            .put("pid", Process.myPid())
            .put("running", true)
            .put("totalPssKb", totalPssKb)
            .put("nativePssKb", nativePssKb)
            .put("dalvikPssKb", dalvikPssKb)
            .put("otherPssKb", otherPssKb)
        if (includeGraphics) {
            val graphicsKb = info.getMemoryStat("summary.graphics")?.toIntOrNull() ?: 0
            obj.put("graphicsPssKb", graphicsKb)
        }
        return obj
    }
}
