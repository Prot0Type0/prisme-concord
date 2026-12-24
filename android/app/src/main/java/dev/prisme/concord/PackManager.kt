package dev.prisme.concord

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipInputStream

/**
 * Companion & Theme Pack manager implementing `docs/COMPANION_PACK_SPEC.md`.
 *
 * Security invariants:
 * - Strict Zip-Slip rejection (absolute paths, `..`, backslashes, NUL bytes, symlink/canonical check).
 * - Strict byte-counted decompression limits (guards against zip bombs regardless of forged ZipEntry.size),
 *   including a 1 MiB ceiling on every `.json` entry (referenced or unreferenced).
 * - Rejects duplicate ZIP entries and verifies every referenced file in `pack.json` and Live2D
 *   sub-manifests actually exists inside the extracted pack root.
 * - Automatically cleans orphan `.stage_*` directories and rolls back interrupted `.bak_*`
 *   replacements on startup and pack listing.
 */
class PackManager internal constructor(
    val packsRootDir: File,
    private val stateFile: File,
    private val cacheRootDir: File,
    private val openContentInput: ((Uri) -> java.io.InputStream?)? = null,
) {
    constructor(context: Context) : this(
        packsRootDir = File(context.applicationContext.filesDir, "packs"),
        stateFile = File(context.applicationContext.filesDir, "packs_state.json"),
        cacheRootDir = context.applicationContext.cacheDir,
        openContentInput = { uri -> context.applicationContext.contentResolver.openInputStream(uri) },
    )

    private val lock = Any()
    private val activeImports = AtomicInteger(0)

    init {
        packsRootDir.mkdirs()
        synchronized(lock) {
            reconcileOrphanDirectoriesLocked()
        }
    }

    companion object {
        private const val MAX_PACK_UNCOMPRESSED_BYTES = 64L * 1024L * 1024L // 64 MiB
        private const val MAX_SINGLE_FILE_BYTES = 16L * 1024L * 1024L       // 16 MiB
        private const val MAX_MANIFEST_BYTES = 1L * 1024L * 1024L           // 1 MiB
        private const val MAX_ENTRY_COUNT = 160
        private const val MAX_RAW_ZIP_ENTRIES = 600
        private const val MAX_PERSONA_HINT_CHARS = 400
        private const val STAGE_PREFIX = ".stage_"
        private const val BACKUP_PREFIX = ".bak_"
        private const val CACHE_STAGE_PREFIX = "pack_stage_"
        private const val STATE_TMP_PREFIX = ".packs_state.json."
        private val SAFE_PACK_ID = Regex("^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
        private val SAFE_ACCENT_HEX = Regex("^#[0-9a-fA-F]{6}$")
        private val ALLOWED_EXTENSIONS = setOf("json", "webp", "png", "jpg", "jpeg", "avif", "svg")
    }

    private fun readStateLocked(): JSONObject {
        if (!stateFile.isFile) {
            return JSONObject().put("activePackId", JSONObject.NULL)
        }
        return try {
            JSONObject(stateFile.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            JSONObject().put("activePackId", JSONObject.NULL)
        }
    }

    private fun writeStateLocked(state: JSONObject) {
        val parent = stateFile.parentFile ?: packsRootDir
        parent.mkdirs()
        val tmp = File(parent, "${STATE_TMP_PREFIX}${UUID.randomUUID()}.tmp")
        val encodedBytes = state.toString(2).toByteArray(Charsets.UTF_8)
        try {
            FileOutputStream(tmp).use { out ->
                out.write(encodedBytes)
                out.flush()
                out.fd.sync()
            }
            if (!tmp.renameTo(stateFile)) {
                FileOutputStream(stateFile).use { out ->
                    out.write(encodedBytes)
                    out.flush()
                    out.fd.sync()
                }
                tmp.delete()
            }
        } catch (t: Throwable) {
            runCatching { tmp.delete() }
            throw t
        }
    }

    /**
     * Cleans interrupted `.stage_*` directories and restores or discards crash-interrupted `.bak_*`
     * backups inside [packsRootDir]. Must be called under [lock], where no swap is in progress.
     */
    private fun reconcileOrphanDirectoriesLocked() {
        packsRootDir.mkdirs()
        val canonicalPacksPrefix = runCatching { packsRootDir.canonicalPath + File.separator }
            .getOrNull() ?: return

        val entries = (packsRootDir.listFiles() ?: emptyArray())
            .sortedWith(
                compareByDescending<File> { it.lastModified() }
                    .thenByDescending { it.name },
            )
        for (entry in entries) {
            val name = entry.name
            if (name.startsWith(STAGE_PREFIX)) {
                runCatching { entry.deleteRecursively() }
                continue
            }
            if (!name.startsWith(BACKUP_PREFIX)) {
                continue
            }
            if (!entry.isDirectory) {
                runCatching { entry.delete() }
                continue
            }
            val manifestFile = File(entry, "pack.json")
            val restoredPackId = if (manifestFile.isFile && manifestFile.length() <= MAX_MANIFEST_BYTES) {
                runCatching {
                    val manifest = JSONObject(manifestFile.readText(Charsets.UTF_8))
                    val id = manifest.optNullableString("id")?.trim().orEmpty()
                    if (manifest.optInt("schemaVersion", -1) == 1 && SAFE_PACK_ID.matches(id)) id else null
                }.getOrNull()
            } else {
                null
            }

            if (restoredPackId == null) {
                runCatching { entry.deleteRecursively() }
                continue
            }

            val targetDir = File(packsRootDir, restoredPackId)
            val targetCanonicalOk = runCatching {
                targetDir.canonicalPath.startsWith(canonicalPacksPrefix)
            }.getOrDefault(false)
            if (!targetCanonicalOk) {
                runCatching { entry.deleteRecursively() }
                continue
            }

            val targetManifest = File(targetDir, "pack.json")
            val targetHasValidPack = targetDir.isDirectory &&
                targetManifest.isFile &&
                targetManifest.length() <= MAX_MANIFEST_BYTES &&
                runCatching {
                    JSONObject(targetManifest.readText(Charsets.UTF_8)).optInt("schemaVersion", -1) == 1
                }.getOrDefault(false)

            if (targetHasValidPack) {
                // Swap already committed cleanly before process exit; discard stale backup.
                runCatching { entry.deleteRecursively() }
            } else {
                // Swap crashed mid-flight after moving previous pack to .bak_*; roll back cleanly.
                if (targetDir.exists()) {
                    runCatching { targetDir.deleteRecursively() }
                }
                val moved = runCatching { entry.renameTo(targetDir) }.getOrDefault(false)
                if (!moved) {
                    runCatching {
                        entry.copyRecursively(targetDir, overwrite = true)
                        entry.deleteRecursively()
                    }
                }
            }
        }

        if (activeImports.get() == 0 && cacheRootDir.isDirectory) {
            runCatching {
                cacheRootDir.listFiles { f -> f.name.startsWith(CACHE_STAGE_PREFIX) }?.forEach { stale ->
                    runCatching { stale.deleteRecursively() }
                }
            }
        }

        val stateParent = stateFile.parentFile ?: packsRootDir
        if (stateParent.isDirectory) {
            runCatching {
                stateParent.listFiles { f ->
                    f.isFile && f.name.startsWith(STATE_TMP_PREFIX) && f.name.endsWith(".tmp")
                }?.forEach { stale ->
                    runCatching { stale.delete() }
                }
            }
        }
    }

    fun listPacksJson(): JSONObject = synchronized(lock) {
        reconcileOrphanDirectoriesLocked()
        val state = readStateLocked()
        var activeId = state.optNullableString("activePackId")
        val packsArray = JSONArray()

        val dirs = packsRootDir.listFiles { f -> f.isDirectory && SAFE_PACK_ID.matches(f.name) }
            ?.sortedBy { it.name }
            ?: emptyList()

        val validIds = HashSet<String>()
        for (dir in dirs) {
            val manifestFile = File(dir, "pack.json")
            if (!manifestFile.isFile || manifestFile.length() > MAX_MANIFEST_BYTES) continue
            try {
                val manifest = JSONObject(manifestFile.readText(Charsets.UTF_8))
                if (manifest.optInt("schemaVersion", -1) != 1) continue
                val id = dir.name
                validIds.add(id)
                packsArray.put(buildPackSummary(id, manifest))
            } catch (_: Throwable) {
                // Skip corrupted pack directory
            }
        }

        if (activeId != null && !validIds.contains(activeId)) {
            activeId = null
            state.put("activePackId", JSONObject.NULL)
            writeStateLocked(state)
        }

        JSONObject()
            .put("activePackId", activeId ?: JSONObject.NULL)
            .put("packs", packsArray)
    }

    fun setActivePack(packId: String?): Boolean = synchronized(lock) {
        reconcileOrphanDirectoriesLocked()
        val clean = packId?.trim()?.ifEmpty { null }
        if (clean != null) {
            if (!SAFE_PACK_ID.matches(clean)) {
                throw IllegalArgumentException("Invalid pack id")
            }
            val manifestFile = File(File(packsRootDir, clean), "pack.json")
            if (!manifestFile.isFile) {
                throw IllegalArgumentException("Pack not found: $clean")
            }
        }
        val state = readStateLocked()
        state.put("activePackId", clean ?: JSONObject.NULL)
        writeStateLocked(state)
        true
    }

    fun deletePack(packId: String): Boolean = synchronized(lock) {
        reconcileOrphanDirectoriesLocked()
        if (!SAFE_PACK_ID.matches(packId)) return false
        val target = File(packsRootDir, packId)
        val canonicalRoot = packsRootDir.canonicalPath + File.separator
        if (!target.canonicalPath.startsWith(canonicalRoot)) {
            throw SecurityException("Invalid pack path")
        }
        val deleted = target.deleteRecursively()
        val state = readStateLocked()
        if (state.optNullableString("activePackId") == packId) {
            state.put("activePackId", JSONObject.NULL)
            writeStateLocked(state)
        }
        deleted
    }

    fun importPackZip(uri: Uri): JSONObject {
        val input = openContentInput?.invoke(uri)
            ?: throw IllegalArgumentException("Unable to open selected zip file")
        return input.use { importPackZipStream(it) }
    }

    internal fun importPackZipStream(input: java.io.InputStream): JSONObject {
        activeImports.incrementAndGet()
        cacheRootDir.mkdirs()
        val stagingDir = File(
            cacheRootDir,
            CACHE_STAGE_PREFIX + UUID.randomUUID().toString().replace("-", ""),
        )
        if (!stagingDir.mkdirs()) {
            activeImports.decrementAndGet()
            throw IllegalStateException("Failed to create pack staging directory")
        }

        try {
            val canonicalStagePrefix = stagingDir.canonicalPath + File.separator

            var totalBytes = 0L
            var rawEntryCount = 0
            var fileCount = 0
            val seenFileEntries = HashSet<String>()
            val buffer = ByteArray(16 * 1024)

            ZipInputStream(BufferedInputStream(input)).use { zis ->
                while (true) {
                    val entry = zis.nextEntry ?: break
                    rawEntryCount++
                    if (rawEntryCount > MAX_RAW_ZIP_ENTRIES) {
                        throw IllegalArgumentException("Pack archive exceeds $MAX_RAW_ZIP_ENTRIES raw entries")
                    }

                    val rawName = entry.name
                    val cleanEntryPath = validateEntryPath(rawName, isDirectory = entry.isDirectory)
                    if (isIgnoredArchiveMetadata(cleanEntryPath)) {
                        zis.closeEntry()
                        continue
                    }

                    val outFile = File(stagingDir, cleanEntryPath)
                    val canonicalOut = outFile.canonicalFile
                    if (entry.isDirectory) {
                        if (!canonicalOut.path.startsWith(canonicalStagePrefix) &&
                            canonicalOut.path != stagingDir.canonicalPath
                        ) {
                            throw SecurityException("Zip-Slip directory traversal rejected: $rawName")
                        }
                        if (canonicalOut.isFile) {
                            throw IllegalArgumentException("Directory entry collides with file in pack archive: $rawName")
                        }
                        canonicalOut.mkdirs()
                    } else {
                        if (!seenFileEntries.add(cleanEntryPath)) {
                            throw IllegalArgumentException("Duplicate zip entry in pack archive: $rawName")
                        }
                        fileCount++
                        if (fileCount > MAX_ENTRY_COUNT) {
                            throw IllegalArgumentException("Pack archive exceeds $MAX_ENTRY_COUNT files")
                        }
                        val ext = canonicalOut.name.substringAfterLast('.', "").lowercase(Locale.US)
                        if (ext !in ALLOWED_EXTENSIONS) {
                            throw SecurityException("Disallowed file extension in pack archive: $rawName")
                        }
                        if (!canonicalOut.path.startsWith(canonicalStagePrefix)) {
                            throw SecurityException("Zip-Slip file path traversal rejected: $rawName")
                        }
                        if (canonicalOut.exists()) {
                            throw IllegalArgumentException("Duplicate or colliding zip entry in pack archive: $rawName")
                        }
                        canonicalOut.parentFile?.mkdirs()
                        val maxEntryBytes = if (ext == "json") MAX_MANIFEST_BYTES else MAX_SINGLE_FILE_BYTES
                        var entryBytes = 0L
                        FileOutputStream(canonicalOut).use { fos ->
                            while (true) {
                                val read = zis.read(buffer)
                                if (read < 0) break
                                entryBytes += read
                                totalBytes += read
                                if (entryBytes > maxEntryBytes) {
                                    val limitDesc = if (ext == "json") "1 MiB JSON" else "16 MiB"
                                    throw IllegalArgumentException("File exceeds $limitDesc limit: $rawName")
                                }
                                if (totalBytes > MAX_PACK_UNCOMPRESSED_BYTES) {
                                    throw IllegalArgumentException("Pack uncompressed size exceeds 64 MiB limit")
                                }
                                fos.write(buffer, 0, read)
                            }
                        }
                    }
                    zis.closeEntry()
                }
            }

            // Support zips that either place pack.json at root or inside a single top-level directory.
            val packContentRoot = resolvePackRoot(stagingDir)
            val manifestFile = File(packContentRoot, "pack.json")
            if (!manifestFile.isFile) {
                throw IllegalArgumentException("pack.json is missing from archive")
            }
            if (manifestFile.length() > MAX_MANIFEST_BYTES) {
                throw IllegalArgumentException("pack.json exceeds 1 MiB limit")
            }

            val manifest = JSONObject(manifestFile.readText(Charsets.UTF_8))
            val schemaVersion = manifest.optInt("schemaVersion", -1)
            if (schemaVersion != 1) {
                throw IllegalArgumentException("Unsupported pack schemaVersion: $schemaVersion (expected 1)")
            }

            val packId = manifest.optNullableString("id")?.trim().orEmpty()
            if (!SAFE_PACK_ID.matches(packId)) {
                throw IllegalArgumentException("Invalid pack.json id: must match [a-zA-Z0-9][a-zA-Z0-9._-]{0,63}")
            }

            manifest.optNullableString("accentHex")?.trim()?.takeIf { it.isNotEmpty() }?.let { accent ->
                if (!SAFE_ACCENT_HEX.matches(accent)) {
                    throw IllegalArgumentException("Invalid pack.json accentHex: expected #RRGGBB")
                }
            }

            validateManifestPaths(packContentRoot, manifest)

            synchronized(lock) {
                reconcileOrphanDirectoriesLocked()
                packsRootDir.mkdirs()
                val finalDir = File(packsRootDir, packId)
                val canonicalPacksPrefix = packsRootDir.canonicalPath + File.separator
                if (!finalDir.canonicalPath.startsWith(canonicalPacksPrefix)) {
                    throw SecurityException("Invalid pack destination path")
                }

                // Stage into a sibling directory inside packsRootDir first so final swap is atomic
                // and a failed copy/rename never destroys an existing installed pack.
                val uuidHex = UUID.randomUUID().toString().replace("-", "")
                val siblingStage = File(packsRootDir, "$STAGE_PREFIX${packId}_$uuidHex")
                var backupDir: File? = null
                try {
                    if (!packContentRoot.renameTo(siblingStage)) {
                        packContentRoot.copyRecursively(siblingStage, overwrite = true)
                    }
                    if (finalDir.exists()) {
                        val bak = File(packsRootDir, "$BACKUP_PREFIX${packId}_$uuidHex")
                        if (!finalDir.renameTo(bak)) {
                            throw IllegalStateException("Failed to prepare atomic pack replacement")
                        }
                        backupDir = bak
                    }
                    if (!siblingStage.renameTo(finalDir)) {
                        backupDir?.renameTo(finalDir)
                        throw IllegalStateException("Failed to commit companion pack directory")
                    }
                    backupDir?.deleteRecursively()
                    backupDir = null
                } catch (t: Throwable) {
                    runCatching { siblingStage.deleteRecursively() }
                    if (backupDir != null && !finalDir.exists()) {
                        runCatching { backupDir.renameTo(finalDir) }
                    }
                    throw t
                }

                val state = readStateLocked()
                state.put("activePackId", packId)
                writeStateLocked(state)
            }

            return buildPackSummary(packId, manifest)
        } finally {
            stagingDir.deleteRecursively()
            activeImports.decrementAndGet()
        }
    }

    private fun isIgnoredArchiveMetadata(cleanName: String): Boolean {
        val segments = cleanName.split('/').filter { it.isNotEmpty() }
        if (segments.isEmpty()) return false
        if (segments.any { it == "__MACOSX" }) return true
        val leaf = segments.last()
        return leaf == ".DS_Store" || leaf.startsWith("._")
    }

    private fun validatePersonaHint(rawHint: String?, contextLabel: String) {
        val hint = rawHint ?: return
        if (hint.length > MAX_PERSONA_HINT_CHARS) {
            throw IllegalArgumentException("$contextLabel exceeds $MAX_PERSONA_HINT_CHARS characters")
        }
        if (hint.any { it == '<' || it == '>' || it.isISOControl() || isBidiControl(it) }) {
            throw SecurityException("$contextLabel contains forbidden characters")
        }
    }

    private fun isBidiControl(ch: Char): Boolean {
        val code = ch.code
        return code == 0x061C ||
            code == 0x200E ||
            code == 0x200F ||
            code in 0x202A..0x202E ||
            code in 0x2066..0x2069
    }

    private fun resolvePackRoot(stagingDir: File): File {
        if (File(stagingDir, "pack.json").isFile) {
            return stagingDir
        }
        val children = stagingDir.listFiles { f -> !f.name.startsWith("__MACOSX") } ?: emptyArray()
        if (children.size == 1 && children[0].isDirectory && File(children[0], "pack.json").isFile) {
            return children[0]
        }
        return stagingDir
    }

    private fun validateEntryPath(rawName: String, isDirectory: Boolean): String {
        if (rawName.isEmpty()) {
            throw SecurityException("Empty zip entry name")
        }
        if (rawName.contains('\u0000') || rawName.contains('\\') || rawName.contains(':')) {
            throw SecurityException("Illegal characters in zip entry: $rawName")
        }
        if (rawName.startsWith("/")) {
            throw SecurityException("Absolute zip entry path rejected: $rawName")
        }
        val trimmed = if (isDirectory && rawName.endsWith("/")) {
            rawName.removeSuffix("/")
        } else {
            rawName
        }
        if (trimmed.isEmpty()) {
            if (isDirectory) return ""
            throw SecurityException("Empty zip entry path rejected: $rawName")
        }
        if (!isDirectory && trimmed.endsWith("/")) {
            throw SecurityException("File zip entry cannot end with '/': $rawName")
        }
        val segments = trimmed.split('/')
        for (segment in segments) {
            if (segment.isEmpty() || segment == ".." || segment == ".") {
                throw SecurityException("Path traversal or empty segment rejected: $rawName")
            }
        }
        return segments.joinToString("/")
    }

    private data class ExpectedAssetRef(
        val label: String,
        val candidates: List<File>,
    )

    private fun validateManifestPaths(packRoot: File, manifest: JSONObject) {
        val canonicalRootPrefix = packRoot.canonicalPath + File.separator
        val requiredFiles = ArrayList<ExpectedAssetRef>()

        fun checkRelative(rel: String?, baseDir: File = packRoot): File? {
            val clean = rel?.trim()?.ifEmpty { null } ?: return null
            if (clean.startsWith("/") || clean.endsWith("/") ||
                clean.contains('\\') || clean.contains(':') || clean.contains('\u0000')
            ) {
                throw SecurityException("Unsafe manifest path: $clean")
            }
            if (clean.split('/').any { it.isEmpty() || it == ".." || it == "." }) {
                throw SecurityException("Traversal in manifest path: $clean")
            }
            val resolved = File(baseDir, clean).canonicalFile
            if (!resolved.path.startsWith(canonicalRootPrefix)) {
                throw SecurityException("Manifest path escapes pack root: $clean")
            }
            val ext = resolved.name.substringAfterLast('.', "").lowercase(Locale.US)
            if (ext !in ALLOWED_EXTENSIONS) {
                throw SecurityException("Disallowed extension in manifest path: $clean")
            }
            return resolved
        }

        fun requireRootAsset(rel: String?, fieldLabel: String): File? {
            val resolved = checkRelative(rel, packRoot) ?: return null
            requiredFiles.add(ExpectedAssetRef("$fieldLabel ($rel)", listOf(resolved)))
            return resolved
        }

        fun requireSubManifestAsset(rel: String?, subBaseDir: File, fieldLabel: String): File? {
            val fromSub = checkRelative(rel, subBaseDir) ?: return null
            val fromRoot = checkRelative(rel, packRoot) ?: fromSub
            val candidates = if (fromSub.path == fromRoot.path) {
                listOf(fromSub)
            } else {
                listOf(fromSub, fromRoot)
            }
            requiredFiles.add(ExpectedAssetRef("$fieldLabel ($rel)", candidates))
            return candidates.firstOrNull { it.isFile } ?: fromSub
        }

        val visitedSubManifests = HashSet<String>()

        fun validateLive2dManifestFile(manifestFile: File?) {
            if (manifestFile == null || !manifestFile.isFile) return
            if (!visitedSubManifests.add(manifestFile.canonicalPath)) return
            if (manifestFile.length() > MAX_MANIFEST_BYTES) {
                throw IllegalArgumentException(
                    "Companion manifest exceeds 1 MiB limit: ${manifestFile.name}",
                )
            }
            val subManifest = JSONObject(manifestFile.readText(Charsets.UTF_8))
            val subBaseDir = manifestFile.parentFile ?: packRoot
            validatePersonaHint(subManifest.optNullableString("personaHint"), "${manifestFile.name} personaHint")
            subManifest.optJSONArray("layers")?.let { layers ->
                for (i in 0 until layers.length()) {
                    val layer = layers.optJSONObject(i) ?: continue
                    val rel = layer.optNullableString("file") ?: layer.optNullableString("src")
                    requireSubManifestAsset(rel, subBaseDir, "${manifestFile.name} layers[$i]")
                }
            }
            subManifest.optJSONArray("variants")?.let { variants ->
                for (i in 0 until variants.length()) {
                    val variant = variants.optJSONObject(i) ?: continue
                    val rel = variant.optNullableString("manifest")
                    val nestedManifest = requireSubManifestAsset(
                        rel,
                        subBaseDir,
                        "${manifestFile.name} variants[$i].manifest",
                    )
                    validateLive2dManifestFile(nestedManifest)
                }
            }
            subManifest.optJSONObject("variants")?.let { variantMap ->
                val keys = variantMap.keys()
                while (keys.hasNext()) {
                    val vid = keys.next()
                    val vObj = variantMap.optJSONObject(vid) ?: continue
                    val rel = vObj.optNullableString("manifest")
                    val nestedManifest = requireSubManifestAsset(
                        rel,
                        subBaseDir,
                        "${manifestFile.name} variants.$vid.manifest",
                    )
                    validateLive2dManifestFile(nestedManifest)
                    vObj.optJSONArray("layers")?.let { vLayers ->
                        for (i in 0 until vLayers.length()) {
                            val layer = vLayers.optJSONObject(i) ?: continue
                            val lRel = layer.optNullableString("file") ?: layer.optNullableString("src")
                            requireSubManifestAsset(lRel, subBaseDir, "${manifestFile.name} variants.$vid.layers[$i]")
                        }
                    }
                    vObj.optJSONObject("overrides")?.let { overrides ->
                        val ovKeys = overrides.keys()
                        while (ovKeys.hasNext()) {
                            val ovKey = ovKeys.next()
                            if (overrides.isNull(ovKey)) continue
                            val rawOv = overrides.opt(ovKey)
                            val ovRel = when (rawOv) {
                                is String -> rawOv
                                is JSONObject -> rawOv.optNullableString("file") ?: rawOv.optNullableString("src")
                                else -> null
                            }
                            if (ovRel != null) {
                                requireSubManifestAsset(ovRel, subBaseDir, "${manifestFile.name} variants.$vid.overrides.$ovKey")
                            }
                        }
                    }
                }
            }
            requireSubManifestAsset(subManifest.optNullableString("fallbackSprite"), subBaseDir, "${manifestFile.name} fallbackSprite")
            requireSubManifestAsset(subManifest.optNullableString("sprite"), subBaseDir, "${manifestFile.name} sprite")
        }

        // Phase 1: Validate all paths, extensions, traversal confinement, and personaHints first
        // so SecurityException is always raised on malicious paths before missing-file checks.
        manifest.optJSONObject("wallpapers")?.let { wp ->
            val keys = wp.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                requireRootAsset(wp.optNullableString(key), "wallpapers.$key")
            }
        }
        manifest.optJSONObject("companion")?.let { comp ->
            validatePersonaHint(comp.optNullableString("personaHint"), "pack.json companion.personaHint")
            val primaryManifest = requireRootAsset(comp.optNullableString("live2dManifest"), "companion.live2dManifest")
            validateLive2dManifestFile(primaryManifest)
            requireRootAsset(comp.optNullableString("fallbackSprite"), "companion.fallbackSprite")
            comp.optJSONObject("moodSprites")?.let { sprites ->
                val keys = sprites.keys()
                while (keys.hasNext()) {
                    val moodKey = keys.next()
                    requireRootAsset(sprites.optNullableString(moodKey), "companion.moodSprites.$moodKey")
                }
            }
            comp.optJSONArray("variants")?.let { variants ->
                for (i in 0 until variants.length()) {
                    val vObj = variants.optJSONObject(i) ?: continue
                    val variantFile = requireRootAsset(vObj.optNullableString("manifest"), "companion.variants[$i].manifest")
                    validateLive2dManifestFile(variantFile)
                }
            }
        }

        // Phase 2: Verify every referenced asset file actually exists in the extracted pack root.
        for (expected in requiredFiles) {
            if (expected.candidates.none { it.isFile }) {
                throw IllegalArgumentException("Referenced pack asset is missing from archive: ${expected.label}")
            }
        }
    }

    private fun buildPackSummary(id: String, manifest: JSONObject): JSONObject {
        val rawAccent = manifest.optNullableString("accentHex")?.trim()
        val safeAccent = if (rawAccent != null && SAFE_ACCENT_HEX.matches(rawAccent)) {
            rawAccent
        } else {
            "#C8A97E"
        }
        return JSONObject()
            .put("id", id)
            .put("name", manifest.optNullableString("name") ?: id)
            .put("author", manifest.optNullableString("author") ?: "")
            .put("accentHex", safeAccent)
            .put("baseUrl", "/packs/$id/")
            .put("manifest", manifest)
    }
}
