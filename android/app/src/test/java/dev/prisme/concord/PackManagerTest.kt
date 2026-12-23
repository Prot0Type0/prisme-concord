package dev.prisme.concord

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class PackManagerTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun newPackManager(): PackManager {
        val root = tempFolder.newFolder()
        return PackManager(
            packsRootDir = root.resolve("packs"),
            stateFile = root.resolve("packs_state.json"),
            cacheRootDir = root.resolve("cache"),
        )
    }

    private fun buildZip(entries: Map<String, ByteArray>): ByteArray {
        val bos = ByteArrayOutputStream()
        ZipOutputStream(bos).use { zos ->
            for ((name, bytes) in entries) {
                zos.putNextEntry(ZipEntry(name))
                zos.write(bytes)
                zos.closeEntry()
            }
        }
        return bos.toByteArray()
    }

    private fun validPackManifestJson(id: String = "demo-pack"): String {
        return JSONObject()
            .put("schemaVersion", 1)
            .put("id", id)
            .put("name", "Neutral Demo Pack")
            .put("author", "Test Suite")
            .put("wallpapers", JSONObject().put("mobileDay", "wallpapers/day.webp"))
            .put(
                "companion",
                JSONObject()
                    .put("live2dManifest", "companion/manifest.json")
                    .put("fallbackSprite", "companion/fallback.png"),
            )
            .toString()
    }

    private fun validLive2dManifestJson(layerFile: String = "body.png"): String {
        return JSONObject()
            .put("schemaVersion", 1)
            .put("renderer", "soft-mesh-v1")
            .put(
                "layers",
                JSONArray().put(
                    JSONObject()
                        .put("id", "body")
                        .put("file", layerFile)
                        .put("anchor", "root"),
                ),
            )
            .toString()
    }

    @Test
    fun importsValidPackWithLive2dManifestAndDeletesCleanly() {
        val pm = newPackManager()
        val zipBytes = buildZip(
            mapOf(
                "pack.json" to validPackManifestJson("neutral-pack").toByteArray(Charsets.UTF_8),
                "wallpapers/day.webp" to byteArrayOf(0x52, 0x49, 0x46, 0x46),
                "companion/manifest.json" to validLive2dManifestJson("body.png").toByteArray(Charsets.UTF_8),
                "companion/body.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47),
                "companion/fallback.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47),
            ),
        )

        val summary = pm.importPackZipStream(ByteArrayInputStream(zipBytes))
        assertEquals("neutral-pack", summary.getString("id"))
        assertEquals("/packs/neutral-pack/", summary.getString("baseUrl"))

        val listed = pm.listPacksJson()
        assertEquals("neutral-pack", listed.getString("activePackId"))
        assertEquals(1, listed.getJSONArray("packs").length())

        assertTrue(pm.deletePack("neutral-pack"))
        val afterDelete = pm.listPacksJson()
        assertTrue(afterDelete.isNull("activePackId"))
        assertEquals(0, afterDelete.getJSONArray("packs").length())
    }

    @Test
    fun rejectsZipSlipAndDisallowedExtensions() {
        val pm = newPackManager()
        val zipSlip = buildZip(
            mapOf(
                "../escape.png" to byteArrayOf(1, 2, 3),
                "pack.json" to validPackManifestJson().toByteArray(Charsets.UTF_8),
            ),
        )
        var threwZipSlip = false
        try {
            pm.importPackZipStream(ByteArrayInputStream(zipSlip))
        } catch (_: SecurityException) {
            threwZipSlip = true
        }
        assertTrue("Zip-Slip must throw SecurityException", threwZipSlip)

        val badExt = buildZip(
            mapOf(
                "pack.json" to validPackManifestJson().toByteArray(Charsets.UTF_8),
                "payload.js" to "alert(1)".toByteArray(Charsets.UTF_8),
            ),
        )
        var threwBadExt = false
        try {
            pm.importPackZipStream(ByteArrayInputStream(badExt))
        } catch (_: SecurityException) {
            threwBadExt = true
        }
        assertTrue("Disallowed extension (.js) must throw SecurityException", threwBadExt)
        assertEquals(0, pm.listPacksJson().getJSONArray("packs").length())
    }

    @Test
    fun rejectsTraversalAndOversizedCompanionManifest() {
        val pm = newPackManager()
        val traversalLive2d = buildZip(
            mapOf(
                "pack.json" to validPackManifestJson("bad-live2d").toByteArray(Charsets.UTF_8),
                "companion/manifest.json" to validLive2dManifestJson("../../secret.png").toByteArray(Charsets.UTF_8),
            ),
        )
        var threwTraversal = false
        try {
            pm.importPackZipStream(ByteArrayInputStream(traversalLive2d))
        } catch (_: SecurityException) {
            threwTraversal = true
        }
        assertTrue("Traversal inside companion/manifest.json must be rejected", threwTraversal)

        // > 1 MiB companion/manifest.json must be rejected
        val hugePadding = "a".repeat(1_100_000)
        val oversizedJson = JSONObject()
            .put("schemaVersion", 1)
            .put("pad", hugePadding)
            .toString()
        val oversizedZip = buildZip(
            mapOf(
                "pack.json" to validPackManifestJson("huge-manifest").toByteArray(Charsets.UTF_8),
                "companion/manifest.json" to oversizedJson.toByteArray(Charsets.UTF_8),
            ),
        )
        var threwOversized = false
        try {
            pm.importPackZipStream(ByteArrayInputStream(oversizedZip))
        } catch (_: IllegalArgumentException) {
            threwOversized = true
        }
        assertTrue("Oversized companion/manifest.json (> 1 MiB) must be rejected", threwOversized)
        assertFalse(pm.deletePack("../evil"))
        assertNull(pm.listPacksJson().optNullableString("activePackId"))
    }

    @Test
    fun validatesParallaxSrcAliasAndSupportsV11DialoguesAndThemeHint() {
        val pm = newPackManager()

        // Parallax-style `src` alias traversal must be rejected.
        val badSrcManifest = JSONObject()
            .put("schemaVersion", 1)
            .put("renderer", "parallax-2d")
            .put(
                "layers",
                JSONArray().put(
                    JSONObject().put("id", "bg").put("src", "../../escape.png"),
                ),
            )
            .toString()
        val badSrcZip = buildZip(
            mapOf(
                "pack.json" to validPackManifestJson("bad-src").toByteArray(Charsets.UTF_8),
                "companion/manifest.json" to badSrcManifest.toByteArray(Charsets.UTF_8),
            ),
        )
        var threwSrc = false
        try {
            pm.importPackZipStream(ByteArrayInputStream(badSrcZip))
        } catch (_: SecurityException) {
            threwSrc = true
        }
        assertTrue("Traversal via layers[].src must be rejected", threwSrc)

        // Companion Pack v1.1 with dialogues, interaction, and themeHint must import cleanly.
        val v11PackJson = JSONObject()
            .put("schemaVersion", 1)
            .put("id", "neutral-v11-pack")
            .put("name", "Neutral v1.1 Pack")
            .put("author", "Test Suite")
            .put(
                "companion",
                JSONObject()
                    .put("live2dManifest", "companion/manifest.json")
                    .put(
                        "dialogues",
                        JSONObject()
                            .put("connected", JSONArray().put("Tunnel online"))
                            .put("headPat", JSONArray().put("Steady signal")),
                    )
                    .put(
                        "interaction",
                        JSONObject()
                            .put("headZoneV", JSONArray().put(0.0).put(0.38))
                            .put("gyroScale", 1.0),
                    )
                    .put(
                        "variants",
                        JSONArray().put(
                            JSONObject()
                                .put("id", "day")
                                .put("label", "Day")
                                .put("themeHint", "light")
                                .put("manifest", "companion/manifest.json"),
                        ),
                    ),
            )
            .toString()
        val v11Zip = buildZip(
            mapOf(
                "pack.json" to v11PackJson.toByteArray(Charsets.UTF_8),
                "companion/manifest.json" to validLive2dManifestJson("body.png").toByteArray(Charsets.UTF_8),
                "companion/body.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47),
            ),
        )
        val summary = pm.importPackZipStream(ByteArrayInputStream(v11Zip))
        assertEquals("neutral-v11-pack", summary.getString("id"))
        assertTrue(summary.getJSONObject("manifest").getJSONObject("companion").has("dialogues"))
    }

    @Test
    fun skipsMacOsMetadataValidatesOverridesAccentPersonaAndReplacesAtomically() {
        val pm = newPackManager()

        // macOS Finder zip with __MACOSX/, .DS_Store, and ._AppleDouble entries must import cleanly
        val macZip = buildZip(
            mapOf(
                "__MACOSX/._pack.json" to byteArrayOf(0, 5, 22, 7),
                ".DS_Store" to byteArrayOf(0, 0, 0, 1),
                "companion/._body.png" to byteArrayOf(0, 5, 22, 7),
                "pack.json" to validPackManifestJson("mac-pack").toByteArray(Charsets.UTF_8),
                "wallpapers/day.webp" to byteArrayOf(0x52, 0x49, 0x46, 0x46),
                "companion/manifest.json" to validLive2dManifestJson("body.png").toByteArray(Charsets.UTF_8),
                "companion/body.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47),
                "companion/fallback.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47),
            ),
        )
        val first = pm.importPackZipStream(ByteArrayInputStream(macZip))
        assertEquals("mac-pack", first.getString("id"))

        // Re-importing same pack id replaces atomically and preserves active pack
        val updatedManifest = JSONObject(validPackManifestJson("mac-pack"))
            .put("name", "Updated Mac Pack")
            .put("accentHex", "#A1B2C3")
            .toString()
        val updateZip = buildZip(
            mapOf(
                "pack.json" to updatedManifest.toByteArray(Charsets.UTF_8),
                "wallpapers/day.webp" to byteArrayOf(0x52, 0x49, 0x46, 0x46),
                "companion/manifest.json" to validLive2dManifestJson("body.png").toByteArray(Charsets.UTF_8),
                "companion/body.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47),
                "companion/fallback.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47),
            ),
        )
        val second = pm.importPackZipStream(ByteArrayInputStream(updateZip))
        assertEquals("Updated Mac Pack", second.getString("name"))
        assertEquals("#A1B2C3", second.getString("accentHex"))

        // Reject invalid accentHex
        val badAccent = JSONObject(validPackManifestJson("bad-accent"))
            .put("accentHex", "red;background:url(x)")
            .toString()
        val badAccentZip = buildZip(mapOf("pack.json" to badAccent.toByteArray(Charsets.UTF_8)))
        assertTrue(runCatching { pm.importPackZipStream(ByteArrayInputStream(badAccentZip)) }.isFailure)

        // Reject personaHint with HTML/bidi chars
        val badPersona = JSONObject(validPackManifestJson("bad-persona"))
        badPersona.getJSONObject("companion").put("personaHint", "hello <script>alert(1)</script>")
        val badPersonaZip = buildZip(mapOf("pack.json" to badPersona.toString().toByteArray(Charsets.UTF_8)))
        assertTrue(runCatching { pm.importPackZipStream(ByteArrayInputStream(badPersonaZip)) }.isFailure)

        // Reject traversal inside variant overrides map
        val badOverrideLive2d = JSONObject(validLive2dManifestJson("body.png"))
            .put(
                "variants",
                JSONObject().put(
                    "evil",
                    JSONObject().put(
                        "overrides",
                        JSONObject().put("body", JSONObject().put("file", "../../escape.png")),
                    ),
                ),
            )
            .toString()
        val badOverrideZip = buildZip(
            mapOf(
                "pack.json" to validPackManifestJson("bad-override").toByteArray(Charsets.UTF_8),
                "companion/manifest.json" to badOverrideLive2d.toByteArray(Charsets.UTF_8),
            ),
        )
        assertTrue(runCatching { pm.importPackZipStream(ByteArrayInputStream(badOverrideZip)) }.isFailure)

        // Reject data: / javascript: colon schemes in manifest paths
        val badScheme = JSONObject(validPackManifestJson("bad-scheme"))
            .put("wallpapers", JSONObject().put("mobileDay", "data:image/svg+xml,<svg/>"))
            .toString()
        val badSchemeZip = buildZip(mapOf("pack.json" to badScheme.toByteArray(Charsets.UTF_8)))
        assertTrue(runCatching { pm.importPackZipStream(ByteArrayInputStream(badSchemeZip)) }.isFailure)

        // macOS Finder __MACOSX metadata must not consume the 160-file budget
        val entries = LinkedHashMap<String, ByteArray>()
        entries["pack.json"] = validPackManifestJson("mac-budget").toByteArray(Charsets.UTF_8)
        entries["wallpapers/day.webp"] = byteArrayOf(0x52, 0x49, 0x46, 0x46)
        entries["companion/manifest.json"] = validLive2dManifestJson("body.png").toByteArray(Charsets.UTF_8)
        entries["companion/body.png"] = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
        entries["companion/fallback.png"] = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
        for (i in 0 until 95) {
            entries["companion/extra_$i.png"] = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
            entries["__MACOSX/companion/._extra_$i.png"] = byteArrayOf(0, 5, 22, 7)
        }
        val macBudgetSummary = pm.importPackZipStream(ByteArrayInputStream(buildZip(entries)))
        assertEquals("mac-budget", macBudgetSummary.getString("id"))
    }
}
