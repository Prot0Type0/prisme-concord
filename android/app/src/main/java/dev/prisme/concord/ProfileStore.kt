package dev.prisme.concord

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.Locale
import java.util.UUID

data class ProfileMeta(
    val id: String,
    val name: String,
    val sourceType: String, // "url" | "file" | "yaml"
    val sourceUrl: String?,
    val updatedAt: Long,
    val sizeBytes: Long,
    val active: Boolean,
    val subscriptionUpload: Long? = null,
    val subscriptionDownload: Long? = null,
    val subscriptionTotal: Long? = null,
    val subscriptionExpire: Long? = null,
    val updateIntervalHours: Int? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("sourceType", sourceType)
        .put("sourceUrl", sourceUrl ?: JSONObject.NULL)
        .put("updatedAt", updatedAt)
        .put("sizeBytes", sizeBytes)
        .put("active", active)
        .apply {
            if (subscriptionUpload != null) put("subscriptionUpload", subscriptionUpload)
            if (subscriptionDownload != null) put("subscriptionDownload", subscriptionDownload)
            if (subscriptionTotal != null) put("subscriptionTotal", subscriptionTotal)
            if (subscriptionExpire != null) put("subscriptionExpire", subscriptionExpire)
            if (updateIntervalHours != null) put("updateIntervalHours", updateIntervalHours)
        }
}

data class DeleteProfileResult(
    val removed: Boolean,
    val wasActive: Boolean,
    val nextActiveId: String?,
)

/**
 * App-private storage (`filesDir`) for YAML profiles and per-app VPN bypass packages.
 * Profiles are stored exclusively inside private app storage and never logged.
 */
