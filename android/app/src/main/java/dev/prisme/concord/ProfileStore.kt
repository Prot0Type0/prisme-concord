package dev.prisme.concord

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

data class ProfileMeta(
    val id: String,
    val name: String,
    val sourceType: String, // "url" | "file" | "yaml"
    val sourceUrl: String?,
    val updatedAt: Long,
    val sizeBytes: Long,
    val active: Boolean,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("sourceType", sourceType)
        .put("sourceUrl", sourceUrl ?: JSONObject.NULL)
        .put("updatedAt", updatedAt)
        .put("sizeBytes", sizeBytes)
        .put("active", active)
}

/**
 * App-private storage (`filesDir`) for YAML profiles and per-app VPN bypass packages.
 * Profiles are stored exclusively inside private app storage and never logged.
 */
class ProfileStore(context: Context) {
    private val appContext = context.applicationContext
    private val rootDir = File(appContext.filesDir, "profiles").apply { mkdirs() }
    private val indexFile = File(rootDir, "index.json")
    private val bypassFile = File(rootDir, "bypass.json")
    private val lock = Any()

    companion object {
        private const val MAX_PROFILE_BYTES = 16L * 1024L * 1024L // 16 MiB
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 25_000
        private val SAFE_ID_REGEX = Regex("^[a-zA-Z0-9_-]{1,64}$")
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

    private fun writeIndexLocked(index: JSONObject) {
        val tmp = File(rootDir, "index.json.tmp")
        tmp.writeText(index.toString(2), Charsets.UTF_8)
        if (!tmp.renameTo(indexFile)) {
            indexFile.writeText(index.toString(2), Charsets.UTF_8)
            tmp.delete()
        }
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
    ): ProfileMeta {
        if (yamlContent.isEmpty()) {
            throw IllegalArgumentException("Profile YAML is empty")
        }
        if (yamlContent.size.toLong() > MAX_PROFILE_BYTES) {
            throw IllegalArgumentException("Profile exceeds 16 MiB limit")
        }
        val cleanName = name.trim().ifEmpty { "Profile" }.take(80)

        return synchronized(lock) {
            val index = readIndexLocked()
            val arr = index.optJSONArray("profiles") ?: JSONArray()
            val id = if (existingId != null && SAFE_ID_REGEX.matches(existingId)) {
                existingId
            } else {
                "p_" + UUID.randomUUID().toString().replace("-", "").take(12)
            }
            val file = profileFileFor(id)
            val tmp = File(rootDir, "$id.yaml.tmp")
            tmp.writeBytes(yamlContent)
            if (!tmp.renameTo(file)) {
                file.writeBytes(yamlContent)
                tmp.delete()
            }

            val now = System.currentTimeMillis()
            var replaced = false
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                if (obj.optNullableString("id") == id) {
                    obj.put("name", cleanName)
                    obj.put("sourceType", sourceType)
                    obj.put("sourceUrl", sourceUrl ?: JSONObject.NULL)
                    obj.put("updatedAt", now)
                    replaced = true
                    break
                }
            }
            if (!replaced) {
                arr.put(
                    JSONObject()
                        .put("id", id)
                        .put("name", cleanName)
                        .put("sourceType", sourceType)
                        .put("sourceUrl", sourceUrl ?: JSONObject.NULL)
                        .put("updatedAt", now),
                )
            }
            index.put("profiles", arr)

            val currentActive = index.optNullableString("activeId")
            val activeId = currentActive ?: id
            index.put("activeId", activeId)
            writeIndexLocked(index)

            ProfileMeta(
                id = id,
                name = cleanName,
                sourceType = sourceType,
                sourceUrl = sourceUrl,
                updatedAt = now,
                sizeBytes = file.length(),
                active = id == activeId,
            )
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

    fun deleteProfile(id: String): Boolean {
        if (!SAFE_ID_REGEX.matches(id)) return false
        return synchronized(lock) {
            val index = readIndexLocked()
            val arr = index.optJSONArray("profiles") ?: JSONArray()
            val updated = JSONArray()
            var removed = false
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                if (obj.optNullableString("id") == id) {
                    removed = true
                } else {
                    updated.put(obj)
                }
            }
            profileFileFor(id).delete()
            index.put("profiles", updated)
            if (index.optNullableString("activeId") == id) {
                val nextId = if (updated.length() > 0) {
                    updated.optJSONObject(0)?.optNullableString("id")
                } else {
                    null
                }
                index.put("activeId", nextId ?: JSONObject.NULL)
            }
            writeIndexLocked(index)
            removed
        }
    }

    fun importFromUrl(name: String, rawUrl: String, existingId: String? = null): ProfileMeta {
        val parsed = URL(rawUrl.trim())
        if (parsed.protocol == "http") {
            throw IllegalArgumentException(
                "HTTPS is required for subscription URLs (cleartext HTTP is disabled for security)",
            )
        }
        if (parsed.protocol != "https") {
            throw IllegalArgumentException("Only HTTPS subscription URLs are supported")
        }
        val bytes = downloadProfileBytes(parsed)
        val derivedName = name.trim().ifEmpty {
            parsed.host?.ifEmpty { "Subscription" } ?: "Subscription"
        }
        return saveProfile(
            name = derivedName,
            yamlContent = bytes,
            sourceType = "url",
            sourceUrl = rawUrl.trim(),
            existingId = existingId,
        )
    }

    fun refreshProfile(id: String): ProfileMeta {
        val existing = listProfiles().firstOrNull { it.id == id }
            ?: throw IllegalArgumentException("Profile not found")
        val url = existing.sourceUrl
            ?: throw IllegalArgumentException("Profile has no remote source URL")
        return importFromUrl(existing.name, url, existingId = existing.id)
    }

    fun importFromContentUri(uri: Uri, displayName: String?): ProfileMeta {
        val input = appContext.contentResolver.openInputStream(uri)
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

    private fun downloadProfileBytes(url: URL): ByteArray {
        var current = url
        var redirects = 0
        while (redirects <= 5) {
            val conn = (current.openConnection() as HttpURLConnection).apply {
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "PrismeConcord/${BuildConfig.VERSION_NAME} clash-verge")
                setRequestProperty("Accept", "application/yaml, text/yaml, text/plain, */*")
            }
            try {
                val status = conn.responseCode
                if (status in 301..308) {
                    val loc = conn.getHeaderField("Location")
                        ?: throw IllegalStateException("Redirect without Location header")
                    val nextUrl = URL(current, loc)
                    if (nextUrl.protocol != "https") {
                        throw IllegalArgumentException(
                            "HTTPS is required for subscription redirects (rejected ${nextUrl.protocol}://)",
                        )
                    }
                    current = nextUrl
                    redirects++
                    continue
                }
                if (status !in 200..299) {
                    throw IllegalStateException("HTTP $status while downloading profile")
                }
                return conn.inputStream.use { stream ->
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
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException("Too many redirects while downloading profile")
    }

    fun getBypassPackages(): List<String> = synchronized(lock) {
        if (!bypassFile.isFile) return emptyList()
        try {
            val arr = JSONArray(bypassFile.readText(Charsets.UTF_8))
            val result = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                if (arr.isNull(i)) continue
                val pkg = arr.optString(i).trim()
                if (pkg.isNotEmpty() && pkg != appContext.packageName) {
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
            .filter { it.isNotEmpty() && it != appContext.packageName }
            .distinct()
            .sorted()
        val arr = JSONArray(cleaned)
        val tmp = File(rootDir, "bypass.json.tmp")
        tmp.writeText(arr.toString(), Charsets.UTF_8)
        if (!tmp.renameTo(bypassFile)) {
            bypassFile.writeText(arr.toString(), Charsets.UTF_8)
            tmp.delete()
        }
        cleaned
    }
}
