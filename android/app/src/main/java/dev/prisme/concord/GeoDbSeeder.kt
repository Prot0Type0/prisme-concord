package dev.prisme.concord

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import org.json.JSONObject
import java.io.Closeable
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

/**
 * Seeds MetaCubeX GeoIP (`geoip.metadb`), GeoSite (`GeoSite.dat`), and ASN (`ASN.mmdb`)
 * databases into Concord's home directory (`filesDir/concord/`).
 *
 * Strategy:
 * 1. **Instant offline APK asset extraction** (primary path): copies compressed assets from
 *    `assets/geodb/` via streaming `assets.open()` (keeping `zipalign -P 16` untouched and
 *    eliminating first-boot network stalls completely). Uses `.bundled_geo_state.json` and
 *    format/timestamp checks to self-heal corrupt files and refresh outdated copies on APK
 *    upgrades without clobbering fresher `geo.update` files.
 * 2. **Fast parallel on-demand mirror fallback**: only runs if an APK was built without bundled
 *    assets AND the active profile YAML actually references that GeoDB type.
 */
internal object GeoDbSeeder {
    private const val TAG = "GeoDbSeeder"
    private const val ASSET_DIR = "geodb"
    private const val MANIFEST_ASSET = "$ASSET_DIR/manifest.json"
    private const val STATE_FILE_NAME = ".bundled_geo_state.json"
    internal const val TEMP_FILE_PREFIX = ".prisme_geoseed_"
    internal const val STALE_TMP_MAX_AGE_MS = 5L * 60L * 1000L // 5 minutes
    private const val MIN_GEO_DB_BYTES = 1024L
    private const val MAX_GEO_DB_BYTES = 32L * 1024L * 1024L
    private const val FALLBACK_CONNECT_TIMEOUT_MS = 4_000
    private const val FALLBACK_READ_TIMEOUT_MS = 10_000

    enum class GeoKind(
        val canonicalFileName: String,
        val candidateNames: List<String>,
        val mirrors: List<String>,
    ) {
        MMDB(
            canonicalFileName = "geoip.metadb",
            candidateNames = listOf("Country.mmdb", "geoip.db", "geoip.metadb", "GEOIP.metadb"),
            mirrors = listOf(
                "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
                "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
                "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
            ),
        ),
        GEOSITE(
            canonicalFileName = "GeoSite.dat",
            candidateNames = listOf("GeoSite.dat", "GEOSITE.dat"),
            mirrors = listOf(
                "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
                "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
                "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
            ),
        ),
        ASN(
            canonicalFileName = "ASN.mmdb",
            candidateNames = listOf("ASN.mmdb"),
            mirrors = listOf(
                "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb",
                "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb",
                "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb",
            ),
        ),
    }

    private data class ManifestMeta(
        val digests: Map<String, String>,
        val generatedAtMs: Long,
    )

    private val seedLock = Any()

    private val REGEX_NEEDS_MMDB = Regex(
        pattern = """(?i)(?:^|[\s,'"\-\(\[])(GEOIP\s*,|geoip\s*:|geoip-code\s*:)""",
        option = RegexOption.MULTILINE,
    )
    private val REGEX_NEEDS_GEOSITE = Regex(
        pattern = """(?i)(?:^|[\s,'"\-\(\[])(GEOSITE\s*,|geosite\s*:)""",
        option = RegexOption.MULTILINE,
    )
    private val REGEX_NEEDS_ASN = Regex(
        pattern = """(?i)(?:^|[\s,'"\-\(\[])IP-ASN\s*,""",
        option = RegexOption.MULTILINE,
    )
    private val REGEX_HAS_RULE_PROVIDERS = Regex(
        pattern = """(?im)^[ \t]*rule-providers\s*:""",
    )
    private val MAXMIND_METADATA_MARKER = byteArrayOf(
        0xAB.toByte(),
        0xCD.toByte(),
        0xEF.toByte(),
        'M'.code.toByte(),
        'a'.code.toByte(),
        'x'.code.toByte(),
        'M'.code.toByte(),
        'i'.code.toByte(),
        'n'.code.toByte(),
        'd'.code.toByte(),
        '.'.code.toByte(),
        'c'.code.toByte(),
        'o'.code.toByte(),
        'm'.code.toByte(),
    )

