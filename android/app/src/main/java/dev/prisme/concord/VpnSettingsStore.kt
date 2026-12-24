package dev.prisme.concord

import android.content.Context
import android.os.Build
import android.system.Os
import android.system.OsConstants
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.FileSystems
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.nio.file.attribute.PosixFilePermissions
import java.util.Locale
import java.util.UUID

data class VpnSettings(
    val bypassMode: String = "blacklist", // "blacklist" | "whitelist"
    val mtu: Int = 1500,                  // 1280..9000
    val ipv6: Boolean = false,
    val bypassLan: Boolean = true,
    val tunDns: String = "172.19.0.2",
    val autoConnect: Boolean = false,
    val testUrl: String = "https://www.gstatic.com/generate_204",
    val testTimeoutMs: Int = 8000,
    val testConcurrency: Int = 6,
    val logLevel: String = "info",        // "silent"|"error"|"warning"|"info"|"debug"
    val findProcessMode: String = "strict", // "always"|"strict"|"off"
    val unifiedDelay: Boolean = true,
    val tcpConcurrent: Boolean = true,
    val allowLan: Boolean = false,
    val mixedPort: Int = 0,               // 0 = inherit profile YAML, or 1024..65535 override
    val backgroundMemoryTrim: Boolean = true,
    val showNotificationSpeed: Boolean = true,
    // Non-secret Tailscale / Concord Mesh fields (auth-key lives strictly in 0600 secret file).
    val tailscaleEnabled: Boolean = false,
    val tailscaleHostname: String = "",
    val tailscaleControlUrl: String = "",
    val tailscaleAcceptRoutes: Boolean = false,
    val tailscaleExitNode: String = "",
    val tailscaleExitNodeAllowLan: Boolean = false,
    val tailscaleEphemeral: Boolean = false,
    val tailscaleDialerProxy: String = "",
    // Companion fields (enabled by default for offline zero-key Companion; optional BYOK API key lives strictly in 0600 file).
    val aiEnabled: Boolean = true,
    val aiProvider: String = AiCompanionClient.PROVIDER_OPENAI, // "openai" | "gemini" | "deepseek"
    val aiBaseUrl: String = "",
    val aiModel: String = "",
    val aiSystemPrompt: String = "",
) {
    fun toJson(
        hasTailscaleAuthKey: Boolean = false,
        hasAiApiKey: Boolean = false,
    ): JSONObject = JSONObject()
        .put("bypassMode", bypassMode)
        .put("mtu", mtu)
        .put("ipv6", ipv6)
        .put("bypassLan", bypassLan)
        .put("tunDns", tunDns)
        .put("autoConnect", autoConnect)
        .put("testUrl", testUrl)
        .put("testTimeoutMs", testTimeoutMs)
        .put("testConcurrency", testConcurrency)
        .put("logLevel", logLevel)
        .put("findProcessMode", findProcessMode)
        .put("unifiedDelay", unifiedDelay)
        .put("tcpConcurrent", tcpConcurrent)
        .put("allowLan", allowLan)
        .put("mixedPort", mixedPort)
        .put("backgroundMemoryTrim", backgroundMemoryTrim)
        .put("showNotificationSpeed", showNotificationSpeed)
        .put("tailscaleEnabled", tailscaleEnabled)
        .put("tailscaleHostname", tailscaleHostname)
        .put("tailscaleControlUrl", tailscaleControlUrl)
        .put("tailscaleAcceptRoutes", tailscaleAcceptRoutes)
        .put("tailscaleExitNode", tailscaleExitNode)
        .put("tailscaleExitNodeAllowLan", tailscaleExitNodeAllowLan)
        .put("tailscaleEphemeral", tailscaleEphemeral)
        .put("tailscaleDialerProxy", tailscaleDialerProxy)
        .put("tailscaleHasAuthKey", hasTailscaleAuthKey)
        .put("aiEnabled", aiEnabled)
        .put("aiProvider", aiProvider)
        .put("aiBaseUrl", aiBaseUrl)
        .put("aiModel", aiModel)
        .put("aiSystemPrompt", aiSystemPrompt)
        .put("aiHasApiKey", hasAiApiKey)

    fun toPersistedJson(): JSONObject = JSONObject()
        .put("bypassMode", bypassMode)
        .put("mtu", mtu)
        .put("ipv6", ipv6)
        .put("bypassLan", bypassLan)
        .put("tunDns", tunDns)
        .put("autoConnect", autoConnect)
        .put("testUrl", testUrl)
        .put("testTimeoutMs", testTimeoutMs)
        .put("testConcurrency", testConcurrency)
        .put("logLevel", logLevel)
        .put("findProcessMode", findProcessMode)
        .put("unifiedDelay", unifiedDelay)
        .put("tcpConcurrent", tcpConcurrent)
        .put("allowLan", allowLan)
        .put("mixedPort", mixedPort)
        .put("backgroundMemoryTrim", backgroundMemoryTrim)
        .put("showNotificationSpeed", showNotificationSpeed)
        .put("tailscaleEnabled", tailscaleEnabled)
        .put("tailscaleHostname", tailscaleHostname)
        .put("tailscaleControlUrl", tailscaleControlUrl)
        .put("tailscaleAcceptRoutes", tailscaleAcceptRoutes)
        .put("tailscaleExitNode", tailscaleExitNode)
        .put("tailscaleExitNodeAllowLan", tailscaleExitNodeAllowLan)
        .put("tailscaleEphemeral", tailscaleEphemeral)
        .put("tailscaleDialerProxy", tailscaleDialerProxy)
        .put("aiEnabled", aiEnabled)
        .put("aiProvider", aiProvider)
        .put("aiBaseUrl", aiBaseUrl)
        .put("aiModel", aiModel)
        .put("aiSystemPrompt", aiSystemPrompt)

    /**
     * Builds Concord's `/mesh/tailscale` section for `config.apply` (`source.compose`) injection.
     * [authKey] is read directly from private `0600` storage and never persisted in settings JSON.
     */
    fun toTailscaleMeshConfigJson(authKey: String?): JSONObject {
        val obj = JSONObject()
            .put("enable", tailscaleEnabled)
            .put("state-dir", "tailscale")
            .put("ephemeral", tailscaleEphemeral)
            .put("accept-routes", tailscaleAcceptRoutes)
            .put("exit-node-allow-lan-access", tailscaleExitNodeAllowLan)
        if (tailscaleHostname.isNotEmpty()) {
            obj.put("hostname", tailscaleHostname)
        }
        if (tailscaleControlUrl.isNotEmpty()) {
            obj.put("control-url", tailscaleControlUrl)
        }
        if (tailscaleExitNode.isNotEmpty()) {
            obj.put("exit-node", tailscaleExitNode)
        }
        if (tailscaleDialerProxy.isNotEmpty()) {
            obj.put("dialer-proxy", tailscaleDialerProxy)
        }
        val cleanKey = authKey?.trim().orEmpty()
        if (cleanKey.isNotEmpty()) {
            obj.put("auth-key", cleanKey)
        }
        return obj
    }

    fun tunDiffersFrom(other: VpnSettings): Boolean {
        val tailscaleRouteChanged =
            tailscaleEnabled != other.tailscaleEnabled && (bypassLan || other.bypassLan)
        return bypassMode != other.bypassMode ||
            mtu != other.mtu ||
            ipv6 != other.ipv6 ||
            bypassLan != other.bypassLan ||
            tunDns != other.tunDns ||
            tailscaleRouteChanged
    }

    fun tailscaleDiffersFrom(other: VpnSettings): Boolean {
        return tailscaleEnabled != other.tailscaleEnabled ||
            tailscaleHostname != other.tailscaleHostname ||
            tailscaleControlUrl != other.tailscaleControlUrl ||
            tailscaleAcceptRoutes != other.tailscaleAcceptRoutes ||
            tailscaleExitNode != other.tailscaleExitNode ||
            tailscaleExitNodeAllowLan != other.tailscaleExitNodeAllowLan ||
            tailscaleEphemeral != other.tailscaleEphemeral ||
            tailscaleDialerProxy != other.tailscaleDialerProxy
    }

    fun toCoreOptionsJson(): JSONObject {
        val options = JSONObject()
            .put("delayTestTimeout", testTimeoutMs)
        if (testUrl.isNotEmpty()) {
            options.put("testUrl", testUrl)
        }
        if (backgroundMemoryTrim) {
            options
                .put("memoryWatchdog", true)
                .put("memoryLimit", 94_371_840L)        // 90 MiB soft ceiling
                .put("memorySafetyMargin", 12_582_912L) // 12 MiB safety margin
                .put("memoryReportOnly", true)          // lossless pool/allocator trim only
        } else {
            options.put("memoryWatchdog", false)
        }
        return options
    }

    fun toCorePatchJson(): JSONObject {
        val patch = JSONObject()
            .put("ipv6", ipv6)
            .put("logLevel", logLevel)
            .put("findProcessMode", findProcessMode)
            .put("unifiedDelay", unifiedDelay)
            .put("tcpConcurrent", tcpConcurrent)
            .put("allowLan", allowLan)
            .put("options", toCoreOptionsJson())
        if (mixedPort in 1024..65535) {
            patch.put("mixedPort", mixedPort)
        }
        return patch
    }

    fun coreDiffersFrom(other: VpnSettings): Boolean {
        return ipv6 != other.ipv6 ||
            logLevel != other.logLevel ||
            findProcessMode != other.findProcessMode ||
            unifiedDelay != other.unifiedDelay ||
            tcpConcurrent != other.tcpConcurrent ||
            allowLan != other.allowLan ||
            mixedPort != other.mixedPort ||
            testUrl != other.testUrl ||
            testTimeoutMs != other.testTimeoutMs ||
            backgroundMemoryTrim != other.backgroundMemoryTrim
    }
}

