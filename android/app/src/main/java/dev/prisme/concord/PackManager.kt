package dev.prisme.concord

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.zip.ZipInputStream

/**
 * Companion & Theme Pack manager implementing `docs/COMPANION_PACK_SPEC.md`.
 *
 * Security invariants:
 * - Strict Zip-Slip rejection (absolute paths, `..`, backslashes, NUL bytes, symlink/canonical check).
 * - Strict byte-counted decompression limits (guards against zip bombs regardless of forged ZipEntry.size).
 * - All relative paths in `pack.json` are verified to stay within the pack root.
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

    init {
        packsRootDir.mkdirs()
    }

    private val lock = Any()

    companion object {
        private const val MAX_PACK_UNCOMPRESSED_BYTES = 64L * 1024L * 1024L // 64 MiB
        private const val MAX_SINGLE_FILE_BYTES = 16L * 1024L * 1024L       // 16 MiB
        private const val MAX_MANIFEST_BYTES = 1L * 1024L * 1024L           // 1 MiB
        private const val MAX_ENTRY_COUNT = 160
        private const val MAX_RAW_ZIP_ENTRIES = 512
        private const val MAX_PERSONA_HINT_CHARS = 400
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
        val tmp = File(parent, "packs_state.json.tmp")
        tmp.writeText(state.toString(2), Charsets.UTF_8)
        if (!tmp.renameTo(stateFile)) {
            stateFile.writeText(state.toString(2), Charsets.UTF_8)
            tmp.delete()
        }
    }

    fun listPacksJson(): JSONObject = synchronized(lock) {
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
        cacheRootDir.mkdirs()
        val stagingDir = File(
            cacheRootDir,
            "pack_stage_" + UUID.randomUUID().toString().replace("-", ""),
        )
        if (!stagingDir.mkdirs()) {
            throw IllegalStateException("Failed to create pack staging directory")
        }

        try {
            val canonicalStagePrefix = stagingDir.canonicalPath + File.separator

            var totalBytes = 0L
            var rawEntryCount = 0
            var fileCount = 0
            val buffer = ByteArray(16 * 1024)

            ZipInputStream(BufferedInputStream(input)).use { zis ->
                while (true) {
                    val entry = zis.nextEntry ?: break
                    rawEntryCount++
                    if (rawEntryCount > MAX_RAW_ZIP_ENTRIES) {
                        throw IllegalArgumentException("Pack archive exceeds $MAX_RAW_ZIP_ENTRIES raw entries")
                    }

                    val rawName = entry.name
                    validateEntryPath(rawName)
                    if (isIgnoredArchiveMetadata(rawName)) {
                        zis.closeEntry()
                        continue
                    }

                    val outFile = File(stagingDir, rawName)
                    val canonicalOut = outFile.canonicalFile
                    if (entry.isDirectory) {
                        if (!canonicalOut.path.startsWith(canonicalStagePrefix) &&
                            canonicalOut.path != stagingDir.canonicalPath
                        ) {
                            throw SecurityException("Zip-Slip directory traversal rejected: $rawName")
                        }
                        canonicalOut.mkdirs()
                    } else {
                        fileCount++
                        if (fileCount > MAX_ENTRY_COUNT) {
                            throw IllegalArgumentException("Pack archive exceeds $MAX_ENTRY_COUNT files")
                        }
                        val ext = canonicalOut.name.substringAfterLast('.', "").lowercase()
                        if (ext !in ALLOWED_EXTENSIONS) {
                            throw SecurityException("Disallowed file extension in pack archive: $rawName")
                        }
                        if (!canonicalOut.path.startsWith(canonicalStagePrefix)) {
                            throw SecurityException("Zip-Slip file path traversal rejected: $rawName")
                        }
                        canonicalOut.parentFile?.mkdirs()
                        var entryBytes = 0L
                        FileOutputStream(canonicalOut).use { fos ->
                            while (true) {
                                val read = zis.read(buffer)
                                if (read < 0) break
                                entryBytes += read
                                totalBytes += read
                                if (entryBytes > MAX_SINGLE_FILE_BYTES) {
                                    throw IllegalArgumentException("File exceeds 16 MiB limit: $rawName")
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
                packsRootDir.mkdirs()
                val finalDir = File(packsRootDir, packId)
                val canonicalPacksPrefix = packsRootDir.canonicalPath + File.separator
                if (!finalDir.canonicalPath.startsWith(canonicalPacksPrefix)) {
                    throw SecurityException("Invalid pack destination path")
                }

                // Stage into a sibling directory inside packsRootDir first so final swap is atomic
                // and a failed copy/rename never destroys an existing installed pack.
                val siblingStage = File(
                    packsRootDir,
                    ".stage_" + UUID.randomUUID().toString().replace("-", ""),
                )
                var backupDir: File? = null
                try {
                    if (!packContentRoot.renameTo(siblingStage)) {
                        packContentRoot.copyRecursively(siblingStage, overwrite = true)
                    }
                    if (finalDir.exists()) {
                        val bak = File(
                            packsRootDir,
                            ".bak_" + UUID.randomUUID().toString().replace("-", ""),
                        )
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
        }
    }

    private fun isIgnoredArchiveMetadata(rawName: String): Boolean {
        val segments = rawName.split('/').filter { it.isNotEmpty() }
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

    private fun validateEntryPath(rawName: String) {
        if (rawName.isEmpty()) {
            throw SecurityException("Empty zip entry name")
        }
        if (rawName.contains('\u0000') || rawName.contains('\\') || rawName.contains(':')) {
            throw SecurityException("Illegal characters in zip entry: $rawName")
        }
        if (rawName.startsWith("/")) {
            throw SecurityException("Absolute zip entry path rejected: $rawName")
        }
        val segments = rawName.split('/')
        for (segment in segments) {
            if (segment == ".." || segment == ".") {
                throw SecurityException("Path traversal segment rejected: $rawName")
            }
        }
    }

    private fun validateManifestPaths(packRoot: File, manifest: JSONObject) {
        val canonicalRootPrefix = packRoot.canonicalPath + File.separator
        fun checkRelative(rel: String?, baseDir: File = packRoot): File? {
            val clean = rel?.trim()?.ifEmpty { null } ?: return null
            if (clean.startsWith("/") || clean.contains('\\') || clean.contains(':') || clean.contains('\u0000')) {
                throw SecurityException("Unsafe manifest path: $clean")
            }
            if (clean.split('/').any { it == ".." || it == "." }) {
                throw SecurityException("Traversal in manifest path: $clean")
            }
            val resolved = File(baseDir, clean).canonicalFile
            if (!resolved.path.startsWith(canonicalRootPrefix)) {
                throw SecurityException("Manifest path escapes pack root: $clean")
            }
            val ext = resolved.name.substringAfterLast('.', "").lowercase()
            if (ext !in ALLOWED_EXTENSIONS) {
                throw SecurityException("Disallowed extension in manifest path: $clean")
            }
            return resolved
        }

        fun validateLive2dManifestFile(manifestFile: File?) {
            if (manifestFile == null || !manifestFile.isFile) return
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
                    checkRelative(rel, subBaseDir)
                    checkRelative(rel, packRoot)
                }
            }
            subManifest.optJSONArray("variants")?.let { variants ->
                for (i in 0 until variants.length()) {
                    val variant = variants.optJSONObject(i) ?: continue
                    val rel = variant.optNullableString("manifest")
                    checkRelative(rel, subBaseDir)
                    checkRelative(rel, packRoot)
                }
            }
            subManifest.optJSONObject("variants")?.let { variantMap ->
                val keys = variantMap.keys()
                while (keys.hasNext()) {
                    val vObj = variantMap.optJSONObject(keys.next()) ?: continue
                    val rel = vObj.optNullableString("manifest")
                    checkRelative(rel, subBaseDir)
                    checkRelative(rel, packRoot)
                    vObj.optJSONArray("layers")?.let { vLayers ->
                        for (i in 0 until vLayers.length()) {
                            val layer = vLayers.optJSONObject(i) ?: continue
                            val lRel = layer.optNullableString("file") ?: layer.optNullableString("src")
                            checkRelative(lRel, subBaseDir)
                            checkRelative(lRel, packRoot)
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
                                checkRelative(ovRel, subBaseDir)
                                checkRelative(ovRel, packRoot)
                            }
                        }
                    }
                }
            }
            checkRelative(subManifest.optNullableString("fallbackSprite"), subBaseDir)
            checkRelative(subManifest.optNullableString("sprite"), subBaseDir)
        }

        manifest.optJSONObject("wallpapers")?.let { wp ->
            val keys = wp.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                checkRelative(wp.optNullableString(key))
            }
        }
        manifest.optJSONObject("companion")?.let { comp ->
            validatePersonaHint(comp.optNullableString("personaHint"), "pack.json companion.personaHint")
            val primaryManifest = checkRelative(comp.optNullableString("live2dManifest"))
            validateLive2dManifestFile(primaryManifest)
            checkRelative(comp.optNullableString("fallbackSprite"))
            comp.optJSONObject("moodSprites")?.let { sprites ->
                val keys = sprites.keys()
                while (keys.hasNext()) {
                    checkRelative(sprites.optNullableString(keys.next()))
                }
            }
            comp.optJSONArray("variants")?.let { variants ->
                for (i in 0 until variants.length()) {
                    val vObj = variants.optJSONObject(i) ?: continue
                    val variantFile = checkRelative(vObj.optNullableString("manifest"))
                    validateLive2dManifestFile(variantFile)
                }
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