    /**
     * Detects which GeoDB files are referenced by [profileYaml].
     * Profiles declaring `rule-providers:` also include [GeoKind.MMDB] and [GeoKind.GEOSITE] so
     * external RULE-SET payloads using GEOIP/GEOSITE rules are pre-seeded in unbundled dev builds.
     */
    fun detectRequiredKinds(profileYaml: String): Set<GeoKind> {
        val needed = LinkedHashSet<GeoKind>()
        if (REGEX_HAS_RULE_PROVIDERS.containsMatchIn(profileYaml)) {
            needed.add(GeoKind.MMDB)
            needed.add(GeoKind.GEOSITE)
        }
        if (GeoKind.MMDB !in needed && REGEX_NEEDS_MMDB.containsMatchIn(profileYaml)) {
            needed.add(GeoKind.MMDB)
        }
        if (GeoKind.GEOSITE !in needed && REGEX_NEEDS_GEOSITE.containsMatchIn(profileYaml)) {
            needed.add(GeoKind.GEOSITE)
        }
        if (REGEX_NEEDS_ASN.containsMatchIn(profileYaml)) {
            needed.add(GeoKind.ASN)
        }
        return needed
    }

    /**
     * Streams [profileFile] line-by-line across its full length (up to 16 MiB) so large profiles
     * whose `rules:` section lives past 4 MiB never miss GeoDB requirements or allocate a huge buffer.
     */
    internal fun detectRequiredKinds(profileFile: File): Set<GeoKind> {
        val needed = LinkedHashSet<GeoKind>()
        profileFile.bufferedReader(Charsets.UTF_8).use { reader ->
            while (needed.size < GeoKind.values().size) {
                val line = reader.readLine() ?: break
                if ((GeoKind.MMDB !in needed || GeoKind.GEOSITE !in needed) &&
                    REGEX_HAS_RULE_PROVIDERS.containsMatchIn(line)
                ) {
                    needed.add(GeoKind.MMDB)
                    needed.add(GeoKind.GEOSITE)
                }
                if (GeoKind.MMDB !in needed && REGEX_NEEDS_MMDB.containsMatchIn(line)) {
                    needed.add(GeoKind.MMDB)
                }
                if (GeoKind.GEOSITE !in needed && REGEX_NEEDS_GEOSITE.containsMatchIn(line)) {
                    needed.add(GeoKind.GEOSITE)
                }
                if (GeoKind.ASN !in needed && REGEX_NEEDS_ASN.containsMatchIn(line)) {
                    needed.add(GeoKind.ASN)
                }
            }
        }
        return needed
    }

    /**
     * Synchronously extracts any missing, corrupt, or outdated bundled GeoDB assets from APK
     * `assets/geodb/` into `filesDir/concord/`. Safe to invoke repeatedly; takes < 2 ms when
     * already seeded and valid.
     */
    fun seedFromBundledAssets(context: Context): Int {
        val appCtx = context.applicationContext
        val homeDir = File(appCtx.filesDir, "concord").apply { mkdirs() }
        val assets = appCtx.assets
        val apkUpdateTimeMs = runCatching {
            @Suppress("DEPRECATION")
            appCtx.packageManager.getPackageInfo(appCtx.packageName, 0).lastUpdateTime
        }.getOrDefault(0L)
        return seedFromAssetOpener(homeDir, apkUpdateTimeMs = apkUpdateTimeMs) { path ->
            runCatching { assets.open(path) }.getOrNull()
        }
    }

