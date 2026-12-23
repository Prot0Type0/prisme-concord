package dev.prisme.concord

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

/**
 * Seeds MetaCubeX GeoIP (`geoip.metadb`), GeoSite (`GeoSite.dat`), and ASN (`ASN.mmdb`)
 * databases into Concord's home directory (`filesDir/concord/`).
 *
 * Strategy:
 * 1. **Instant offline APK asset extraction** (primary path): copies compressed assets from
 *    `assets/geodb/` via streaming `assets.open()` (keeping `zipalign -P 16` untouched and
 *    eliminating first-boot network stalls completely). Uses `.bundled_geo_state.json` to
 *    refresh untouched bundled copies on APK upgrades without clobbering newer `geo.update` files.
 * 2. **Fast parallel on-demand mirror fallback**: only runs if an APK was built without bundled
 *    assets AND the active profile YAML actually references that GeoDB type.
 */
internal object GeoDbSeeder {
    private const val TAG = "GeoDbSeeder"
    private const val ASSET_DIR = "geodb"
    private const val MANIFEST_ASSET = "$ASSET_DIR/manifest.json"
    private const val STATE_FILE_NAME = ".bundled_geo_state.json"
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
     */
    fun detectRequiredKinds(profileYaml: String): Set<GeoKind> {
        val needed = LinkedHashSet<GeoKind>()
        if (REGEX_NEEDS_MMDB.containsMatchIn(profileYaml)) {
            needed.add(GeoKind.MMDB)
        }
        if (REGEX_NEEDS_GEOSITE.containsMatchIn(profileYaml)) {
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
     * Synchronously extracts any missing (or untouched outdated) bundled GeoDB assets from APK
     * `assets/geodb/` into `filesDir/concord/`. Safe to invoke repeatedly; takes < 2 ms when
     * already seeded.
     */
    fun seedFromBundledAssets(context: Context): Int {
        val homeDir = File(context.applicationContext.filesDir, "concord").apply { mkdirs() }
        val assets = context.applicationContext.assets
        return seedFromAssetOpener(homeDir) { path ->
            runCatching { assets.open(path) }.getOrNull()
        }
    }

    /**
     * Testable core extraction routine decoupled from Android `AssetManager`.
     * Returns the number of GeoDB files written to [homeDir].
     */
    internal fun seedFromAssetOpener(
        homeDir: File,
        openAsset: (assetPath: String) -> InputStream?,
    ): Int = synchronized(seedLock) {
        homeDir.mkdirs()
        cleanupStaleTmpFiles(homeDir)
        val manifestDigests = readManifestDigests(openAsset)
        val stateFile = File(homeDir, STATE_FILE_NAME)
        val prevState = readStateFile(stateFile)
        val nextState = JSONObject(prevState.toString())
        var extracted = 0

        for (kind in GeoKind.values()) {
            val fileName = kind.canonicalFileName
            val assetPath = "$ASSET_DIR/$fileName"
            val existing = findExistingFile(homeDir, kind)
            val bundledSha = manifestDigests[fileName]
            val prevBundledSha = prevState.optNullableString(fileName)

            if (existing != null && prevBundledSha.isNullOrEmpty() && !bundledSha.isNullOrEmpty() && existing.name == fileName) {
                // Backfill state for pre-v0.2.10 upgrades or interrupted runs if the existing file
                // matches the bundled digest, enabling clean refreshes on future APK upgrades.
                val existingSha = sha256File(existing)
                if (existingSha == bundledSha) {
                    nextState.put(fileName, existingSha)
                    writeStateFileAtomic(homeDir, stateFile, nextState)
                }
                continue
            }

            val shouldExtract = when {
                existing == null -> true
                !bundledSha.isNullOrEmpty() &&
                    !prevBundledSha.isNullOrEmpty() &&
                    bundledSha != prevBundledSha &&
                    existing.name == fileName -> {
                    // Refresh only if the file on disk still matches the previously bundled digest
                    // (never overwrite a newer copy fetched by the user via `geo.update`).
                    sha256File(existing) == prevBundledSha
                }
                else -> false
            }

            if (!shouldExtract) continue

            val stream = openAsset(assetPath) ?: continue
            val target = File(homeDir, fileName)
            val tmp = File(homeDir, "$fileName.${UUID.randomUUID()}.tmp")
            try {
                val (writtenBytes, actualSha) = copyStreamToFileWithSha256(stream, tmp)
                val digestMatches = bundledSha.isNullOrEmpty() || actualSha == bundledSha
                if (writtenBytes > MIN_GEO_DB_BYTES && digestMatches) {
                    if (target.exists() && !tmp.renameTo(target)) {
                        target.delete()
                    }
                    if (tmp.exists() && !tmp.renameTo(target)) {
                        tmp.copyTo(target, overwrite = true)
                        tmp.delete()
                    }
                    nextState.put(fileName, actualSha)
                    writeStateFileAtomic(homeDir, stateFile, nextState)
                    extracted++
                    logInfo("Extracted bundled $fileName ($writtenBytes bytes)")
                } else {
                    if (!digestMatches) {
                        logWarn("Rejected bundled $fileName due to SHA-256 mismatch (expected=$bundledSha, actual=$actualSha)")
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

    private fun cleanupStaleTmpFiles(homeDir: File) {
        runCatching {
            homeDir.listFiles { f -> f.isFile && f.name.endsWith(".tmp") }?.forEach { stale ->
                runCatching { stale.delete() }
            }
        }
    }

    /**
     * Ensures GeoDBs needed by [profileFile] exist in `filesDir/concord/`:
     * 1. First attempts instant offline extraction from APK `assets/geodb/`.
     * 2. Only if any profile-required GeoDB is still missing (e.g., dev build without bundled assets),
     *    fetches those missing databases in parallel with fail-fast timeouts.
     */
    suspend fun ensureGeoDatabasesForProfile(context: Context, profileFile: File) {
        val homeDir = File(context.applicationContext.filesDir, "concord").apply { mkdirs() }
        seedFromBundledAssets(context)

        val requiredKinds = runCatching {
            detectRequiredKinds(profileFile)
        }.getOrElse {
            setOf(GeoKind.MMDB, GeoKind.GEOSITE)
        }

        val missing = requiredKinds.filter { findExistingFile(homeDir, it) == null }
        if (missing.isEmpty()) return

        coroutineScope {
            missing.map { kind ->
                async(Dispatchers.IO) {
                    downloadFromMirrors(
                        kind = kind,
                        target = File(homeDir, kind.canonicalFileName),
                        mirrors = kind.mirrors,
                    )
                }
            }.awaitAll()
        }
    }

    internal fun findExistingFile(homeDir: File, kind: GeoKind): File? {
        for (name in kind.candidateNames) {
            val f = File(homeDir, name)
            if (f.isFile && f.length() > MIN_GEO_DB_BYTES) {
                return f
            }
        }
        return null
    }

    private fun readManifestDigests(openAsset: (String) -> InputStream?): Map<String, String> {
        val stream = openAsset(MANIFEST_ASSET) ?: return emptyMap()
        return runCatching {
            val text = stream.use { it.readBytes().toString(Charsets.UTF_8) }
            val root = JSONObject(text)
            val filesObj = root.optJSONObject("files") ?: return emptyMap()
            val out = LinkedHashMap<String, String>()
            val keys = filesObj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val sha = filesObj.optJSONObject(key)?.optNullableString("sha256")
                if (!sha.isNullOrEmpty()) {
                    out[key] = sha.lowercase(Locale.US)
                }
            }
            out
        }.getOrDefault(emptyMap())
    }

    private fun readStateFile(stateFile: File): JSONObject {
        if (!stateFile.isFile) return JSONObject()
        return runCatching { JSONObject(stateFile.readText(Charsets.UTF_8)) }
            .getOrDefault(JSONObject())
    }

    private fun writeStateFileAtomic(homeDir: File, stateFile: File, state: JSONObject) {
        val tmp = File(homeDir, "$STATE_FILE_NAME.${UUID.randomUUID()}.tmp")
        runCatching {
            tmp.writeText(state.toString(2), Charsets.UTF_8)
            if (!tmp.renameTo(stateFile)) {
                stateFile.writeText(state.toString(2), Charsets.UTF_8)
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

    private suspend fun downloadFromMirrors(kind: GeoKind, target: File, mirrors: List<String>) {
        val tmp = File(target.parentFile, "${target.name}.${UUID.randomUUID()}.tmp")
        for (mirrorUrl in mirrors) {
            currentCoroutineContext().ensureActive()
            try {
                var currentUrl = URL(mirrorUrl)
                var redirects = 0
                while (redirects <= 5) {
                    currentCoroutineContext().ensureActive()
                    if (currentUrl.protocol != "https") {
                        throw SecurityException("Refusing non-HTTPS GeoDB redirect")
                    }
                    val conn = (currentUrl.openConnection() as HttpURLConnection).apply {
                        connectTimeout = FALLBACK_CONNECT_TIMEOUT_MS
                        readTimeout = FALLBACK_READ_TIMEOUT_MS
                        instanceFollowRedirects = false
                        setRequestProperty("User-Agent", "PrismeConcord/${BuildConfig.VERSION_NAME}")
                    }
                    try {
                        val code = conn.responseCode
                        if (code in 301..308) {
                            val loc = conn.getHeaderField("Location") ?: break
                            currentUrl = URL(currentUrl, loc)
                            redirects++
                            continue
                        }
                        if (code !in 200..299) break
                        val contentType = conn.contentType?.lowercase(Locale.US).orEmpty()
                        if (contentType.contains("text/html") ||
                            contentType.contains("text/plain") ||
                            contentType.contains("application/json") ||
                            contentType.contains("application/xml")
                        ) {
                            throw IllegalStateException("Unexpected GeoDB Content-Type: $contentType")
                        }
                        val expectedLength = conn.contentLengthLong
                        if (expectedLength > MAX_GEO_DB_BYTES) {
                            throw IllegalStateException("Geo database Content-Length exceeds size limit")
                        }
                        var total = 0L
                        val buf = ByteArray(16 * 1024)
                        conn.inputStream.use { input ->
                            FileOutputStream(tmp).use { out ->
                                while (true) {
                                    if (!currentCoroutineContext().isActive) {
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
                            if (target.exists() && !tmp.renameTo(target)) {
                                target.delete()
                            }
                            if (!tmp.exists() || tmp.renameTo(target)) {
                                logInfo("Downloaded fallback ${target.name} ($total bytes)")
                                return
                            }
                        }
                        break
                    } finally {
                        conn.disconnect()
                    }
                }
            } catch (e: CancellationException) {
                tmp.delete()
                throw e
            } catch (t: Throwable) {
                logWarn("Geo mirror skipped for ${target.name}: ${t.message}")
                tmp.delete()
            }
        }
        tmp.delete()
    }

    internal fun isValidGeoDbFile(file: File, kind: GeoKind): Boolean {
        val len = file.length()
        if (!file.isFile || len <= MIN_GEO_DB_BYTES || len > MAX_GEO_DB_BYTES) return false
        return runCatching {
            val headLen = len.coerceAtMost(256L).toInt()
            val head = ByteArray(headLen)
            FileInputStream(file).use { it.read(head) }
            val headText = String(head, Charsets.ISO_8859_1).trimStart().lowercase(Locale.US)
            if (headText.startsWith("<html") ||
                headText.startsWith("<!doctype") ||
                headText.startsWith("<?xml") ||
                headText.startsWith("{")
            ) {
                return@runCatching false
            }
            if (kind == GeoKind.MMDB || kind == GeoKind.ASN) {
                val tailWindow = len.coerceAtMost(131_072L).toInt()
                val tail = ByteArray(tailWindow)
                java.io.RandomAccessFile(file, "r").use { raf ->
                    raf.seek(len - tailWindow)
                    raf.readFully(tail)
                }
                containsMarker(tail, MAXMIND_METADATA_MARKER)
            } else {
                true
            }
        }.getOrDefault(false)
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