/**
 * Single-source-of-truth VPN & Core settings store owned exclusively by the `:vpn` process.
 * Persists atomically as UTF-8 JSON inside private `filesDir/settings/` (no multi-process SharedPreferences).
 */
class VpnSettingsStore internal constructor(
    private val rootDir: File,
    private val secretRootDir: File = rootDir,
    private val secretFileWriter: SecretFileWriter = DefaultSecretFileWriter,
) {
    constructor(context: Context) : this(
        rootDir = File(context.applicationContext.filesDir, "settings"),
        secretRootDir = context.applicationContext.noBackupFilesDir,
    )

    internal interface SecretFileWriter {
        fun writePrivateSecretAtomic(secretDir: File, targetFile: File, secretBytes: ByteArray, label: String)
    }

    internal object DefaultSecretFileWriter : SecretFileWriter {
        private const val MODE_DIR_0700 = 0x1C0
        private const val MODE_FILE_0600 = 0x180

        internal fun isAndroidRuntime(): Boolean {
            return Build.VERSION.SDK_INT > 0 ||
                System.getProperty("java.vm.name").orEmpty().contains("Dalvik", ignoreCase = true)
        }

        override fun writePrivateSecretAtomic(
            secretDir: File,
            targetFile: File,
            secretBytes: ByteArray,
            label: String,
        ) {
            secretDir.mkdirs()
            val tmp = File(secretDir, ".${targetFile.name}.${UUID.randomUUID()}.tmp")
            if (isAndroidRuntime()) {
                writeAndroidPosix0600(secretDir, tmp, targetFile, secretBytes, label)
            } else {
                writeJvmNioFallback(tmp, targetFile, secretBytes)
            }
        }

        internal fun writeAndroidPosix0600(
            secretDir: File,
            tmp: File,
            targetFile: File,
            secretBytes: ByteArray,
            label: String,
        ) {
            try {
                Os.chmod(secretDir.absolutePath, MODE_DIR_0700)
                val flags = OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL
                val fd = Os.open(tmp.absolutePath, flags, MODE_FILE_0600)
                try {
                    Os.fchmod(fd, MODE_FILE_0600)
                    var offset = 0
                    while (offset < secretBytes.size) {
                        val written = Os.write(fd, secretBytes, offset, secretBytes.size - offset)
                        if (written <= 0) {
                            throw IOException("Short write while persisting $label")
                        }
                        offset += written
                    }
                    Os.fsync(fd)
                } finally {
                    runCatching { Os.close(fd) }
                }
                val tmpMode = Os.stat(tmp.absolutePath).st_mode and 0x1FF
                if (tmpMode != MODE_FILE_0600) {
                    throw SecurityException("Refusing to commit $label with unexpected mode ${Integer.toOctalString(tmpMode)}")
                }
                Os.rename(tmp.absolutePath, targetFile.absolutePath)
                val finalMode = Os.stat(targetFile.absolutePath).st_mode and 0x1FF
                if (finalMode != MODE_FILE_0600) {
                    runCatching { targetFile.delete() }
                    throw SecurityException("Secret file mode check failed for $label (${Integer.toOctalString(finalMode)})")
                }
            } catch (e: SecurityException) {
                runCatching { tmp.delete() }
                throw e
            } catch (t: Throwable) {
                runCatching { tmp.delete() }
                throw IOException("Failed to persist $label with strict 0600 permissions", t)
            }
        }

        private fun writeJvmNioFallback(tmp: File, targetFile: File, secretBytes: ByteArray) {
            val tmpPath = tmp.toPath()
            val targetPath = targetFile.toPath()
            val supportsPosix = runCatching {
                FileSystems.getDefault().supportedFileAttributeViews().contains("posix")
            }.getOrDefault(false)
            try {
                val options = setOf(StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
                val channel = if (supportsPosix) {
                    val attr = PosixFilePermissions.asFileAttribute(
                        PosixFilePermissions.fromString("rw-------"),
                    )
                    FileChannel.open(tmpPath, options, attr)
                } else {
                    FileChannel.open(tmpPath, options)
                }
                channel.use { ch ->
                    val buf = ByteBuffer.wrap(secretBytes)
                    while (buf.hasRemaining()) {
                        ch.write(buf)
                    }
                    ch.force(true)
                }
                if (supportsPosix) {
                    Files.setPosixFilePermissions(tmpPath, PosixFilePermissions.fromString("rw-------"))
                }
                try {
                    Files.move(
                        tmpPath,
                        targetPath,
                        StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE,
                    )
                } catch (_: AtomicMoveNotSupportedException) {
                    Files.move(tmpPath, targetPath, StandardCopyOption.REPLACE_EXISTING)
                }
            } catch (t: Throwable) {
                runCatching { Files.deleteIfExists(tmpPath) }
                throw t
            }
        }
    }

    init {
        rootDir.mkdirs()
        secretRootDir.mkdirs()
        cleanupOrphanTmpFiles(rootDir, SETTINGS_TMP_PREFIXES)
        cleanupOrphanTmpFiles(secretRootDir, SECRET_TMP_PREFIXES)
    }

    private fun cleanupOrphanTmpFiles(dir: File, allowedPrefixes: List<String>) {
        runCatching {
            dir.listFiles { f ->
                f.isFile &&
                    f.name.endsWith(".tmp") &&
                    allowedPrefixes.any { prefix -> f.name.startsWith(prefix) }
            }?.forEach { stale ->
                runCatching { stale.delete() }
            }
        }
    }

    private val settingsFile = File(rootDir, "vpn_settings.json")
    private val tailscaleAuthKeyFile = File(secretRootDir, "tailscale_auth_key.secret")
    private val aiApiKeyFile = File(secretRootDir, "ai_companion_key.secret")
    private val lock = Any()

    @Volatile
    private var cached: VpnSettings? = null

    fun getSettings(): VpnSettings = synchronized(lock) {
        cached?.let { return it }
        val loaded = if (settingsFile.isFile) {
            try {
                mergeWithDefaults(
                    base = VpnSettings(),
                    patch = JSONObject(settingsFile.readText(Charsets.UTF_8)),
                    lenient = true,
                )
            } catch (_: Throwable) {
                VpnSettings()
            }
        } else {
            VpnSettings()
        }
        cached = loaded
        loaded
    }

    fun getSettingsJson(): JSONObject = synchronized(lock) {
        getSettings().toJson(
            hasTailscaleAuthKey = hasTailscaleAuthKeyLocked(),
            hasAiApiKey = hasAiApiKeyLocked(),
        )
    }

    fun hasTailscaleAuthKey(): Boolean = synchronized(lock) {
        hasTailscaleAuthKeyLocked()
    }

    fun readTailscaleAuthKey(): String? = synchronized(lock) {
        if (!tailscaleAuthKeyFile.isFile) return null
        runCatching {
            tailscaleAuthKeyFile.readText(Charsets.UTF_8).trim().ifEmpty { null }
        }.getOrNull()
    }

    fun hasAiApiKey(): Boolean = synchronized(lock) {
        hasAiApiKeyLocked()
    }

    fun readAiApiKey(): String? = synchronized(lock) {
        if (!aiApiKeyFile.isFile) return null
        runCatching {
            aiApiKeyFile.readText(Charsets.UTF_8).trim().ifEmpty { null }
        }.getOrNull()
    }

    /**
     * Stores or clears the BYOK AI Companion API key strictly inside `noBackupFilesDir` (`0600`).
     * Never writes the key into `vpn_settings.json` or logs.
     */
    fun setAiApiKey(rawKey: String?): Boolean = synchronized(lock) {
        writePrivateSecretFileLocked(
            targetFile = aiApiKeyFile,
            rawKey = rawKey,
            label = "AI API key",
        )
    }

    /**
     * Stores or clears the Tailscale pre-auth key strictly inside `noBackupFilesDir` (`0600`).
     * Never writes the key into `vpn_settings.json` or logs.
     */
    fun setTailscaleAuthKey(rawKey: String?): Boolean = synchronized(lock) {
        writePrivateSecretFileLocked(
            targetFile = tailscaleAuthKeyFile,
            rawKey = rawKey,
            label = "Tailscale auth key",
        )
    }

    private fun writePrivateSecretFileLocked(
        targetFile: File,
        rawKey: String?,
        label: String,
    ): Boolean {
        val clean = rawKey?.trim().orEmpty()
        if (clean.isEmpty()) {
            if (targetFile.exists() && !targetFile.delete() && targetFile.exists()) {
                throw IOException("Failed to remove cleared $label file")
            }
            return false
        }
        if (clean.length > MAX_AUTH_KEY_CHARS || clean.any { it.isISOControl() || it.isWhitespace() }) {
            throw IllegalArgumentException("Invalid $label format")
        }
        secretFileWriter.writePrivateSecretAtomic(
            secretDir = secretRootDir,
            targetFile = targetFile,
            secretBytes = clean.toByteArray(Charsets.UTF_8),
            label = label,
        )
        return true
    }

    private fun hasTailscaleAuthKeyLocked(): Boolean {
        return tailscaleAuthKeyFile.isFile && tailscaleAuthKeyFile.length() > 0L
    }

    private fun hasAiApiKeyLocked(): Boolean {
        return aiApiKeyFile.isFile && aiApiKeyFile.length() > 0L
    }

    fun updateSettings(patch: JSONObject): Pair<VpnSettings, VpnSettings> = synchronized(lock) {
        val previous = getSettings()
        val updated = mergeWithDefaults(previous, patch, lenient = false)
        rootDir.mkdirs()
        val tmp = File(rootDir, ".vpn_settings.json.${UUID.randomUUID()}.tmp")
        val serializedBytes = updated.toPersistedJson().toString(2).toByteArray(Charsets.UTF_8)
        try {
            FileOutputStream(tmp).use { out ->
                out.write(serializedBytes)
                out.flush()
                out.fd.sync()
            }
            if (!tmp.renameTo(settingsFile)) {
                FileOutputStream(settingsFile).use { out ->
                    out.write(serializedBytes)
                    out.flush()
                    out.fd.sync()
                }
                tmp.delete()
            }
        } catch (t: Throwable) {
            runCatching { tmp.delete() }
            throw t
        }
        cached = updated
        previous to updated
    }

    private fun mergeWithDefaults(
        base: VpnSettings,
        patch: JSONObject,
        lenient: Boolean = false,
    ): VpnSettings {
        val bypassMode = patch.optNullableString("bypassMode")?.lowercase()?.takeIf {
            it in VALID_BYPASS_MODES
        } ?: base.bypassMode

        val mtu = if (patch.has("mtu") && !patch.isNull("mtu")) {
            patch.optInt("mtu", base.mtu).coerceIn(1280, 9000)
        } else {
            base.mtu
        }

        val ipv6 = if (patch.has("ipv6") && !patch.isNull("ipv6")) {
            patch.optBoolean("ipv6", base.ipv6)
        } else {
            base.ipv6
        }

        val bypassLan = if (patch.has("bypassLan") && !patch.isNull("bypassLan")) {
            patch.optBoolean("bypassLan", base.bypassLan)
        } else {
            base.bypassLan
        }

        val tunDns = patch.optNullableString("tunDns")?.trim()?.takeIf { isValidIpv4Literal(it) }
            ?: base.tunDns

        val autoConnect = if (patch.has("autoConnect") && !patch.isNull("autoConnect")) {
            patch.optBoolean("autoConnect", base.autoConnect)
        } else {
            base.autoConnect
        }

        val testUrl = if (patch.has("testUrl") && !patch.isNull("testUrl")) {
            val raw = patch.optNullableString("testUrl")?.trim().orEmpty()
            when {
                raw.isEmpty() -> ""
                isValidHttpUrl(raw) -> raw
                lenient -> base.testUrl
                else -> throw IllegalArgumentException(
                    "Invalid testUrl: must be a public http:// or https:// URL without credentials",
                )
            }
        } else {
            base.testUrl
        }

        val testTimeoutMs = if (patch.has("testTimeoutMs") && !patch.isNull("testTimeoutMs")) {
            patch.optInt("testTimeoutMs", base.testTimeoutMs).coerceIn(1000, 30_000)
        } else {
            base.testTimeoutMs
        }

        val testConcurrency = if (patch.has("testConcurrency") && !patch.isNull("testConcurrency")) {
            patch.optInt("testConcurrency", base.testConcurrency).coerceIn(1, 32)
        } else {
            base.testConcurrency
        }

        val logLevel = patch.optNullableString("logLevel")?.lowercase()?.takeIf {
            it in VALID_LOG_LEVELS
        } ?: base.logLevel

        val findProcessMode = patch.optNullableString("findProcessMode")?.lowercase()?.takeIf {
            it in VALID_FIND_PROCESS_MODES
        } ?: base.findProcessMode

        val unifiedDelay = if (patch.has("unifiedDelay") && !patch.isNull("unifiedDelay")) {
            patch.optBoolean("unifiedDelay", base.unifiedDelay)
        } else {
            base.unifiedDelay
        }

        val tcpConcurrent = if (patch.has("tcpConcurrent") && !patch.isNull("tcpConcurrent")) {
            patch.optBoolean("tcpConcurrent", base.tcpConcurrent)
        } else {
            base.tcpConcurrent
        }

        val allowLan = if (patch.has("allowLan") && !patch.isNull("allowLan")) {
            patch.optBoolean("allowLan", base.allowLan)
        } else {
            base.allowLan
        }

        val mixedPort = if (patch.has("mixedPort") && !patch.isNull("mixedPort")) {
            val rawObj = patch.opt("mixedPort")
            val parsedPort: Int? = when (rawObj) {
                is Number -> {
                    val asDouble = rawObj.toDouble()
                    val asInt = rawObj.toInt()
                    if (asDouble.isFinite() && asDouble == asInt.toDouble()) asInt else null
                }
                is String -> rawObj.trim().toIntOrNull()
                else -> null
            }
            if (parsedPort != null && (parsedPort == 0 || parsedPort in 1024..65535)) {
                parsedPort
            } else if (lenient) {
                base.mixedPort
            } else {
                throw IllegalArgumentException(
                    "Invalid mixedPort: must be 0 (inherit YAML) or an unprivileged port in 1024..65535",
                )
            }
        } else {
            base.mixedPort
        }

        val backgroundMemoryTrim = if (patch.has("backgroundMemoryTrim") && !patch.isNull("backgroundMemoryTrim")) {
            patch.optBoolean("backgroundMemoryTrim", base.backgroundMemoryTrim)
        } else {
            base.backgroundMemoryTrim
        }

        val showNotificationSpeed = if (patch.has("showNotificationSpeed") && !patch.isNull("showNotificationSpeed")) {
            patch.optBoolean("showNotificationSpeed", base.showNotificationSpeed)
        } else {
            base.showNotificationSpeed
        }

        val tailscaleEnabled = if (patch.has("tailscaleEnabled") && !patch.isNull("tailscaleEnabled")) {
            patch.optBoolean("tailscaleEnabled", base.tailscaleEnabled)
        } else {
            base.tailscaleEnabled
        }

        val tailscaleHostname = if (patch.has("tailscaleHostname")) {
            val raw = patch.optNullableString("tailscaleHostname")?.trim().orEmpty()
            if (raw.isEmpty()) {
                ""
            } else {
                raw.filter { !it.isISOControl() && !it.isWhitespace() }.take(63)
            }
        } else {
            base.tailscaleHostname
        }

        val tailscaleControlUrl = if (patch.has("tailscaleControlUrl")) {
            val raw = patch.optNullableString("tailscaleControlUrl")?.trim().orEmpty()
            if (raw.isEmpty()) {
                ""
            } else {
                val normalized = ExternalUrlValidator.normalizeControlUrl(raw)
                when {
                    normalized != null -> normalized
                    lenient -> base.tailscaleControlUrl
                    else -> throw IllegalArgumentException(
                        "Invalid Tailscale control URL (must be https:// with a valid host and no credentials)",
                    )
                }
            }
        } else {
            base.tailscaleControlUrl
        }

        val tailscaleAcceptRoutes = if (patch.has("tailscaleAcceptRoutes") && !patch.isNull("tailscaleAcceptRoutes")) {
            patch.optBoolean("tailscaleAcceptRoutes", base.tailscaleAcceptRoutes)
        } else {
            base.tailscaleAcceptRoutes
        }

        val tailscaleExitNode = if (patch.has("tailscaleExitNode")) {
            val raw = patch.optNullableString("tailscaleExitNode")?.trim().orEmpty()
            raw.filter { !it.isISOControl() && !it.isWhitespace() }.take(128)
        } else {
            base.tailscaleExitNode
        }

        val tailscaleExitNodeAllowLan = if (patch.has("tailscaleExitNodeAllowLan") && !patch.isNull("tailscaleExitNodeAllowLan")) {
            patch.optBoolean("tailscaleExitNodeAllowLan", base.tailscaleExitNodeAllowLan)
        } else {
            base.tailscaleExitNodeAllowLan
        }

        val tailscaleEphemeral = if (patch.has("tailscaleEphemeral") && !patch.isNull("tailscaleEphemeral")) {
            patch.optBoolean("tailscaleEphemeral", base.tailscaleEphemeral)
        } else {
            base.tailscaleEphemeral
        }

        val tailscaleDialerProxy = if (patch.has("tailscaleDialerProxy")) {
            val raw = patch.optNullableString("tailscaleDialerProxy")?.trim().orEmpty()
            if (raw.uppercase(Locale.US) == "TAILSCALE") {
                if (lenient) base.tailscaleDialerProxy
                else throw IllegalArgumentException("tailscaleDialerProxy cannot reference TAILSCALE (self-loop)")
            } else {
                raw.filter { !it.isISOControl() }.take(128)
            }
        } else {
            base.tailscaleDialerProxy
        }

        val aiEnabled = if (patch.has("aiEnabled") && !patch.isNull("aiEnabled")) {
            patch.optBoolean("aiEnabled", base.aiEnabled)
        } else {
            base.aiEnabled
        }

        val aiProvider = if (patch.has("aiProvider")) {
            patch.optNullableString("aiProvider")?.trim()?.lowercase(Locale.US)?.takeIf {
                it in VALID_AI_PROVIDERS
            } ?: base.aiProvider
        } else {
            base.aiProvider
        }
        val providerChanged = aiProvider != base.aiProvider

        val aiBaseUrl = if (patch.has("aiBaseUrl")) {
            val raw = patch.optNullableString("aiBaseUrl")?.trim().orEmpty()
            if (raw.isEmpty()) {
                ""
            } else if (lenient) {
                runCatching { AiCompanionClient.validateAndNormalizeBaseUrl(raw, aiProvider).baseUrl }
                    .getOrDefault("")
            } else {
                AiCompanionClient.validateAndNormalizeBaseUrl(raw, aiProvider).baseUrl
            }
        } else if (providerChanged) {
            // Reset previous provider's custom endpoint so the new provider's API key is never sent there.
            ""
        } else {
            base.aiBaseUrl
        }

        val aiModel = if (patch.has("aiModel")) {
            val raw = patch.optNullableString("aiModel")?.trim().orEmpty()
            if (raw.isEmpty()) {
                ""
            } else if (lenient) {
                runCatching { AiCompanionClient.normalizeModel(raw, aiProvider) }.getOrDefault("")
            } else {
                AiCompanionClient.normalizeModel(raw, aiProvider)
            }
        } else if (providerChanged) {
            // Reset previous provider's model ID so non-slash IDs (e.g., gpt-4o-mini) are never sent to Gemini/DeepSeek.
            ""
        } else {
            base.aiModel
        }

        val aiSystemPrompt = if (patch.has("aiSystemPrompt")) {
            val raw = patch.optNullableString("aiSystemPrompt")?.trim().orEmpty()
            raw.filter { !it.isISOControl() || it == '\n' || it == '\t' }.take(MAX_AI_SYSTEM_PROMPT_CHARS)
        } else {
            base.aiSystemPrompt
        }

        return VpnSettings(
            bypassMode = bypassMode,
            mtu = mtu,
            ipv6 = ipv6,
            bypassLan = bypassLan,
            tunDns = tunDns,
            autoConnect = autoConnect,
            testUrl = testUrl,
            testTimeoutMs = testTimeoutMs,
            testConcurrency = testConcurrency,
            logLevel = logLevel,
            findProcessMode = findProcessMode,
            unifiedDelay = unifiedDelay,
            tcpConcurrent = tcpConcurrent,
            allowLan = allowLan,
            mixedPort = mixedPort,
            backgroundMemoryTrim = backgroundMemoryTrim,
            showNotificationSpeed = showNotificationSpeed,
            tailscaleEnabled = tailscaleEnabled,
            tailscaleHostname = tailscaleHostname,
            tailscaleControlUrl = tailscaleControlUrl,
            tailscaleAcceptRoutes = tailscaleAcceptRoutes,
            tailscaleExitNode = tailscaleExitNode,
            tailscaleExitNodeAllowLan = tailscaleExitNodeAllowLan,
            tailscaleEphemeral = tailscaleEphemeral,
            tailscaleDialerProxy = tailscaleDialerProxy,
            aiEnabled = aiEnabled,
            aiProvider = aiProvider,
            aiBaseUrl = aiBaseUrl,
            aiModel = aiModel,
            aiSystemPrompt = aiSystemPrompt,
        )
    }

    private fun isValidIpv4Literal(text: String): Boolean {
        if (!IPV4_REGEX.matches(text)) return false
        if (text == "172.19.0.1" || text == "255.255.255.255") return false
        val rawBytes = AiCompanionClient.parseIpv4LiteralBytes(text) ?: return false
        return try {
            val addr = InetAddress.getByAddress(rawBytes) as? Inet4Address ?: return false
            !addr.isAnyLocalAddress && !addr.isLoopbackAddress && !addr.isMulticastAddress
        } catch (_: Throwable) {
            false
        }
    }

    private fun isValidHttpUrl(text: String): Boolean {
        if (text.length > MAX_TEST_URL_CHARS) return false
        if (text.any { it.isISOControl() || it.isWhitespace() || it == '\\' }) return false
        return try {
            val uri = java.net.URI(text)
            val scheme = uri.scheme?.lowercase(Locale.US) ?: return false
            if (scheme != "https" && scheme != "http") return false
            if (uri.rawUserInfo != null || uri.userInfo != null) return false
            if (uri.rawFragment != null) return false
            if (uri.rawAuthority?.contains('%') == true || uri.rawAuthority?.contains('@') == true) return false
            val port = uri.port
            if (port != -1 && port !in 1..65535) return false
            val rawHost = uri.host?.trim() ?: return false
            if (rawHost.contains('%') || (rawHost.startsWith("[") != rawHost.endsWith("]"))) return false
            val host = rawHost.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
            if (host.isEmpty()) return false
            if (host == "localhost" || host.endsWith(".localhost") || AiCompanionClient.isBlockedHostLiteral(host)) {
                return false
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    companion object {
        private const val MAX_AUTH_KEY_CHARS = 512
        private const val MAX_AI_SYSTEM_PROMPT_CHARS = 800
        private const val MAX_TEST_URL_CHARS = 512
        private val VALID_BYPASS_MODES = setOf("blacklist", "whitelist")
        private val VALID_LOG_LEVELS = setOf("silent", "error", "warning", "info", "debug")
        private val VALID_FIND_PROCESS_MODES = setOf("always", "strict", "off")
        private val VALID_AI_PROVIDERS = setOf(
            AiCompanionClient.PROVIDER_OPENAI,
            AiCompanionClient.PROVIDER_GEMINI,
            AiCompanionClient.PROVIDER_DEEPSEEK,
        )
        private val IPV4_REGEX = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")
        private val SETTINGS_TMP_PREFIXES = listOf(".vpn_settings.json.")
        private val SECRET_TMP_PREFIXES = listOf(".tailscale_auth_key.secret.", ".ai_companion_key.secret.")
    }
}