    /**
     * Testable core extraction routine decoupled from Android `AssetManager`.
     * Returns the number of GeoDB files written to [homeDir].
     */
    internal fun seedFromAssetOpener(
        homeDir: File,
        apkUpdateTimeMs: Long = 0L,
        openAsset: (assetPath: String) -> InputStream?,
    ): Int = synchronized(seedLock) {
        homeDir.mkdirs()
        cleanupStaleTmpFiles(homeDir)
        val manifestMeta = readManifestMeta(openAsset)
        val manifestDigests = manifestMeta.digests
        val effectiveApkTimestampMs = maxOf(apkUpdateTimeMs, manifestMeta.generatedAtMs)
        val stateFile = File(homeDir, STATE_FILE_NAME)
        val prevState = readStateFile(stateFile)
        val nextState = JSONObject(prevState.toString())
        var extracted = 0

        for (kind in GeoKind.values()) {
            val fileName = kind.canonicalFileName
            val assetPath = "$ASSET_DIR/$fileName"
            val existing = findAnyCandidateFile(homeDir, kind)
            val existingIsValid = existing != null && isValidGeoDbFile(existing, kind)
            val bundledSha = manifestDigests[fileName]
            val prevBundledSha = prevState.optNullableString(fileName)

            val shouldExtract: Boolean = when {
                // Missing or structurally corrupt file -> unconditionally re-extract from bundled asset.
                existing == null || !existingIsValid -> true

                // Fast warm-boot path: valid canonical file, unchanged APK bundle digest, and not older than APK update.
                !bundledSha.isNullOrEmpty() &&
                    bundledSha == prevBundledSha &&
                    existing.name == fileName &&
                    (effectiveApkTimestampMs <= 0L || existing.lastModified() >= effectiveApkTimestampMs) -> false

                // Pre-state / wiped-state path: backfill if matching current bundle, otherwise refresh to current bundle.
                prevBundledSha.isNullOrEmpty() && !bundledSha.isNullOrEmpty() && existing.name == fileName -> {
                    val existingSha = sha256File(existing)
                    if (existingSha == bundledSha) {
                        if (effectiveApkTimestampMs > 0L && existing.lastModified() < effectiveApkTimestampMs) {
                            runCatching { existing.setLastModified(effectiveApkTimestampMs) }
                        }
                        nextState.put(fileName, existingSha)
                        writeStateFileAtomic(homeDir, stateFile, nextState)
                        false
                    } else {
                        true
                    }
                }

                // Tracked state path: refresh untouched previous bundle OR stale geo.update older than APK upgrade.
                !bundledSha.isNullOrEmpty() && !prevBundledSha.isNullOrEmpty() && existing.name == fileName -> {
                    val existingSha = sha256File(existing)
                    when {
                        existingSha == bundledSha -> {
                            if (prevBundledSha != bundledSha) {
                                nextState.put(fileName, bundledSha)
                                writeStateFileAtomic(homeDir, stateFile, nextState)
                            }
                            if (effectiveApkTimestampMs > 0L && existing.lastModified() < effectiveApkTimestampMs) {
                                runCatching { existing.setLastModified(effectiveApkTimestampMs) }
                            }
                            false
                        }
                        bundledSha != prevBundledSha && existingSha == prevBundledSha -> true
                        effectiveApkTimestampMs > 0L && existing.lastModified() < effectiveApkTimestampMs -> true
                        else -> false
                    }
                }

                else -> false
            }

            if (!shouldExtract) {
                if (existing != null && existingIsValid) {
                    purgeCorruptAliasesLocked(homeDir, kind)
                }
                continue
            }

            val stream = openAsset(assetPath) ?: continue
            val target = File(homeDir, fileName)
            val tmp = File(homeDir, "${TEMP_FILE_PREFIX}${fileName}_${UUID.randomUUID()}.tmp")
            try {
                val (writtenBytes, actualSha) = copyStreamToFileWithSha256(stream, tmp)
                val digestMatches = bundledSha.isNullOrEmpty() || actualSha == bundledSha
                val formatValid = isValidGeoDbFile(tmp, kind)
                if (writtenBytes > MIN_GEO_DB_BYTES && digestMatches && formatValid) {
                    if (!installTempFileAtomicallyLocked(tmp, target) || !isValidGeoDbFile(target, kind)) {
                        throw IllegalStateException("Atomic GeoDB installation verification failed for $fileName")
                    }
                    if (effectiveApkTimestampMs > 0L && target.lastModified() < effectiveApkTimestampMs) {
                        runCatching { target.setLastModified(effectiveApkTimestampMs) }
                    }
                    purgeCorruptAliasesLocked(homeDir, kind)
                    nextState.put(fileName, actualSha)
                    writeStateFileAtomic(homeDir, stateFile, nextState)
                    extracted++
                    logInfo("Extracted bundled $fileName ($writtenBytes bytes)")
                } else {
                    if (!digestMatches) {
                        logWarn("Rejected bundled $fileName due to SHA-256 mismatch (expected=$bundledSha, actual=$actualSha)")
                    } else if (!formatValid) {
                        logWarn("Rejected bundled $fileName due to invalid binary format")
                    }
                    tmp.delete()
                }
            } catch (t: Throwable) {
                tmp.delete()
                logWarn("Failed extracting bundled $fileName: ${t.message}")
            }
        }

        extracted
    }

    /**
     * Removes corrupt non-canonical alias files (such as a truncated `Country.mmdb` sorting ahead
     * of a valid `geoip.metadb`) so Concord's `GeoStore` candidate scan always resolves cleanly.
     */
    private fun purgeCorruptAliasesLocked(homeDir: File, kind: GeoKind) {
        val canonicalFile = File(homeDir, kind.canonicalFileName)
        val canonicalPath = runCatching { canonicalFile.canonicalPath }.getOrNull()
        for (aliasName in kind.candidateNames) {
            if (aliasName == kind.canonicalFileName) continue
            val aliasFile = File(homeDir, aliasName)
            if (!aliasFile.isFile) continue
            if (canonicalPath != null && runCatching { aliasFile.canonicalPath }.getOrNull() == canonicalPath) {
                continue
            }
            if (!isValidGeoDbFile(aliasFile, kind)) {
                runCatching { aliasFile.delete() }
            }
        }
    }

