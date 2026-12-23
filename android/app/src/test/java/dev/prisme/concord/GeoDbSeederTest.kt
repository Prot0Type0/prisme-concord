package dev.prisme.concord

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest
import java.util.Locale

class GeoDbSeederTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun extractsBundledAssetsOfflineAndIsIdempotent() {
        val homeDir = tempFolder.newFolder("concord_home")
        val geoipBytes = ByteArray(2048) { (it % 251).toByte() }
        val geositeBytes = ByteArray(2048) { ((it + 37) % 251).toByte() }
        val asnBytes = ByteArray(2048) { ((it + 91) % 251).toByte() }

        val manifest = buildManifest(
            "geoip.metadb" to geoipBytes,
            "GeoSite.dat" to geositeBytes,
            "ASN.mmdb" to asnBytes,
        )
        val assets = mapOf(
            "geodb/manifest.json" to manifest.toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to geoipBytes,
            "geodb/GeoSite.dat" to geositeBytes,
            "geodb/ASN.mmdb" to asnBytes,
        )

        val firstCount = GeoDbSeeder.seedFromAssetOpener(homeDir) { path ->
            assets[path]?.let { ByteArrayInputStream(it) }
        }
        assertEquals(3, firstCount)
        assertArrayEquals(geoipBytes, File(homeDir, "geoip.metadb").readBytes())
        assertArrayEquals(geositeBytes, File(homeDir, "GeoSite.dat").readBytes())
        assertArrayEquals(asnBytes, File(homeDir, "ASN.mmdb").readBytes())

