package dev.prisme.concord

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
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
) {
    constructor(context: Context) : this(
        rootDir = File(context.applicationContext.filesDir, "profiles"),
        selfPackageName = context.applicationContext.packageName,
        openContentInput = { uri -> context.applicationContext.contentResolver.openInputStream(uri) },
    )

    init {
        rootDir.mkdirs()
    }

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

    private fun writeBytesAtomicLocked(targetFile: File, labelPrefix: String, bytes: ByteArray) {
        rootDir.mkdirs()
        val tmp = File(rootDir, ".$labelPrefix.${UUID.randomUUID()}.tmp")
        try {
            tmp.writeBytes(bytes)
            if (!tmp.renameTo(targetFile)) {
                tmp.copyTo(targetFile, overwrite = true)
                tmp.delete()
            }
        } catch (t: Throwable) {
            runCatching { tmp.delete() }
            throw t
        }
    }

    private fun writeIndexLocked(index: JSONObject) {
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
            writeBytesAtomicLocked(
                targetFile = file,
                labelPrefix = "$id.yaml",
                bytes = yamlContent,
            )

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

            val currentActive = index.optNullableString("activeId")?.takeIf {
                SAFE_ID_REGEX.matches(it) && profileFileFor(it).isFile
            }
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
        val bytes = downloadProfileBytes(
            url = parsed,
            localHttpProxyPort = localHttpProxyPort,
            failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            localProxyBasicAuth = localProxyBasicAuth,
        )
        val derivedName = name.trim().ifEmpty {
            parsed.host?.ifEmpty { "Subscription" } ?: "Subscription"
        }
        return saveProfile(
            name = derivedName,
            yamlContent = bytes,
            sourceType = "url",
            sourceUrl = rawUrl.trim(),
            existingId = existingId,
            requireExisting = requireExisting,
        )
    }

    fun refreshProfile(
        id: String,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ): ProfileMeta {
        val existing = listProfiles().firstOrNull { it.id == id }
            ?: throw IllegalArgumentException("Profile not found")
        val url = existing.sourceUrl
            ?: throw IllegalArgumentException("Profile has no remote source URL")
        return importFromUrl(
            name = existing.name,
            rawUrl = url,
            existingId = existing.id,
            requireExisting = true,
            localHttpProxyPort = localHttpProxyPort,
            failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            localProxyBasicAuth = localProxyBasicAuth,
        )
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
    ): ByteArray {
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
                return resp.openInputStream().use { stream ->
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
                    location = directConn.getHeaderField("Location"),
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
                location = firstConn.getHeaderField("Location"),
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