    /**
     * Removes ONLY `GeoDbSeeder`-owned `.prisme_geoseed_*` temporary files that are at least
     * [STALE_TMP_MAX_AGE_MS] (5 minutes) old. Never touches Rust `HomeDir` atomic `.tmp` files
     * or active in-flight mirror downloads.
     */
    internal fun cleanupStaleTmpFiles(homeDir: File, nowMs: Long = System.currentTimeMillis()) {
        runCatching {
            homeDir.listFiles { f ->
                f.isFile && f.name.startsWith(TEMP_FILE_PREFIX)
            }?.forEach { candidate ->
                val lastMod = candidate.lastModified()
                if (lastMod <= 0L || (nowMs - lastMod) >= STALE_TMP_MAX_AGE_MS) {
                    runCatching { candidate.delete() }
                }
            }
        }
    }

    /**
     * Ensures GeoDBs needed by [profileFile] exist in `filesDir/concord/`:
     * 1. First attempts instant offline extraction from APK `assets/geodb/`.
     * 2. Only if any profile-required GeoDB is still missing or invalid (e.g., dev build without
     *    bundled assets), resolves the local proxy lazily via [proxyResolver] (when supplied) and
     *    fetches those missing databases in parallel with fail-fast timeouts.
     *    When [failClosedWhenProxyUnavailable] is true, strictly routes via the local proxy
     *    and refuses to fall back to `Proxy.NO_PROXY`.
     */
    suspend fun ensureGeoDatabasesForProfile(
        context: Context,
        profileFile: File,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
        proxyResolver: (suspend () -> LocalProxyEndpoint)? = null,
    ) {
        val homeDir = File(context.applicationContext.filesDir, "concord").apply { mkdirs() }
        seedFromBundledAssets(context)
        ensureMissingGeoDatabasesInDir(
            homeDir = homeDir,
            profileFile = profileFile,
            localHttpProxyPort = localHttpProxyPort,
            failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
            localProxyBasicAuth = localProxyBasicAuth,
            proxyResolver = proxyResolver,
        )
    }

    internal suspend fun ensureMissingGeoDatabasesInDir(
        homeDir: File,
        profileFile: File,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
        proxyResolver: (suspend () -> LocalProxyEndpoint)? = null,
    ) {
        val requiredKinds = runCatching {
            detectRequiredKinds(profileFile)
        }.getOrElse {
            setOf(GeoKind.MMDB, GeoKind.GEOSITE)
        }

        val missing = requiredKinds.filter { findExistingFile(homeDir, it) == null }
        if (missing.isEmpty()) return

        val endpoint = if (proxyResolver != null) {
            proxyResolver()
        } else {
            LocalProxyEndpoint(port = localHttpProxyPort, basicAuthHeader = localProxyBasicAuth)
        }

        if (failClosedWhenProxyUnavailable && endpoint.port !in 1..65535) {
            throw IOException(
                "Local VPN proxy is unavailable while tunnel is active (refusing direct GeoDB mirror download to prevent IP leak)",
            )
        }

        coroutineScope {
            missing.map { kind ->
                async(Dispatchers.IO) {
                    downloadFromMirrors(
                        kind = kind,
                        target = File(homeDir, kind.canonicalFileName),
                        mirrors = kind.mirrors,
                        localHttpProxyPort = endpoint.port,
                        failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
                        localProxyBasicAuth = endpoint.basicAuthHeader,
                    )
                }
            }.awaitAll()
        }
    }

    /**
     * Returns the first existing, structurally valid GeoDB file for [kind] in [homeDir], or null.
     */
    internal fun findExistingFile(homeDir: File, kind: GeoKind): File? {
        for (name in kind.candidateNames) {
            val f = File(homeDir, name)
            if (f.isFile && isValidGeoDbFile(f, kind)) {
                return f
            }
        }
        return null
    }

    private fun findAnyCandidateFile(homeDir: File, kind: GeoKind): File? {
        // Prefer canonical file if present, otherwise inspect other candidate aliases.
        val canonical = File(homeDir, kind.canonicalFileName)
        if (canonical.isFile) return canonical
        for (name in kind.candidateNames) {
            val f = File(homeDir, name)
            if (f.isFile) return f
        }
        return null
    }

    private fun installTempFileAtomicallyLocked(tmp: File, target: File): Boolean {
        if (!tmp.isFile) return false
        if (tmp.renameTo(target)) {
            return target.isFile
        }
        return try {
            tmp.copyTo(target, overwrite = true)
            tmp.delete()
            target.isFile
        } catch (_: Throwable) {
            false
        }
    }