        // Second run must be a no-op (< 2 ms fast path).
        val secondCount = GeoDbSeeder.seedFromAssetOpener(homeDir) { path ->
            assets[path]?.let { ByteArrayInputStream(it) }
        }
        assertEquals(0, secondCount)
    }

    @Test
    fun refreshesUntouchedBundledCopyOnUpgradeButPreservesUserGeoUpdate() {
        val homeDir = tempFolder.newFolder("concord_upgrade")
        val geoipV1 = ByteArray(2048) { 1 }
        val geositeV1 = ByteArray(2048) { 2 }
        val assetsV1 = mapOf(
            "geodb/manifest.json" to buildManifest(
                "geoip.metadb" to geoipV1,
                "GeoSite.dat" to geositeV1,
            ).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to geoipV1,
            "geodb/GeoSite.dat" to geositeV1,
        )

        assertEquals(2, GeoDbSeeder.seedFromAssetOpener(homeDir) { p -> assetsV1[p]?.let(::ByteArrayInputStream) })

        // Simulate user running `geo.update`, replacing GeoSite.dat with newer data.
        val userUpdatedGeoSite = ByteArray(3072) { 99 }
        File(homeDir, "GeoSite.dat").writeBytes(userUpdatedGeoSite)

        // Simulate APK upgrade shipping v2 bundled databases.
        val geoipV2 = ByteArray(2048) { 11 }
        val geositeV2 = ByteArray(2048) { 22 }
        val assetsV2 = mapOf(
            "geodb/manifest.json" to buildManifest(
                "geoip.metadb" to geoipV2,
                "GeoSite.dat" to geositeV2,
            ).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to geoipV2,
            "geodb/GeoSite.dat" to geositeV2,
        )

        val refreshedCount = GeoDbSeeder.seedFromAssetOpener(homeDir) { p -> assetsV2[p]?.let(::ByteArrayInputStream) }
        assertEquals(1, refreshedCount)
        // Untouched bundled geoip.metadb upgraded cleanly.
        assertArrayEquals(geoipV2, File(homeDir, "geoip.metadb").readBytes())
        // User-updated GeoSite.dat must NOT be clobbered by APK upgrade.
        assertArrayEquals(userUpdatedGeoSite, File(homeDir, "GeoSite.dat").readBytes())
    }

    @Test
    fun detectsRequiredGeoKindsFromProfileYaml() {
        val simpleYaml = """
            mode: rule
            rules:
              - DOMAIN-SUFFIX,example.com,Proxy
              - MATCH,Proxy
        """.trimIndent()
        assertTrue(GeoDbSeeder.detectRequiredKinds(simpleYaml).isEmpty())

        val fullYaml = """
            dns:
              fallback-filter:
                geoip: true
                geoip-code: CN
            rules:
              - GEOSITE,cn,DIRECT
              - GEOIP,CN,DIRECT
              - IP-ASN,13335,Proxy
              - MATCH,Proxy
        """.trimIndent()
        val kinds = GeoDbSeeder.detectRequiredKinds(fullYaml)
        assertTrue(GeoDbSeeder.GeoKind.MMDB in kinds)
        assertTrue(GeoDbSeeder.GeoKind.GEOSITE in kinds)
        assertTrue(GeoDbSeeder.GeoKind.ASN in kinds)

        val geoipOnly = "rules:\n  - GEOIP,CN,DIRECT\n"
        val geoipKinds = GeoDbSeeder.detectRequiredKinds(geoipOnly)
        assertTrue(GeoDbSeeder.GeoKind.MMDB in geoipKinds)
        assertFalse(GeoDbSeeder.GeoKind.GEOSITE in geoipKinds)
        assertFalse(GeoDbSeeder.GeoKind.ASN in geoipKinds)

        // Compound/flow rules like AND,((GEOIP,CN),...) and [GEOSITE,cn,DIRECT]
        val compound = "rules:\n  - AND,((GEOIP,CN),(NOT,((GEOSITE,ads))))\n  - OR,((IP-ASN,13335),(DOMAIN,a.com))\n"
        val compoundKinds = GeoDbSeeder.detectRequiredKinds(compound)
        assertTrue(GeoDbSeeder.GeoKind.MMDB in compoundKinds)
        assertTrue(GeoDbSeeder.GeoKind.GEOSITE in compoundKinds)
        assertTrue(GeoDbSeeder.GeoKind.ASN in compoundKinds)

        // Streaming file scan detects rules beyond 4 MiB without truncation
        val bigProfile = File(tempFolder.newFolder("big_profile"), "large.yaml")
        bigProfile.bufferedWriter(Charsets.UTF_8).use { w ->
            w.write("mode: rule\nproxies:\n")
            repeat(80_000) { idx ->
                w.write("  - { name: p$idx, type: direct, pad: '0123456789abcdef0123456789abcdef' }\n")
            }
            w.write("rules:\n  - AND,((GEOIP,CN),(IP-ASN,13335))\n")
        }
        assertTrue(bigProfile.length() > 4L * 1024L * 1024L)
        val bigKinds = GeoDbSeeder.detectRequiredKinds(bigProfile)
        assertTrue(GeoDbSeeder.GeoKind.MMDB in bigKinds)
        assertTrue(GeoDbSeeder.GeoKind.ASN in bigKinds)
    }

    @Test
    fun rejectsCorruptManifestShaCleansStaleTmpBackfillsPreStateAndValidatesFallbackFormat() {
        val homeDir = tempFolder.newFolder("concord_integrity")
        val staleTmp = File(homeDir, "geoip.metadb.stale.tmp").apply { writeBytes(ByteArray(2048)) }

        val goodBytes = ByteArray(2048) { 7 }
        val corruptBytes = ByteArray(2048) { 9 }
        val manifest = buildManifest("geoip.metadb" to goodBytes)
        val corruptAssets = mapOf(
            "geodb/manifest.json" to manifest.toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to corruptBytes,
        )
        assertEquals(0, GeoDbSeeder.seedFromAssetOpener(homeDir) { p -> corruptAssets[p]?.let(::ByteArrayInputStream) })
        assertFalse("Corrupted asset must not be installed", File(homeDir, "geoip.metadb").exists())
        assertFalse("Stale tmp file must be cleaned up", staleTmp.exists())

        // Pre-state upgrade backfill: existing file matching v1 digest gets tracked and upgrades to v2
        val preDir = tempFolder.newFolder("concord_prestate")
        val v1 = ByteArray(2048) { 3 }
        val v2 = ByteArray(2048) { 4 }
        File(preDir, "geoip.metadb").writeBytes(v1)
        val assetsV1 = mapOf(
            "geodb/manifest.json" to buildManifest("geoip.metadb" to v1).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to v1,
        )
        assertEquals(0, GeoDbSeeder.seedFromAssetOpener(preDir) { p -> assetsV1[p]?.let(::ByteArrayInputStream) })
        assertTrue(File(preDir, ".bundled_geo_state.json").isFile)

        val assetsV2 = mapOf(
            "geodb/manifest.json" to buildManifest("geoip.metadb" to v2).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to v2,
        )
        assertEquals(1, GeoDbSeeder.seedFromAssetOpener(preDir) { p -> assetsV2[p]?.let(::ByteArrayInputStream) })
        assertArrayEquals(v2, File(preDir, "geoip.metadb").readBytes())

        // Fallback validator rejects captive-portal HTML and accepts valid MaxMind trailer
        val htmlFile = File(preDir, "portal.metadb").apply {
            writeText("<!DOCTYPE html><html><body>" + "x".repeat(2048) + "</body></html>", Charsets.UTF_8)
        }
        assertFalse(GeoDbSeeder.isValidGeoDbFile(htmlFile, GeoDbSeeder.GeoKind.MMDB))
        assertFalse(GeoDbSeeder.isValidGeoDbFile(htmlFile, GeoDbSeeder.GeoKind.GEOSITE))

        val validMmdb = File(preDir, "ok.metadb").apply {
            val marker = byteArrayOf(
                0xAB.toByte(), 0xCD.toByte(), 0xEF.toByte(),
                'M'.code.toByte(), 'a'.code.toByte(), 'x'.code.toByte(), 'M'.code.toByte(),
                'i'.code.toByte(), 'n'.code.toByte(), 'd'.code.toByte(), '.'.code.toByte(),
                'c'.code.toByte(), 'o'.code.toByte(), 'm'.code.toByte(),
            )
            writeBytes(ByteArray(2048) { 0x11 } + marker)
        }
        assertTrue(GeoDbSeeder.isValidGeoDbFile(validMmdb, GeoDbSeeder.GeoKind.MMDB))
    }

    private fun buildManifest(vararg entries: Pair<String, ByteArray>): String {
        val filesObj = JSONObject()
        for ((name, bytes) in entries) {
            filesObj.put(
                name,
                JSONObject()
                    .put("size", bytes.size)
                    .put("sha256", sha256Hex(bytes)),
            )
        }
        return JSONObject().put("schemaVersion", 1).put("files", filesObj).toString()
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            sb.append(String.format(Locale.US, "%02x", b.toInt() and 0xFF))
        }
        return sb.toString()
    }
}