class ProfileStore internal constructor(
    private val rootDir: File,
    private val selfPackageName: String = "dev.prisme.concord",
    private val openContentInput: ((Uri) -> InputStream?)? = null,
    private val indexWriteInterceptor: (() -> Unit)? = null,
) {
    constructor(context: Context) : this(
        rootDir = File(context.applicationContext.filesDir, "profiles"),
        selfPackageName = context.applicationContext.packageName,
        openContentInput = { uri -> context.applicationContext.contentResolver.openInputStream(uri) },
    )

    private class RefCountedLock {
        val monitor = Any()
        var refs: Int = 0
    }

    private val indexFile = File(rootDir, "index.json")
    private val bypassFile = File(rootDir, "bypass.json")
    private val lock = Any()
    private val refreshLocksGuard = Any()
    private val refreshLocks = HashMap<String, RefCountedLock>()

    init {
        rootDir.mkdirs()
        synchronized(lock) {
            cleanupOrphanTmpFilesLocked()
        }
    }

    internal data class SubscriptionUserinfo(
        val upload: Long? = null,
        val download: Long? = null,
        val total: Long? = null,
        val expire: Long? = null,
    )

    internal data class SubscriptionMetadata(
        val upload: Long? = null,
        val download: Long? = null,
        val total: Long? = null,
        val expire: Long? = null,
        val updateIntervalHours: Int? = null,
    )

    internal data class DownloadedSubscription(
        val bytes: ByteArray,
        val metadata: SubscriptionMetadata = SubscriptionMetadata(),
        val suggestedName: String? = null,
    )

    companion object {
        private const val MAX_PROFILE_BYTES = 16L * 1024L * 1024L // 16 MiB
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 25_000
        private const val MAX_PROFILE_NAME_CHARS = 80
        private const val MAX_SUBSCRIPTION_HEADER_CHARS = 4096
        internal const val MIN_UPDATE_INTERVAL_HOURS = 1
        internal const val MAX_UPDATE_INTERVAL_HOURS = 8760
        private val SAFE_ID_REGEX = Regex("^[a-zA-Z0-9_-]{1,64}$")
        private val BACKUP_YAML_TMP_REGEX = Regex("^\\.([a-zA-Z0-9_-]{1,64})\\.yaml\\.[a-zA-Z0-9-]+\\.bak\\.tmp$")

        internal fun parseSubscriptionUserinfo(header: String?): SubscriptionUserinfo {
            val raw = header?.trim().orEmpty()
            if (raw.isEmpty() || raw.length > MAX_SUBSCRIPTION_HEADER_CHARS) {
                return SubscriptionUserinfo()
            }
            var upload: Long? = null
            var download: Long? = null
            var total: Long? = null
            var expire: Long? = null
            for (part in raw.split(';')) {
                val eq = part.indexOf('=')
                if (eq <= 0) continue
                val key = part.substring(0, eq).trim().lowercase(Locale.US)
                val valueStr = part.substring(eq + 1).trim()
                if (valueStr.isEmpty() || !valueStr.all { it in '0'..'9' }) continue
                val parsed = valueStr.toLongOrNull() ?: continue
                if (parsed < 0L) continue
                when (key) {
                    "upload" -> upload = parsed
                    "download" -> download = parsed
                    "total" -> total = parsed
                    "expire" -> expire = parsed
                }
            }
            return SubscriptionUserinfo(
                upload = upload,
                download = download,
                total = total,
                expire = expire,
            )
        }

        internal fun parseProfileUpdateIntervalHours(header: String?): Int? {
            val trimmed = header?.trim().orEmpty()
            if (trimmed.isEmpty() || trimmed.length > 16 || !trimmed.all { it in '0'..'9' }) {
                return null
            }
            val hours = trimmed.toIntOrNull() ?: return null
            return hours.takeIf { it in MIN_UPDATE_INTERVAL_HOURS..MAX_UPDATE_INTERVAL_HOURS }
        }

        /**
         * Parses `Content-Disposition` filename parameters per RFC 6266 / RFC 5987, preferring
         * UTF-8 `filename*=` over `filename=` and strictly stripping path separators, traversal
         * segments, ISO control characters, and Unicode BiDi override characters.
         */
        internal fun parseContentDispositionFilename(header: String?): String? {
            val raw = header?.trim().orEmpty()
            if (raw.isEmpty() || raw.length > MAX_SUBSCRIPTION_HEADER_CHARS) {
                return null
            }
            var rawExtFilename: String? = null
            var rawFilename: String? = null
            val len = raw.length
            var i = 0
            while (i < len) {
                while (i < len && (raw[i] == ';' || raw[i].isWhitespace())) i++
                if (i >= len) break
                val nameStart = i
                while (i < len && raw[i] != '=' && raw[i] != ';') i++
                val paramName = raw.substring(nameStart, i).trim().lowercase(Locale.US)
                if (i >= len || raw[i] == ';') {
                    continue
                }
                i++ // consume '='
                while (i < len && raw[i].isWhitespace()) i++
                if (i >= len) break

                val value: String
                if (raw[i] == '"') {
                    i++ // consume opening quote
                    val sb = StringBuilder()
                    while (i < len) {
                        val ch = raw[i]
                        if (ch == '"') {
                            i++
                            break
                        }
                        if (ch == '\\' && i + 1 < len) {
                            val next = raw[i + 1]
                            if (next == '"' || next == '\\') {
                                sb.append(next)
                                i += 2
                            } else {
                                // Preserve literal backslash for non-compliant Windows paths so
                                // sanitizeDispositionFilename() can strip the directory prefix.
                                sb.append(ch)
                                i++
                            }
                        } else {
                            sb.append(ch)
                            i++
                        }
                    }
                    while (i < len && raw[i] != ';') i++
                    value = sb.toString()
                } else {
                    val valStart = i
                    while (i < len && raw[i] != ';') i++
                    value = raw.substring(valStart, i).trim()
                }

                when (paramName) {
                    "filename*" -> if (rawExtFilename == null) rawExtFilename = value
                    "filename" -> if (rawFilename == null) rawFilename = value
                }
            }

            if (rawExtFilename != null) {
                val decoded = decodeRfc5987Utf8(rawExtFilename)
                if (decoded != null) {
                    val sanitized = sanitizeDispositionFilename(decoded)
                    if (sanitized != null) return sanitized
                }
            }
            if (rawFilename != null) {
                val sanitized = sanitizeDispositionFilename(rawFilename)
                if (sanitized != null) return sanitized
            }
            return null
        }

        private fun decodeRfc5987Utf8(rawExtValue: String): String? {
            val trimmed = rawExtValue.trim()
            val firstQuote = trimmed.indexOf('\'')
            if (firstQuote <= 0) return null
            val secondQuote = trimmed.indexOf('\'', firstQuote + 1)
            if (secondQuote < 0) return null
            val charset = trimmed.substring(0, firstQuote).trim().lowercase(Locale.US)
            if (charset != "utf-8" && charset != "utf8") return null
            val encoded = trimmed.substring(secondQuote + 1)
            if (encoded.isEmpty()) return null
            return percentDecodeUtf8Strict(encoded)
        }

        private fun percentDecodeUtf8Strict(raw: String): String? {
            val len = raw.length
            val out = ByteArrayOutputStream(len)
            var i = 0
            while (i < len) {
                val ch = raw[i]
                if (ch == '%') {
                    if (i + 2 >= len) return null
                    val hi = Character.digit(raw[i + 1], 16)
                    val lo = Character.digit(raw[i + 2], 16)
                    if (hi < 0 || lo < 0) return null
                    out.write((hi shl 4) or lo)
                    i += 3
                } else if (ch.code < 0x80) {
                    out.write(ch.code)
                    i++
                } else if (Character.isHighSurrogate(ch) && i + 1 < len && Character.isLowSurrogate(raw[i + 1])) {
                    out.write(raw.substring(i, i + 2).toByteArray(Charsets.UTF_8))
                    i += 2
                } else {
                    out.write(ch.toString().toByteArray(Charsets.UTF_8))
                    i++
                }
            }
            return try {
                Charsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(out.toByteArray()))
                    .toString()
            } catch (_: Throwable) {
                null
            }
        }

        private fun isBidiControlChar(ch: Char): Boolean {
            return ch == '\u061C' ||
                ch == '\u200E' || ch == '\u200F' ||
                ch in '\u202A'..'\u202E' ||
                ch in '\u2066'..'\u2069'
        }

        private fun truncateCodePointsSafe(s: String, maxChars: Int): String {
            if (s.length <= maxChars) return s
            var end = maxChars
            if (end > 0 && Character.isHighSurrogate(s[end - 1])) {
                end--
            }
            return s.substring(0, end)
        }

        private fun sanitizeDispositionFilename(raw: String): String? {
            if (raw.isEmpty()) return null
            val noControls = buildString(raw.length) {
                for (ch in raw) {
                    if (!ch.isISOControl() && !isBidiControlChar(ch)) {
                        append(ch)
                    }
                }
            }
            val basename = noControls
                .substringAfterLast('/')
                .substringAfterLast('\\')
                .trim()
            if (basename.isEmpty() || basename == "." || basename == "..") {
                return null
            }
            val withoutYamlExt = when {
                basename.endsWith(".yaml", ignoreCase = true) -> basename.dropLast(5)
                basename.endsWith(".yml", ignoreCase = true) -> basename.dropLast(4)
                else -> basename
            }.trim()
            if (withoutYamlExt.isEmpty() || withoutYamlExt == "." || withoutYamlExt == ".." || withoutYamlExt.all { it == '.' }) {
                return null
            }
            val capped = truncateCodePointsSafe(withoutYamlExt, MAX_PROFILE_NAME_CHARS).trim()
            if (capped.isEmpty() || capped == "." || capped == ".." || capped.all { it == '.' }) {
                return null
            }
            return capped
        }

        private fun JSONObject.optNonNegativeLongOrNull(key: String): Long? {
            if (!has(key) || isNull(key)) return null
            val parsed = when (val raw = opt(key)) {
                is Long -> raw
                is Int -> raw.toLong()
                is Short -> raw.toLong()
                is Byte -> raw.toLong()
                is String -> raw.trim().takeIf { s -> s.isNotEmpty() && s.all { it in '0'..'9' } }?.toLongOrNull()
                else -> null
            } ?: return null
            return parsed.takeIf { it >= 0L }
        }

        private fun JSONObject.optUpdateIntervalHoursOrNull(key: String): Int? {
            if (!has(key) || isNull(key)) return null
            val parsed = when (val raw = opt(key)) {
                is Int -> raw
                is Long -> if (raw in Int.MIN_VALUE..Int.MAX_VALUE) raw.toInt() else null
                is Short -> raw.toInt()
                is Byte -> raw.toInt()
                is String -> raw.trim().takeIf { s -> s.isNotEmpty() && s.all { it in '0'..'9' } }?.toIntOrNull()
                else -> null
            } ?: return null
            return parsed.takeIf { it in MIN_UPDATE_INTERVAL_HOURS..MAX_UPDATE_INTERVAL_HOURS }
        }

        private fun getHeaderIgnoreCase(conn: HttpURLConnection, name: String): String? {
            conn.getHeaderField(name)?.let { return it }
            return conn.headerFields.entries
                .firstOrNull { (k, _) -> k != null && k.equals(name, ignoreCase = true) }
                ?.value
                ?.lastOrNull()
        }
    }

    private fun readIndexLocked(): JSONObject {
        if (!indexFile.isFile) {
            return JSONObject()
                .put("activeId", JSONObject.NULL)
                .put("profiles", JSONArray())
        }
        return try {
            JSONObject(indexFile.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            JSONObject()
                .put("activeId", JSONObject.NULL)
                .put("profiles", JSONArray())
        }
    }

    private inline fun <T> withProfileRefreshLock(id: String, block: () -> T): T {
        val entry = synchronized(refreshLocksGuard) {
            val existing = refreshLocks[id] ?: RefCountedLock().also { refreshLocks[id] = it }
            existing.refs++
            existing
        }
        return try {
            synchronized(entry.monitor) {
                block()
            }
        } finally {
            synchronized(refreshLocksGuard) {
                entry.refs--
                if (entry.refs <= 0 && refreshLocks[id] === entry) {
                    refreshLocks.remove(id)
                }
            }
        }
    }

    private fun cleanupOrphanTmpFilesLocked() {
        val tmpFiles = rootDir.listFiles { f ->
            f.isFile && f.name.startsWith(".") && f.name.endsWith(".tmp")
        } ?: return
        if (tmpFiles.isEmpty()) return

        val indexedIds = HashSet<String>()
        val arr = readIndexLocked().optJSONArray("profiles")
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val id = arr.optJSONObject(i)?.optNullableString("id")
                if (id != null && SAFE_ID_REGEX.matches(id)) {
                    indexedIds.add(id)
                }
            }
        }

        // Recover any backup YAML left behind if the process died mid-saveProfile before rollback.
        val backupsById = HashMap<String, MutableList<File>>()
        for (file in tmpFiles) {
            val match = BACKUP_YAML_TMP_REGEX.matchEntire(file.name) ?: continue
            val id = match.groupValues[1]
            if (id in indexedIds) {
                backupsById.getOrPut(id) { ArrayList() }.add(file)
            }
        }
        for ((id, backups) in backupsById) {
            val target = profileFileFor(id)
            if (!target.isFile) {
                val newest = backups.maxByOrNull { it.lastModified() }
                if (newest != null) {
                    restoreBackupFileLocked(newest, target)
                }
            }
        }

        for (file in tmpFiles) {
            if (file.exists()) {
                runCatching { file.delete() }
            }
        }
    }

    private fun writeFileSyncedLocked(file: File, bytes: ByteArray) {
        FileOutputStream(file).use { out ->
            out.write(bytes)
            out.flush()
            out.fd.sync()
        }
    }

    private fun restoreBackupFileLocked(backupFile: File, targetFile: File) {
        if (!backupFile.isFile) return
        if (targetFile.exists()) {
            runCatching { targetFile.delete() }
        }
        if (!backupFile.renameTo(targetFile)) {
            runCatching {
                writeFileSyncedLocked(targetFile, backupFile.readBytes())
                backupFile.delete()
            }
        }
    }

    private fun writeBytesAtomicLocked(targetFile: File, labelPrefix: String, bytes: ByteArray) {
        rootDir.mkdirs()
        val tmp = File(rootDir, ".$labelPrefix.${UUID.randomUUID()}.tmp")
        try {
            writeFileSyncedLocked(tmp, bytes)
            if (!tmp.renameTo(targetFile)) {
                writeFileSyncedLocked(targetFile, bytes)
                tmp.delete()
            }
        } catch (t: Throwable) {
            runCatching { tmp.delete() }
            throw t
        }
    }

    private fun writeIndexLocked(index: JSONObject) {
        indexWriteInterceptor?.invoke()
        writeBytesAtomicLocked(
            targetFile = indexFile,
            labelPrefix = "index.json",
            bytes = index.toString(2).toByteArray(Charsets.UTF_8),
        )
    }

    private fun profileFileFor(id: String): File {
        require(SAFE_ID_REGEX.matches(id)) { "Invalid profile id" }
        return File(rootDir, "$id.yaml")
    }

    fun listProfiles(): List<ProfileMeta> = synchronized(lock) {
        val index = readIndexLocked()
        val activeId = index.optNullableString("activeId")
        val arr = index.optJSONArray("profiles") ?: JSONArray()
        val result = ArrayList<ProfileMeta>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val id = item.optNullableString("id") ?: continue
            if (!SAFE_ID_REGEX.matches(id)) continue
            val file = profileFileFor(id)
            if (!file.isFile) continue
            result.add(
                ProfileMeta(
                    id = id,
                    name = item.optNullableString("name") ?: "Profile",
                    sourceType = item.optNullableString("sourceType") ?: "yaml",
                    sourceUrl = item.optNullableString("sourceUrl"),
                    updatedAt = item.optLong("updatedAt", file.lastModified()),
                    sizeBytes = file.length(),
                    active = id == activeId,
                    subscriptionUpload = item.optNonNegativeLongOrNull("subscriptionUpload"),
                    subscriptionDownload = item.optNonNegativeLongOrNull("subscriptionDownload"),
                    subscriptionTotal = item.optNonNegativeLongOrNull("subscriptionTotal"),
                    subscriptionExpire = item.optNonNegativeLongOrNull("subscriptionExpire"),
                    updateIntervalHours = item.optUpdateIntervalHoursOrNull("updateIntervalHours"),
                ),
            )
        }
        result
    }

    fun listProfilesJson(): JSONArray {
        val arr = JSONArray()
        for (meta in listProfiles()) {
            arr.put(meta.toJson())
        }
        return arr
    }

    fun getActiveProfile(): Pair<ProfileMeta, File>? = synchronized(lock) {
        val active = listProfiles().firstOrNull { it.active } ?: return null
        val file = profileFileFor(active.id)
        if (!file.isFile) null else (active to file)
    }

    fun getProfileFile(id: String): File? = synchronized(lock) {
        if (!SAFE_ID_REGEX.matches(id)) return null
        val file = profileFileFor(id)
        if (file.isFile) file else null
    }

    fun saveProfile(
        name: String,
        yamlContent: ByteArray,
        sourceType: String,
        sourceUrl: String? = null,
        existingId: String? = null,
        requireExisting: Boolean = false,
        subscriptionUpload: Long? = null,
        subscriptionDownload: Long? = null,
        subscriptionTotal: Long? = null,
        subscriptionExpire: Long? = null,
        updateIntervalHours: Int? = null,
    ): ProfileMeta {
        if (yamlContent.isEmpty()) {
            throw IllegalArgumentException("Profile YAML is empty")
        }
        if (yamlContent.size.toLong() > MAX_PROFILE_BYTES) {
            throw IllegalArgumentException("Profile exceeds 16 MiB limit")
        }
        val cleanName = truncateCodePointsSafe(name.trim().ifEmpty { "Profile" }, MAX_PROFILE_NAME_CHARS)
        val cleanUpload = subscriptionUpload?.takeIf { it >= 0L }
        val cleanDownload = subscriptionDownload?.takeIf { it >= 0L }
        val cleanTotal = subscriptionTotal?.takeIf { it >= 0L }
        val cleanExpire = subscriptionExpire?.takeIf { it >= 0L }
        val cleanUpdateInterval = updateIntervalHours?.takeIf {
            it in MIN_UPDATE_INTERVAL_HOURS..MAX_UPDATE_INTERVAL_HOURS
        }

        fun applySubscriptionMetadata(obj: JSONObject) {
            if (cleanUpload != null) obj.put("subscriptionUpload", cleanUpload) else obj.remove("subscriptionUpload")
            if (cleanDownload != null) obj.put("subscriptionDownload", cleanDownload) else obj.remove("subscriptionDownload")
            if (cleanTotal != null) obj.put("subscriptionTotal", cleanTotal) else obj.remove("subscriptionTotal")
            if (cleanExpire != null) obj.put("subscriptionExpire", cleanExpire) else obj.remove("subscriptionExpire")
            if (cleanUpdateInterval != null) obj.put("updateIntervalHours", cleanUpdateInterval) else obj.remove("updateIntervalHours")
        }

        return synchronized(lock) {
            val index = readIndexLocked()
            val arr = index.optJSONArray("profiles") ?: JSONArray()
            val id = if (existingId != null && SAFE_ID_REGEX.matches(existingId)) {
                existingId
            } else {
                "p_" + UUID.randomUUID().toString().replace("-", "").take(12)
            }
            if (requireExisting) {
                var exists = false
                for (i in 0 until arr.length()) {
                    if (arr.optJSONObject(i)?.optNullableString("id") == id) {
                        exists = true
                        break
                    }
                }
                if (!exists) {
                    throw IllegalStateException("Profile was deleted while refreshing")
                }
            }
            val file = profileFileFor(id)
            rootDir.mkdirs()
            val stagedYaml = File(rootDir, ".$id.yaml.${UUID.randomUUID()}.tmp")
            var backupFile: File? = null
            var targetCommitted = false
            try {
                writeFileSyncedLocked(stagedYaml, yamlContent)
                if (file.isFile) {
                    val bak = File(rootDir, ".$id.yaml.${UUID.randomUUID()}.bak.tmp")
                    if (!file.renameTo(bak)) {
                        writeFileSyncedLocked(bak, file.readBytes())
                    }
                    backupFile = bak
                }
                if (!stagedYaml.renameTo(file)) {
                    writeFileSyncedLocked(file, yamlContent)
                    stagedYaml.delete()
                }
                targetCommitted = true

                val now = System.currentTimeMillis()
                var replaced = false
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    if (obj.optNullableString("id") == id) {
                        obj.put("name", cleanName)
                        obj.put("sourceType", sourceType)
                        obj.put("sourceUrl", sourceUrl ?: JSONObject.NULL)
                        obj.put("updatedAt", now)
                        applySubscriptionMetadata(obj)
                        replaced = true
                        break
                    }
                }
                if (!replaced) {
                    val entry = JSONObject()
                        .put("id", id)
                        .put("name", cleanName)
                        .put("sourceType", sourceType)
                        .put("sourceUrl", sourceUrl ?: JSONObject.NULL)
                        .put("updatedAt", now)
                    applySubscriptionMetadata(entry)
                    arr.put(entry)
                }
                index.put("profiles", arr)

                val currentActive = index.optNullableString("activeId")?.takeIf {
                    SAFE_ID_REGEX.matches(it) && profileFileFor(it).isFile
                }
                val activeId = currentActive ?: id
                index.put("activeId", activeId)
                writeIndexLocked(index)

                backupFile?.let { runCatching { it.delete() } }

                ProfileMeta(
                    id = id,
                    name = cleanName,
                    sourceType = sourceType,
                    sourceUrl = sourceUrl,
                    updatedAt = now,
                    sizeBytes = file.length(),
                    active = id == activeId,
                    subscriptionUpload = cleanUpload,
                    subscriptionDownload = cleanDownload,
                    subscriptionTotal = cleanTotal,
                    subscriptionExpire = cleanExpire,
                    updateIntervalHours = cleanUpdateInterval,
                )
            } catch (t: Throwable) {
                runCatching { stagedYaml.delete() }
                if (backupFile != null) {
                    restoreBackupFileLocked(backupFile, file)
                } else if (targetCommitted) {
                    runCatching { file.delete() }
                }
                throw t
            }
        }
    }

    fun selectProfile(id: String): ProfileMeta {
        if (!SAFE_ID_REGEX.matches(id)) {
            throw IllegalArgumentException("Invalid profile id")
        }
        return synchronized(lock) {
            val index = readIndexLocked()
            val profiles = listProfiles()
            val target = profiles.firstOrNull { it.id == id }
                ?: throw IllegalArgumentException("Profile not found")
            index.put("activeId", id)
            writeIndexLocked(index)
            target.copy(active = true)
        }
    }

    fun deleteProfileDetailed(id: String): DeleteProfileResult {
        if (!SAFE_ID_REGEX.matches(id)) {
            return DeleteProfileResult(removed = false, wasActive = false, nextActiveId = null)
        }
        return synchronized(lock) {
            val index = readIndexLocked()
            val prevActiveId = index.optNullableString("activeId")
            val arr = index.optJSONArray("profiles") ?: JSONArray()
            val updated = JSONArray()
            var removedFromIndex = false
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                if (obj.optNullableString("id") == id) {
                    removedFromIndex = true
                } else {
                    updated.put(obj)
                }
            }
            val fileDeleted = profileFileFor(id).delete()
            val removed = removedFromIndex || fileDeleted
            val wasActive = (prevActiveId == id) && removed
            index.put("profiles", updated)
            val nextActiveId: String? = if (prevActiveId == id) {
                var candidateId: String? = null
                for (i in 0 until updated.length()) {
                    val candidate = updated.optJSONObject(i)?.optNullableString("id")
                    if (candidate != null && SAFE_ID_REGEX.matches(candidate) && profileFileFor(candidate).isFile) {
                        candidateId = candidate
                        break
                    }
                }
                index.put("activeId", candidateId ?: JSONObject.NULL)
                candidateId
            } else {
                prevActiveId?.takeIf { SAFE_ID_REGEX.matches(it) && profileFileFor(it).isFile }
            }
            if (removed || prevActiveId == id) {
                writeIndexLocked(index)
            }
            DeleteProfileResult(
                removed = removed,
                wasActive = wasActive,
                nextActiveId = nextActiveId,
            )
        }
    }

    fun deleteProfile(id: String): Boolean = deleteProfileDetailed(id).removed

    fun importFromUrl(
        name: String,
        rawUrl: String,
        existingId: String? = null,
        requireExisting: Boolean = false,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): ProfileMeta {
        val parsed = validateRemoteSubscriptionUrl(rawUrl)
        val downloaded = downloadProfile(
            url = parsed,
            localHttpProxyPort = localHttpProxyPort,
            failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            localProxyBasicAuth = localProxyBasicAuth,
        )
        val derivedName = name.trim().ifEmpty {
            downloaded.suggestedName
                ?: parsed.host?.ifEmpty { "Subscription" }
                ?: "Subscription"
        }
        return saveProfile(
            name = derivedName,
            yamlContent = downloaded.bytes,
            sourceType = "url",
            sourceUrl = rawUrl.trim(),
            existingId = existingId,
            requireExisting = requireExisting,
            subscriptionUpload = downloaded.metadata.upload,
            subscriptionDownload = downloaded.metadata.download,
            subscriptionTotal = downloaded.metadata.total,
            subscriptionExpire = downloaded.metadata.expire,
            updateIntervalHours = downloaded.metadata.updateIntervalHours,
        )
    }

    fun refreshProfile(
        id: String,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): ProfileMeta {
        if (!SAFE_ID_REGEX.matches(id)) {
            throw IllegalArgumentException("Profile not found")
        }
        return withProfileRefreshLock(id) {
            val existing = listProfiles().firstOrNull { it.id == id }
                ?: throw IllegalArgumentException("Profile not found")
            val url = existing.sourceUrl
                ?: throw IllegalArgumentException("Profile has no remote source URL")
            importFromUrl(
                name = existing.name,
                rawUrl = url,
                existingId = existing.id,
                requireExisting = true,
                localHttpProxyPort = localHttpProxyPort,
                failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
                localProxyBasicAuth = localProxyBasicAuth,
            )
        }
    }

    fun importFromStagedFile(
        stagedFile: File,
        name: String,
        sourceType: String = "file",
    ): ProfileMeta {
        if (!stagedFile.isFile) {
            throw IllegalArgumentException("Staged profile file not found")
        }
        if (stagedFile.length() > MAX_PROFILE_BYTES) {
            throw IllegalArgumentException("Selected profile exceeds 16 MiB limit")
        }
        val bytes = stagedFile.inputStream().use { stream ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            var total = 0L
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                total += n
                if (total > MAX_PROFILE_BYTES) {
                    throw IllegalArgumentException("Selected profile exceeds 16 MiB limit")
                }
                out.write(buf, 0, n)
            }
            out.toByteArray()
        }
        val cleanName = name.trim().ifEmpty { "Imported Profile" }
        return saveProfile(
            name = cleanName,
            yamlContent = bytes,
            sourceType = sourceType,
            sourceUrl = null,
        )
    }

    fun importFromContentUri(uri: Uri, displayName: String?): ProfileMeta {
        val input = openContentInput?.invoke(uri)
            ?: throw IllegalArgumentException("Unable to read selected file")
        val bytes = input.use { stream ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0L
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                total += n
                if (total > MAX_PROFILE_BYTES) {
                    throw IllegalArgumentException("Selected profile exceeds 16 MiB limit")
                }
                out.write(buf, 0, n)
            }
            out.toByteArray()
        }
        val cleanName = displayName
            ?.substringBeforeLast('.')
            ?.trim()
            ?.ifEmpty { null }
            ?: "Imported Profile"
        return saveProfile(
            name = cleanName,
            yamlContent = bytes,
            sourceType = "file",
            sourceUrl = null,
        )
    }

    private class SubscriptionHttpResponse(
        val statusCode: Int,
        val location: String?,
        val subscriptionUserinfo: String? = null,
        val profileUpdateInterval: String? = null,
        val contentDisposition: String? = null,
        private val streamProvider: () -> InputStream,
        private val closeAction: () -> Unit,
    ) : Closeable {
        fun openInputStream(): InputStream = streamProvider()
        override fun close() = closeAction()
    }

    internal fun downloadProfileBytes(
        url: URL,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): ByteArray = downloadProfile(
        url = url,
        localHttpProxyPort = localHttpProxyPort,
        failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
        localProxyBasicAuth = localProxyBasicAuth,
    ).bytes

    internal fun downloadProfile(
        url: URL,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): DownloadedSubscription {
        if (failClosedWhenProxyUnavailable && localHttpProxyPort !in 1..65535) {
            throw IOException(
                "Local VPN proxy is unavailable while tunnel is active (refusing direct subscription fetch to prevent IP leak)",
            )
        }
        val preferredProxy = if (localHttpProxyPort in 1..65535) {
            Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", localHttpProxyPort))
        } else {
            Proxy.NO_PROXY
        }
        val usingProxy = preferredProxy !== Proxy.NO_PROXY
        var current = url
        var redirects = 0
        while (redirects <= 5) {
            val rawHost = current.host?.trim().orEmpty()
            if (rawHost.contains('%') || (rawHost.startsWith("[") != rawHost.endsWith("]"))) {
                throw SecurityException("Blocked malformed or scoped host for subscription URL")
            }
            val host = rawHost.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
            val verifiedAddresses = verifySubscriptionHostSafe(host, usingProxy)
            val resp = openSubscriptionResponse(
                target = current,
                host = host,
                preferredProxy = preferredProxy,
                localHttpProxyPort = localHttpProxyPort,
                localProxyBasicAuth = localProxyBasicAuth,
                initialVerifiedAddresses = verifiedAddresses,
                failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            )
            try {
                val status = resp.statusCode
                if (status in 301..308) {
                    val loc = resp.location
                        ?: throw IllegalStateException("Redirect without Location header")
                    val nextUrl = URL(current, loc)
                    validateRemoteSubscriptionUrl(nextUrl.toExternalForm(), isRedirect = true)
                    current = nextUrl
                    redirects++
                    continue
                }
                if (status !in 200..299) {
                    throw IllegalStateException("HTTP $status while downloading profile")
                }
                val bytes = resp.openInputStream().use { stream ->
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(8192)
                    var total = 0L
                    while (true) {
                        val n = stream.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_PROFILE_BYTES) {
                            throw IllegalArgumentException("Remote profile exceeds 16 MiB limit")
                        }
                        out.write(buf, 0, n)
                    }
                    out.toByteArray()
                }
                val userinfo = parseSubscriptionUserinfo(resp.subscriptionUserinfo)
                val intervalHours = parseProfileUpdateIntervalHours(resp.profileUpdateInterval)
                val suggestedName = parseContentDispositionFilename(resp.contentDisposition)
                return DownloadedSubscription(
                    bytes = bytes,
                    metadata = SubscriptionMetadata(
                        upload = userinfo.upload,
                        download = userinfo.download,
                        total = userinfo.total,
                        expire = userinfo.expire,
                        updateIntervalHours = intervalHours,
                    ),
                    suggestedName = suggestedName,
                )
            } finally {
                resp.close()
            }
        }
        throw IllegalStateException("Too many redirects while downloading profile")
    }

    private fun openSubscriptionResponse(
        target: URL,
        host: String,
        preferredProxy: Proxy,
        localHttpProxyPort: Int,
        localProxyBasicAuth: String?,
        initialVerifiedAddresses: List<InetAddress>,
        failClosedWhenProxyUnavailable: Boolean = false,
    ): SubscriptionHttpResponse {
        fun configure(proxy: Proxy, pinnedAddresses: List<InetAddress>): HttpURLConnection {
            val conn = (target.openConnection(proxy) as HttpURLConnection).apply {
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "PrismeConcord/${BuildConfig.VERSION_NAME} clash-verge")
                setRequestProperty("Accept", "application/yaml, text/yaml, text/plain, */*")
            }
            if (proxy === Proxy.NO_PROXY) {
                AiCompanionClient.pinDirectHttpsConnection(
                    conn = conn,
                    expectedHost = host,
                    verifiedAddresses = pinnedAddresses,
                    connectTimeoutMs = CONNECT_TIMEOUT_MS,
                )
            }
            return conn
        }

        fun openDirectFallback(ce: ConnectException): SubscriptionHttpResponse {
            if (failClosedWhenProxyUnavailable) {
                throw IOException(
                    "Local VPN proxy refused connection while tunnel is active (refusing direct subscription fallback)",
                    ce,
                )
            }
            // VPN is inactive: strictly re-verify DNS with usingProxy = false before direct fallback!
            val directVerified = verifySubscriptionHostSafe(host, usingProxy = false)
            val directConn = configure(Proxy.NO_PROXY, directVerified)
            try {
                val code = directConn.responseCode
                return SubscriptionHttpResponse(
                    statusCode = code,
                    location = getHeaderIgnoreCase(directConn, "Location"),
                    subscriptionUserinfo = getHeaderIgnoreCase(directConn, "Subscription-Userinfo"),
                    profileUpdateInterval = getHeaderIgnoreCase(directConn, "Profile-Update-Interval"),
                    contentDisposition = getHeaderIgnoreCase(directConn, "Content-Disposition"),
                    streamProvider = { directConn.inputStream },
                    closeAction = { directConn.disconnect() },
                )
            } catch (t: Throwable) {
                directConn.disconnect()
                throw t
            }
        }

        val useAuthenticatedTunnel = preferredProxy !== Proxy.NO_PROXY &&
            localHttpProxyPort in 1..65535 &&
            !localProxyBasicAuth.isNullOrEmpty() &&
            target.protocol.equals("https", ignoreCase = true)

        if (useAuthenticatedTunnel) {
            val headers = linkedMapOf(
                "User-Agent" to "PrismeConcord/${BuildConfig.VERSION_NAME} clash-verge",
                "Accept" to "application/yaml, text/yaml, text/plain, */*",
            )
            return try {
                val resp = AiCompanionClient.openTunneledHttpsResponse(
                    url = target,
                    method = "GET",
                    headers = headers,
                    bodyBytes = null,
                    localHttpProxyPort = localHttpProxyPort,
                    localProxyBasicAuth = localProxyBasicAuth,
                    connectTimeoutMs = CONNECT_TIMEOUT_MS,
                    readTimeoutMs = READ_TIMEOUT_MS,
                    allowGzip = true,
                )
                SubscriptionHttpResponse(
                    statusCode = resp.statusCode,
                    location = resp.header("Location"),
                    subscriptionUserinfo = resp.header("Subscription-Userinfo"),
                    profileUpdateInterval = resp.header("Profile-Update-Interval"),
                    contentDisposition = resp.header("Content-Disposition"),
                    streamProvider = { resp.bodyStream },
                    closeAction = { resp.close() },
                )
            } catch (ce: ConnectException) {
                openDirectFallback(ce)
            }
        }

        val firstConn = configure(preferredProxy, initialVerifiedAddresses)
        try {
            val code = firstConn.responseCode
            return SubscriptionHttpResponse(
                statusCode = code,
                location = getHeaderIgnoreCase(firstConn, "Location"),
                subscriptionUserinfo = getHeaderIgnoreCase(firstConn, "Subscription-Userinfo"),
                profileUpdateInterval = getHeaderIgnoreCase(firstConn, "Profile-Update-Interval"),
                contentDisposition = getHeaderIgnoreCase(firstConn, "Content-Disposition"),
                streamProvider = { firstConn.inputStream },
                closeAction = { firstConn.disconnect() },
            )
        } catch (ce: ConnectException) {
            firstConn.disconnect()
            if (preferredProxy === Proxy.NO_PROXY) {
                throw ce
            }
            return openDirectFallback(ce)
        } catch (ioe: IOException) {
            firstConn.disconnect()
            throw ioe
        } catch (t: Throwable) {
            firstConn.disconnect()
            throw t
        }
    }

    internal fun validateRemoteSubscriptionUrl(rawUrl: String, isRedirect: Boolean = false): URL {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty() || trimmed.any { it.isISOControl() || it.isWhitespace() || it == '\\' }) {
            throw IllegalArgumentException("Malformed subscription URL")
        }
        val parsed = URL(trimmed)
        val protocol = parsed.protocol.lowercase(Locale.US)
        if (protocol == "http") {
            throw IllegalArgumentException(
                if (isRedirect) {
                    "HTTPS is required for subscription redirects (rejected http://)"
                } else {
                    "HTTPS is required for subscription URLs (cleartext HTTP is disabled for security)"
                },
            )
        }
        if (protocol != "https") {
            throw IllegalArgumentException(
                if (isRedirect) {
                    "HTTPS is required for subscription redirects (rejected $protocol://)"
                } else {
                    "Only HTTPS subscription URLs are supported"
                },
            )
        }
        if (!parsed.userInfo.isNullOrEmpty() || parsed.authority?.contains('@') == true) {
            throw SecurityException("Embedded credentials in subscription URL are forbidden")
        }
        val rawHost = parsed.host?.trim().orEmpty()
        if (rawHost.contains('%') || (rawHost.startsWith("[") != rawHost.endsWith("]"))) {
            throw SecurityException("Blocked SSRF / IPv6 Zone ID target host for subscription URL")
        }
        val host = rawHost.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (host.isEmpty()) {
            throw IllegalArgumentException("Subscription URL is missing a valid host")
        }
        if (host == "localhost" || host.endsWith(".localhost") || AiCompanionClient.isBlockedHostLiteral(host)) {
            throw SecurityException("Blocked SSRF / private target host for subscription URL: $host")
        }
        return parsed
    }

    internal fun verifySubscriptionHostSafe(host: String, usingProxy: Boolean): List<InetAddress> {
        val clean = host.trim().lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        if (clean.isEmpty() || clean == "localhost" || clean.endsWith(".localhost") || AiCompanionClient.isBlockedHostLiteral(host)) {
            throw SecurityException("Blocked SSRF / private target host for subscription URL: $host")
        }
        if (usingProxy) {
            // Avoid leaking subscription domain queries to raw ISP DNS from the TUN-excluded :vpn
            // process while routing through the local VPN HTTP proxy.
            return emptyList()
        }
        if (AiCompanionClient.looksLikeIpLiteral(clean)) {
            val ipBytes = AiCompanionClient.parseIpLiteralBytes(clean)
                ?: throw SecurityException("Blocked malformed IP literal for subscription URL: $host")
            val literalAddr = InetAddress.getByAddress(clean, ipBytes)
            if (AiCompanionClient.isBlockedResolvedAddress(literalAddr)) {
                throw SecurityException("Blocked SSRF address resolution for subscription host: $host")
            }
            return listOf(literalAddr)
        }
        val addresses = try {
            AiCompanionClient.dnsResolver(clean)
        } catch (t: Throwable) {
            throw IllegalStateException("Unable to resolve subscription host $host: ${t.message}")
        }
        if (addresses.isEmpty()) {
            throw IllegalStateException("Unable to resolve subscription host $host")
        }
        for (addr in addresses) {
            if (AiCompanionClient.isBlockedResolvedAddress(addr)) {
                throw SecurityException("Blocked SSRF address resolution for subscription host: $host")
            }
        }
        return addresses.toList()
    }

    fun getBypassPackages(): List<String> = synchronized(lock) {
        if (!bypassFile.isFile) return emptyList()
        try {
            val arr = JSONArray(bypassFile.readText(Charsets.UTF_8))
            val result = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                if (arr.isNull(i)) continue
                val pkg = arr.optString(i).trim()
                if (pkg.isNotEmpty() && pkg != selfPackageName) {
                    result.add(pkg)
                }
            }
            result.distinct().sorted()
        } catch (_: Throwable) {
            emptyList()
        }
    }

    fun setBypassPackages(packages: List<String>): List<String> = synchronized(lock) {
        val cleaned = packages
            .map { it.trim() }
            .filter { it.isNotEmpty() && it != selfPackageName }
            .distinct()
            .sorted()
        val arr = JSONArray(cleaned)
        writeBytesAtomicLocked(
            targetFile = bypassFile,
            labelPrefix = "bypass.json",
            bytes = arr.toString().toByteArray(Charsets.UTF_8),
        )
        cleaned
    }
}