    private fun readManifestMeta(openAsset: (String) -> InputStream?): ManifestMeta {
        val stream = openAsset(MANIFEST_ASSET) ?: return ManifestMeta(emptyMap(), 0L)
        return runCatching {
            val text = stream.use { it.readBytes().toString(Charsets.UTF_8) }
            val root = JSONObject(text)
            val generatedAtMs = root.optLong("generatedAtMs", 0L).takeIf { it > 0L }
                ?: root.optLong("updatedAtMs", 0L).takeIf { it > 0L }
                ?: 0L
            val filesObj = root.optJSONObject("files")
                ?: return@runCatching ManifestMeta(emptyMap(), generatedAtMs)
            val out = LinkedHashMap<String, String>()
            val keys = filesObj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val sha = filesObj.optJSONObject(key)?.optNullableString("sha256")
                if (!sha.isNullOrEmpty()) {
                    out[key] = sha.lowercase(Locale.US)
                }
            }
            ManifestMeta(out, generatedAtMs)
        }.getOrDefault(ManifestMeta(emptyMap(), 0L))
    }

    private fun readStateFile(stateFile: File): JSONObject {
        if (!stateFile.isFile) return JSONObject()
        return runCatching { JSONObject(stateFile.readText(Charsets.UTF_8)) }
            .getOrDefault(JSONObject())
    }

    private fun writeStateFileAtomic(homeDir: File, stateFile: File, state: JSONObject) {
        val tmp = File(homeDir, "${TEMP_FILE_PREFIX}state_${UUID.randomUUID()}.tmp")
        runCatching {
            val encoded = state.toString(2)
            tmp.writeText(encoded, Charsets.UTF_8)
            if (!tmp.renameTo(stateFile)) {
                tmp.copyTo(stateFile, overwrite = true)
                tmp.delete()
            }
        }.onFailure {
            tmp.delete()
        }
    }

    private fun copyStreamToFileWithSha256(input: InputStream, dest: File): Pair<Long, String> {
        val md = MessageDigest.getInstance("SHA-256")
        var total = 0L
        val buf = ByteArray(32 * 1024)
        input.use { src ->
            FileOutputStream(dest).use { out ->
                while (true) {
                    val n = src.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > MAX_GEO_DB_BYTES) {
                        throw IllegalStateException("Bundled GeoDB asset exceeds size limit")
                    }
                    md.update(buf, 0, n)
                    out.write(buf, 0, n)
                }
            }
        }
        return total to md.digest().toHexLower()
    }

    private fun sha256File(file: File): String? {
        return runCatching {
            val md = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(32 * 1024)
            FileInputStream(file).use { input ->
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            md.digest().toHexLower()
        }.getOrNull()
    }

    private fun ByteArray.toHexLower(): String {
        val sb = StringBuilder(size * 2)
        for (b in this) {
            sb.append(String.format(Locale.US, "%02x", b.toInt() and 0xFF))
        }
        return sb.toString()
    }

    private class FailClosedGeoProxyException(message: String, cause: Throwable? = null) : IOException(message, cause)

    private class GeoMirrorHttpResponse(
        val statusCode: Int,
        val location: String?,
        val contentType: String?,
        val contentLengthLong: Long,
        private val streamProvider: () -> InputStream,
        private val closeAction: () -> Unit,
    ) : Closeable {
        fun openInputStream(): InputStream = streamProvider()
        override fun close() = closeAction()
    }

    internal suspend fun downloadFromMirrors(
        kind: GeoKind,
        target: File,
        mirrors: List<String>,
        localHttpProxyPort: Int = 0,
        failClosedWhenProxyUnavailable: Boolean = false,
        localProxyBasicAuth: String? = null,
    ) {
        if (failClosedWhenProxyUnavailable && localHttpProxyPort !in 1..65535) {
            throw IOException(
                "Local VPN proxy is unavailable while tunnel is active (refusing direct GeoDB mirror download to prevent IP leak)",
            )
        }
        val parentDir = target.parentFile ?: return
        parentDir.mkdirs()
        val preferredProxy = if (localHttpProxyPort in 1..65535) {
            Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", localHttpProxyPort))
        } else {
            Proxy.NO_PROXY
        }
        val usingProxy = preferredProxy !== Proxy.NO_PROXY
        val tmp = File(parentDir, "${TEMP_FILE_PREFIX}${target.name}_${UUID.randomUUID()}.tmp")
        for (mirrorUrl in mirrors) {
            currentCoroutineContext().ensureActive()
            try {
                var currentUrl = URL(mirrorUrl)
                var redirects = 0
                while (redirects <= 5) {
                    val coroutineCtx = currentCoroutineContext()
                    coroutineCtx.ensureActive()
                    val verifiedAddresses = validateAndResolveGeoMirrorUrl(currentUrl, usingProxy = usingProxy)
                    val host = currentUrl.host.trim().lowercase(Locale.US)
                        .removeSurrounding("[", "]").trimEnd('.')
                    val activeSocket = AtomicReference<Socket?>(null)
                    val activeConn = AtomicReference<HttpURLConnection?>(null)
                    val cancelHandle = coroutineCtx[Job]?.invokeOnCompletion { cause ->
                        if (cause != null) {
                            runCatching { activeSocket.get()?.close() }
                            runCatching { activeConn.get()?.disconnect() }
                        }
                    }
                    var resp: GeoMirrorHttpResponse? = null
                    try {
                        resp = openGeoMirrorResponse(
                            targetUrl = currentUrl,
                            host = host,
                            preferredProxy = preferredProxy,
                            localHttpProxyPort = localHttpProxyPort,
                            localProxyBasicAuth = localProxyBasicAuth,
                            initialVerifiedAddresses = verifiedAddresses,
                            failClosedWhenProxyUnavailable = failClosedWhenProxyUnavailable,
                            onSocketOpened = { sock ->
                                activeSocket.set(sock)
                                if (!coroutineCtx.isActive) {
                                    runCatching { sock.close() }
                                }
                            },
                            onConnectionOpened = { conn ->
                                activeConn.set(conn)
                                if (!coroutineCtx.isActive) {
                                    runCatching { conn.disconnect() }
                                }
                            },
                        )
                        val code = resp.statusCode
                        if (code in 301..308) {
                            val loc = resp.location ?: break
                            currentUrl = URL(currentUrl, loc)
                            redirects++
                            continue
                        }
                        if (code !in 200..299) break
                        val contentType = resp.contentType?.lowercase(Locale.US).orEmpty()
                        if (contentType.contains("text/html") ||
                            contentType.contains("text/plain") ||
                            contentType.contains("application/json") ||
                            contentType.contains("application/xml")
                        ) {
                            throw IllegalStateException("Unexpected GeoDB Content-Type: $contentType")
                        }
                        val expectedLength = resp.contentLengthLong
                        if (expectedLength > MAX_GEO_DB_BYTES) {
                            throw IllegalStateException("Geo database Content-Length exceeds size limit")
                        }
                        var total = 0L
                        val buf = ByteArray(16 * 1024)
                        resp.openInputStream().use { input ->
                            FileOutputStream(tmp).use { out ->
                                while (true) {
                                    if (!coroutineCtx.isActive) {
                                        throw CancellationException("GeoDB download cancelled")
                                    }
                                    val n = input.read(buf)
                                    if (n < 0) break
                                    total += n
                                    if (total > MAX_GEO_DB_BYTES) {
                                        throw IllegalStateException("Geo database exceeds size limit")
                                    }
                                    out.write(buf, 0, n)
                                }
                            }
                        }
                        if (expectedLength > 0L && total != expectedLength) {
                            throw IllegalStateException("Truncated GeoDB download ($total != $expectedLength bytes)")
                        }
                        if (total > MIN_GEO_DB_BYTES && isValidGeoDbFile(tmp, kind)) {
                            val installed = synchronized(seedLock) {
                                if (!tmp.isFile || !isValidGeoDbFile(tmp, kind)) {
                                    false
                                } else {
                                    val ok = installTempFileAtomicallyLocked(tmp, target) &&
                                        target.isFile &&
                                        isValidGeoDbFile(target, kind)
                                    if (ok) {
                                        purgeCorruptAliasesLocked(parentDir, kind)
                                    }
                                    ok
                                }
                            }
                            if (installed) {
                                logInfo("Downloaded fallback ${target.name} ($total bytes)")
                                return
                            }
                        }
                        break
                    } finally {
                        cancelHandle?.dispose()
                        resp?.close()
                    }
                }
            } catch (e: CancellationException) {
                tmp.delete()
                throw e
            } catch (e: FailClosedGeoProxyException) {
                tmp.delete()
                throw IOException(e.message, e.cause)
            } catch (t: Throwable) {
                logWarn("Geo mirror skipped for ${target.name}: ${t.message}")
                tmp.delete()
            }
        }
        tmp.delete()
    }

    private fun openGeoMirrorResponse(
        targetUrl: URL,
        host: String,
        preferredProxy: Proxy,
        localHttpProxyPort: Int,
        localProxyBasicAuth: String?,
        initialVerifiedAddresses: List<InetAddress>,
        failClosedWhenProxyUnavailable: Boolean,
        onSocketOpened: (Socket) -> Unit,
        onConnectionOpened: (HttpURLConnection) -> Unit,
    ): GeoMirrorHttpResponse {
        fun configure(proxy: Proxy, pinnedAddresses: List<InetAddress>): HttpURLConnection {
            val conn = (targetUrl.openConnection(proxy) as HttpURLConnection).apply {
                connectTimeout = FALLBACK_CONNECT_TIMEOUT_MS
                readTimeout = FALLBACK_READ_TIMEOUT_MS
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "PrismeConcord/${BuildConfig.VERSION_NAME}")
            }
            if (proxy === Proxy.NO_PROXY) {
                AiCompanionClient.pinDirectHttpsConnection(
                    conn = conn,
                    expectedHost = host,
                    verifiedAddresses = pinnedAddresses,
                    connectTimeoutMs = FALLBACK_CONNECT_TIMEOUT_MS,
                )
            }
            onConnectionOpened(conn)
            return conn
        }

        fun openDirectFallback(ce: ConnectException): GeoMirrorHttpResponse {
            if (failClosedWhenProxyUnavailable) {
                throw FailClosedGeoProxyException(
                    "Local VPN proxy refused connection while tunnel is active (refusing direct GeoDB mirror fallback)",
                    ce,
                )
            }
            // VPN is inactive: strictly re-verify DNS with usingProxy = false before direct fallback.
            val directVerified = validateAndResolveGeoMirrorUrl(targetUrl, usingProxy = false)
            val directConn = configure(Proxy.NO_PROXY, directVerified)
            try {
                val code = directConn.responseCode
                return GeoMirrorHttpResponse(
                    statusCode = code,
                    location = directConn.getHeaderField("Location"),
                    contentType = directConn.contentType,
                    contentLengthLong = directConn.contentLengthLong,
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
            targetUrl.protocol.equals("https", ignoreCase = true)

        if (useAuthenticatedTunnel) {
            val headers = linkedMapOf("User-Agent" to "PrismeConcord/${BuildConfig.VERSION_NAME}")
            return try {
                val resp = AiCompanionClient.openTunneledHttpsResponse(
                    url = targetUrl,
                    method = "GET",
                    headers = headers,
                    bodyBytes = null,
                    localHttpProxyPort = localHttpProxyPort,
                    localProxyBasicAuth = localProxyBasicAuth,
                    connectTimeoutMs = FALLBACK_CONNECT_TIMEOUT_MS,
                    readTimeoutMs = FALLBACK_READ_TIMEOUT_MS,
                    allowGzip = false,
                    onSocketOpened = onSocketOpened,
                )
                GeoMirrorHttpResponse(
                    statusCode = resp.statusCode,
                    location = resp.header("Location"),
                    contentType = resp.contentType,
                    contentLengthLong = resp.contentLengthLong,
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
            return GeoMirrorHttpResponse(
                statusCode = code,
                location = firstConn.getHeaderField("Location"),
                contentType = firstConn.contentType,
                contentLengthLong = firstConn.contentLengthLong,
                streamProvider = { firstConn.inputStream },
                closeAction = { firstConn.disconnect() },
            )
        } catch (ce: ConnectException) {
            firstConn.disconnect()
            if (preferredProxy === Proxy.NO_PROXY) {
                throw ce
            }
            return openDirectFallback(ce)
        } catch (t: Throwable) {
            firstConn.disconnect()
            throw t
        }
    }

    internal fun validateAndResolveGeoMirrorUrl(
        url: URL,
        usingProxy: Boolean = false,
    ): List<InetAddress> {
        if (!url.protocol.equals("https", ignoreCase = true)) {
            throw SecurityException("Refusing non-HTTPS GeoDB mirror URL")
        }
        if (!url.userInfo.isNullOrEmpty() || url.authority?.contains('@') == true) {
            throw SecurityException("Refusing GeoDB mirror URL with embedded credentials")
        }
        val rawHost = url.host?.trim().orEmpty()
        if (rawHost.isEmpty() || rawHost.contains('%') || (rawHost.startsWith("[") != rawHost.endsWith("]"))) {
            throw SecurityException("Invalid or scoped host in GeoDB mirror URL")
        }
        val host = rawHost.lowercase(Locale.US).removeSurrounding("[", "]").trimEnd('.')
        return AiCompanionClient.resolveAndVerifySafeAddresses(host, usingProxy = usingProxy)
    }

    internal fun isValidGeoDbFile(file: File, kind: GeoKind): Boolean {
        val len = file.length()
        if (!file.isFile || len <= MIN_GEO_DB_BYTES || len > MAX_GEO_DB_BYTES) return false
        return runCatching {
            val headLen = len.coerceAtMost(256L).toInt()
            val head = ByteArray(headLen)
            FileInputStream(file).use { stream ->
                var off = 0
                while (off < headLen) {
                    val r = stream.read(head, off, headLen - off)
                    if (r < 0) break
                    off += r
                }
                if (off < headLen) return@runCatching false
            }
            when (kind) {
                GeoKind.MMDB, GeoKind.ASN -> {
                    val headText = String(head, Charsets.ISO_8859_1).trimStart().lowercase(Locale.US)
                    if (headText.startsWith("<html") ||
                        headText.startsWith("<!doctype") ||
                        headText.startsWith("<?xml") ||
                        headText.startsWith("{")
                    ) {
                        return@runCatching false
                    }
                    val tailWindow = len.coerceAtMost(131_072L).toInt()
                    val tail = ByteArray(tailWindow)
                    RandomAccessFile(file, "r").use { raf ->
                        raf.seek(len - tailWindow)
                        raf.readFully(tail)
                    }
                    containsMarker(tail, MAXMIND_METADATA_MARKER)
                }
                // Do NOT run trimStart().startsWith("{") on GEOSITE: a valid GeoSite.dat begins
                // with 0x0A ('\n') followed by varint entryLen, which equals 0x7B ('{') whenever
                // the first category entry is 123 bytes long!
                GeoKind.GEOSITE -> isValidGeoSiteProtobufHeader(head, len)
            }
        }.getOrDefault(false)
    }

    /**
     * Verifies `GeoSite.dat` begins with a valid v2ray/MetaCubeX `GeoSiteList` Protobuf record:
     * - Outer wire tag `0x0A` (field 1 `repeated GeoSite entry`, wire type 2 length-delimited)
     * - Unsigned varint `entryLen` (`1..=(fileLen - 1 - varintBytes)`)
     * - Inner `GeoSite` field tag `0x0A` (`country_code` string, field 1) with bounded printable
     *   identifier bytes (no control characters, whitespace, `{`, `}`, `"`, `<`, `>`), or `0x12`
     *   (`domain` message, field 2).
     */
    internal fun isValidGeoSiteProtobufHeader(head: ByteArray, totalFileLength: Long): Boolean {
        if (head.size < 4 || head[0] != 0x0A.toByte()) return false
        val (entryLen, entryVarintBytes) = decodeProtobufVarint(head, startOffset = 1, maxBytes = 5)
            ?: return false
        val entryStart = 1 + entryVarintBytes
        if (entryLen <= 0L || entryStart.toLong() + entryLen > totalFileLength) {
            return false
        }
        if (entryStart >= head.size) return false
        val innerTag = head[entryStart].toInt() and 0xFF
        return when (innerTag) {
            0x0A -> {
                val (codeLen, codeVarintBytes) = decodeProtobufVarint(
                    buf = head,
                    startOffset = entryStart + 1,
                    maxBytes = 3,
                ) ?: return false
                if (codeLen !in 1L..128L || (1L + codeVarintBytes.toLong() + codeLen) > entryLen) {
                    return false
                }
                val codeStart = entryStart + 1 + codeVarintBytes
                val codeEnd = codeStart + codeLen.toInt()
                if (codeEnd > head.size) return false
                for (i in codeStart until codeEnd) {
                    if (!isValidGeoSiteCodeByte(head[i])) {
                        return false
                    }
                }
                true
            }
            0x12 -> {
                val (domLen, domVarintBytes) = decodeProtobufVarint(
                    buf = head,
                    startOffset = entryStart + 1,
                    maxBytes = 5,
                ) ?: return false
                domLen > 0L && (1L + domVarintBytes.toLong() + domLen) <= entryLen
            }
            else -> false
        }
    }

    private fun isValidGeoSiteCodeByte(rawByte: Byte): Boolean {
        val code = rawByte.toInt() and 0xFF
        if (code !in 0x21..0x7E) return false
        return when (Char(code)) {
            '{', '}', '"', '\'', '<', '>', '\\' -> false
            else -> true
        }
    }

    private fun decodeProtobufVarint(buf: ByteArray, startOffset: Int, maxBytes: Int): Pair<Long, Int>? {
        var result = 0L
        var shift = 0
        val limit = (startOffset + maxBytes).coerceAtMost(buf.size)
        for (idx in startOffset until limit) {
            val raw = buf[idx].toInt() and 0xFF
            val low7 = (raw and 0x7F).toLong()
            result = result or (low7 shl shift)
            if ((raw and 0x80) == 0) {
                val bytesRead = idx - startOffset + 1
                // Reject overlong varint encodings with redundant trailing zero byte.
                if (bytesRead > 1 && raw == 0) return null
                return result to bytesRead
            }
            shift += 7
        }
        return null
    }

    private fun containsMarker(haystack: ByteArray, needle: ByteArray): Boolean {
        if (needle.isEmpty() || haystack.size < needle.size) return false
        val limit = haystack.size - needle.size
        outer@ for (i in 0..limit) {
            for (j in needle.indices) {
                if (haystack[i + j] != needle[j]) continue@outer
            }
            return true
        }
        return false
    }

    private fun logInfo(msg: String) {
        runCatching { Log.i(TAG, msg) }
    }

    private fun logWarn(msg: String) {
        runCatching { Log.w(TAG, msg) }
    }
}
