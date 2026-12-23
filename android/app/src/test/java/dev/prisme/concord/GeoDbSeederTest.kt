package dev.prisme.concord

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.HandshakeCompletedListener
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

class GeoDbSeederTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private val maxMindMarker = byteArrayOf(
        0xAB.toByte(), 0xCD.toByte(), 0xEF.toByte(),
        'M'.code.toByte(), 'a'.code.toByte(), 'x'.code.toByte(), 'M'.code.toByte(),
        'i'.code.toByte(), 'n'.code.toByte(), 'd'.code.toByte(), '.'.code.toByte(),
        'c'.code.toByte(), 'o'.code.toByte(), 'm'.code.toByte(),
    )

    private fun buildTestMmdbBytes(seed: Int, bodySize: Int = 2048): ByteArray {
        val body = ByteArray(bodySize) { idx -> ((idx + seed) % 251).toByte() }
        return body + maxMindMarker
    }

    private fun encodeVarint(value: Int): ByteArray {
        val out = ByteArrayOutputStream()
        var v = value
        while ((v and 0x7F.inv()) != 0) {
            out.write((v and 0x7F) or 0x80)
            v = v ushr 7
        }
        out.write(v)
        return out.toByteArray()
    }

    private fun buildTestGeoSiteBytes(
        code: String = "cn",
        seed: Int = 1,
        domainPayloadSize: Int = 2048,
    ): ByteArray {
        val codeBytes = code.toByteArray(Charsets.UTF_8)
        val domainBytes = ByteArray(domainPayloadSize) { idx ->
            ('a'.code + ((idx + seed) % 26)).toByte()
        }
        // Domain message: field 2 (value string) -> tag 0x12 + varint + domainBytes
        val domainMsg = ByteArrayOutputStream().apply {
            write(0x12)
            write(encodeVarint(domainBytes.size))
            write(domainBytes)
        }.toByteArray()

        // GeoSite entry: field 1 (country_code) + field 2 (domain)
        val entryBody = ByteArrayOutputStream().apply {
            write(0x0A)
            write(encodeVarint(codeBytes.size))
            write(codeBytes)
            write(0x12)
            write(encodeVarint(domainMsg.size))
            write(domainMsg)
        }.toByteArray()

        // GeoSiteList: field 1 (repeated GeoSite entry) -> tag 0x0A + varint + entryBody
        return ByteArrayOutputStream().apply {
            write(0x0A)
            write(encodeVarint(entryBody.size))
            write(entryBody)
        }.toByteArray()
    }

    @Test
    fun extractsBundledAssetsOfflineAndIsIdempotent() {
        val homeDir = tempFolder.newFolder("concord_home")
        val geoipBytes = buildTestMmdbBytes(seed = 1)
        val geositeBytes = buildTestGeoSiteBytes(code = "cn", seed = 37)
        val asnBytes = buildTestMmdbBytes(seed = 91)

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
        val geoipV1 = buildTestMmdbBytes(seed = 1)
        val geositeV1 = buildTestGeoSiteBytes(code = "cn", seed = 2)
        val assetsV1 = mapOf(
            "geodb/manifest.json" to buildManifest(
                "geoip.metadb" to geoipV1,
                "GeoSite.dat" to geositeV1,
            ).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to geoipV1,
            "geodb/GeoSite.dat" to geositeV1,
        )

        assertEquals(2, GeoDbSeeder.seedFromAssetOpener(homeDir) { p -> assetsV1[p]?.let(::ByteArrayInputStream) })

        // Simulate user running `geo.update`, replacing GeoSite.dat with newer valid data.
        val userUpdatedGeoSite = buildTestGeoSiteBytes(code = "geolocation-!cn", seed = 99, domainPayloadSize = 3072)
        File(homeDir, "GeoSite.dat").writeBytes(userUpdatedGeoSite)

        // Simulate APK upgrade shipping v2 bundled databases (without newer timestamp than user's file).
        val geoipV2 = buildTestMmdbBytes(seed = 11)
        val geositeV2 = buildTestGeoSiteBytes(code = "cn", seed = 22)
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
        // User-updated GeoSite.dat must NOT be clobbered when fresher than APK.
        assertArrayEquals(userUpdatedGeoSite, File(homeDir, "GeoSite.dat").readBytes())
    }

    @Test
    fun healsCorruptFilesRefreshesStaleGeoUpdateAfterNewerApkAndUpdatesPreStateMismatch() {
        val homeDir = tempFolder.newFolder("concord_heal_and_timestamp")
        val geoipV1 = buildTestMmdbBytes(seed = 10)
        val geositeV1 = buildTestGeoSiteBytes(code = "cn", seed = 20)
        val assetsV1 = mapOf(
            "geodb/manifest.json" to buildManifest(
                "geoip.metadb" to geoipV1,
                "GeoSite.dat" to geositeV1,
            ).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to geoipV1,
            "geodb/GeoSite.dat" to geositeV1,
        )
        assertEquals(2, GeoDbSeeder.seedFromAssetOpener(homeDir, apkUpdateTimeMs = 1_000_000L) { p ->
            assetsV1[p]?.let(::ByteArrayInputStream)
        })

        // 1. Corrupt > 1 KiB files on disk (e.g. partial crash write / HTML error) must unconditionally self-heal.
        File(homeDir, "geoip.metadb").writeBytes(ByteArray(2048) { 0x42 })
        File(homeDir, "GeoSite.dat").writeText("502 Bad Gateway\n" + "x".repeat(2048), Charsets.UTF_8)
        // Also plant a corrupt Country.mmdb alias which sorts before geoip.metadb in Rust GeoStore!
        val corruptAlias = File(homeDir, "Country.mmdb").apply { writeBytes(ByteArray(2048) { 0x13 }) }

        val healedCount = GeoDbSeeder.seedFromAssetOpener(homeDir, apkUpdateTimeMs = 1_000_000L) { p ->
            assetsV1[p]?.let(::ByteArrayInputStream)
        }
        assertEquals(2, healedCount)
        assertArrayEquals(geoipV1, File(homeDir, "geoip.metadb").readBytes())
        assertArrayEquals(geositeV1, File(homeDir, "GeoSite.dat").readBytes())
        assertFalse("Corrupt Country.mmdb alias must be removed", corruptAlias.exists())

        // 2. Old manual `geo.update` (t = 1_500_000) MUST be refreshed when a newer APK (t = 2_000_000) arrives.
        val oldUserGeoSite = buildTestGeoSiteBytes(code = "cn", seed = 55, domainPayloadSize = 2500)
        val geoSiteFile = File(homeDir, "GeoSite.dat").apply {
            writeBytes(oldUserGeoSite)
            setLastModified(1_500_000L)
        }
        val geoipV2 = buildTestMmdbBytes(seed = 30)
        val geositeV2 = buildTestGeoSiteBytes(code = "cn", seed = 40)
        val assetsV2 = mapOf(
            "geodb/manifest.json" to buildManifest(
                "geoip.metadb" to geoipV2,
                "GeoSite.dat" to geositeV2,
                generatedAtMs = 2_000_000L,
            ).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to geoipV2,
            "geodb/GeoSite.dat" to geositeV2,
        )
        val upgradedCount = GeoDbSeeder.seedFromAssetOpener(homeDir, apkUpdateTimeMs = 2_000_000L) { p ->
            assetsV2[p]?.let(::ByteArrayInputStream)
        }
        assertEquals(2, upgradedCount)
        assertArrayEquals(geositeV2, geoSiteFile.readBytes())

        // 3. Fresher `geo.update` (t = 3_000_000 > APK 2_000_000) MUST still be preserved!
        val fresherUserGeoSite = buildTestGeoSiteBytes(code = "cn", seed = 77, domainPayloadSize = 2600)
        geoSiteFile.writeBytes(fresherUserGeoSite)
        geoSiteFile.setLastModified(3_000_000L)
        assertEquals(0, GeoDbSeeder.seedFromAssetOpener(homeDir, apkUpdateTimeMs = 2_000_000L) { p ->
            assetsV2[p]?.let(::ByteArrayInputStream)
        })
        assertArrayEquals(fresherUserGeoSite, geoSiteFile.readBytes())

        // 4. Pre-state directory where existing valid file differs from bundledSha refreshes and writes state.
        val preMismatchDir = tempFolder.newFolder("concord_prestate_mismatch")
        File(preMismatchDir, "geoip.metadb").writeBytes(geoipV1)
        assertEquals(2, GeoDbSeeder.seedFromAssetOpener(preMismatchDir) { p ->
            assetsV2[p]?.let(::ByteArrayInputStream)
        })
        assertArrayEquals(geoipV2, File(preMismatchDir, "geoip.metadb").readBytes())
        assertArrayEquals(geositeV2, File(preMismatchDir, "GeoSite.dat").readBytes())
        assertTrue(File(preMismatchDir, ".bundled_geo_state.json").isFile)
    }

    @Test
    fun detectsRequiredGeoKindsIncludingRuleProviders() {
        val simpleYaml = """
            mode: rule
            rules:
              - DOMAIN-SUFFIX,example.com,Proxy
              - MATCH,Proxy
        """.trimIndent()
        assertTrue(GeoDbSeeder.detectRequiredKinds(simpleYaml).isEmpty())

        // Commented-out rule-providers must not trigger false positive.
        val commentedProviders = """
            mode: rule
            # rule-providers:
            rules:
              - DOMAIN,example.com,Proxy
        """.trimIndent()
        assertTrue(GeoDbSeeder.detectRequiredKinds(commentedProviders).isEmpty())

        // Active rule-providers section pre-seeds MMDB and GEOSITE.
        val ruleProvidersYaml = """
            mode: rule
            rule-providers:
              reject:
                type: http
                behavior: domain
                url: https://example.com/reject.yaml
            rules:
              - RULE-SET,reject,REJECT
              - MATCH,Proxy
        """.trimIndent()
        val rpKinds = GeoDbSeeder.detectRequiredKinds(ruleProvidersYaml)
        assertTrue(GeoDbSeeder.GeoKind.MMDB in rpKinds)
        assertTrue(GeoDbSeeder.GeoKind.GEOSITE in rpKinds)
        assertFalse(GeoDbSeeder.GeoKind.ASN in rpKinds)

        val rpFile = File(tempFolder.newFolder("rp_profile"), "rp.yaml").apply {
            writeText(ruleProvidersYaml, Charsets.UTF_8)
        }
        assertEquals(setOf(GeoDbSeeder.GeoKind.MMDB, GeoDbSeeder.GeoKind.GEOSITE), GeoDbSeeder.detectRequiredKinds(rpFile))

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
    fun isolatesRustHomeDirTmpFilesCleansOnlyAgedGeoSeedOrphansAndValidatesGeoSiteProtobuf() {
        val homeDir = tempFolder.newFolder("concord_tmp_isolation")
        val now = System.currentTimeMillis()

        // Rust HomeDir atomic write temp files (even aged ones) MUST NEVER be touched!
        val rustAtomicTmp1 = File(homeDir, ".geoip.metadb.4321.1a2b3c.tmp").apply {
            writeBytes(ByteArray(2048) { 1 })
            setLastModified(now - 60L * 60L * 1000L)
        }
        val rustAtomicTmp2 = File(homeDir, "cache.db.tmp").apply {
            writeBytes(ByteArray(2048) { 2 })
            setLastModified(now - 60L * 60L * 1000L)
        }
        // In-flight (< 5 min old) .prisme_geoseed_ temp file MUST NOT be deleted!
        val freshGeoSeedTmp = File(homeDir, "${GeoDbSeeder.TEMP_FILE_PREFIX}GeoSite.dat_inflight.tmp").apply {
            writeBytes(ByteArray(2048) { 3 })
            setLastModified(now - 30_000L)
        }
        // Aged (>= 5 min old) .prisme_geoseed_ orphan MUST be cleaned up!
        val agedGeoSeedTmp = File(homeDir, "${GeoDbSeeder.TEMP_FILE_PREFIX}geoip.metadb_orphan.tmp").apply {
            writeBytes(ByteArray(2048) { 4 })
            setLastModified(now - GeoDbSeeder.STALE_TMP_MAX_AGE_MS - 10_000L)
        }

        val goodBytes = buildTestMmdbBytes(seed = 7)
        val corruptBytes = buildTestMmdbBytes(seed = 9)
        val manifest = buildManifest("geoip.metadb" to goodBytes)
        val corruptAssets = mapOf(
            "geodb/manifest.json" to manifest.toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to corruptBytes,
        )
        assertEquals(0, GeoDbSeeder.seedFromAssetOpener(homeDir) { p -> corruptAssets[p]?.let(::ByteArrayInputStream) })
        assertFalse("Corrupted SHA asset must not be installed", File(homeDir, "geoip.metadb").exists())
        assertTrue("Rust HomeDir .tmp file 1 must NEVER be deleted", rustAtomicTmp1.exists())
        assertTrue("Rust HomeDir .tmp file 2 must NEVER be deleted", rustAtomicTmp2.exists())
        assertTrue("In-flight <5m .prisme_geoseed_ tmp file must be preserved", freshGeoSeedTmp.exists())
        assertFalse("Aged >=5m .prisme_geoseed_ orphan must be cleaned up", agedGeoSeedTmp.exists())

        // Pre-state upgrade backfill: existing file matching v1 digest gets tracked and upgrades to v2
        val preDir = tempFolder.newFolder("concord_prestate")
        val v1 = buildTestMmdbBytes(seed = 3)
        val v2 = buildTestMmdbBytes(seed = 4)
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

        // Validator checks: HTML, leading-newline plain text (0x0A!), all-newlines, truncated varint, and valid GeoSite/MMDB
        val htmlFile = File(preDir, "portal.metadb").apply {
            writeText("<!DOCTYPE html><html><body>" + "x".repeat(2048) + "</body></html>", Charsets.UTF_8)
        }
        assertFalse(GeoDbSeeder.isValidGeoDbFile(htmlFile, GeoDbSeeder.GeoKind.MMDB))
        assertFalse(GeoDbSeeder.isValidGeoDbFile(htmlFile, GeoDbSeeder.GeoKind.GEOSITE))

        val leadingLfPlainText = File(preDir, "newline_err.dat").apply {
            writeText("\n502 Bad Gateway upstream truncated " + "x".repeat(2048), Charsets.UTF_8)
        }
        assertFalse(
            "Plain-text error starting with LF (0x0A) must be rejected by GeoSite Protobuf check",
            GeoDbSeeder.isValidGeoDbFile(leadingLfPlainText, GeoDbSeeder.GeoKind.GEOSITE),
        )

        val allNewlines = File(preDir, "all_lf.dat").apply {
            writeBytes(ByteArray(2048) { 0x0A })
        }
        assertFalse(GeoDbSeeder.isValidGeoDbFile(allNewlines, GeoDbSeeder.GeoKind.GEOSITE))

        val truncatedGeoSite = File(preDir, "truncated_geosite.dat").apply {
            val full = buildTestGeoSiteBytes(code = "cn", domainPayloadSize = 4096)
            // Cut off half of the first length-delimited GeoSite entry (> 1024 B but < declared varint length)
            writeBytes(full.copyOf(1800))
        }
        assertFalse(
            "Truncated GeoSite.dat whose varint entry length exceeds file size must be rejected",
            GeoDbSeeder.isValidGeoDbFile(truncatedGeoSite, GeoDbSeeder.GeoKind.GEOSITE),
        )

        val overlongVarintGeoSite = File(preDir, "overlong.dat").apply {
            writeBytes(byteArrayOf(0x0A, 0x80.toByte(), 0x00, 0x0A, 0x02, 'c'.code.toByte(), 'n'.code.toByte()) + ByteArray(2048))
        }
        assertFalse(GeoDbSeeder.isValidGeoDbFile(overlongVarintGeoSite, GeoDbSeeder.GeoKind.GEOSITE))

        val validGeoSite = File(preDir, "valid_geosite.dat").apply {
            writeBytes(buildTestGeoSiteBytes(code = "cn", domainPayloadSize = 2048))
        }
        assertTrue(GeoDbSeeder.isValidGeoDbFile(validGeoSite, GeoDbSeeder.GeoKind.GEOSITE))

        val validMmdb = File(preDir, "ok.metadb").apply {
            writeBytes(buildTestMmdbBytes(seed = 17))
        }
        assertTrue(GeoDbSeeder.isValidGeoDbFile(validMmdb, GeoDbSeeder.GeoKind.MMDB))

        // GeoDB mirror redirect SSRF validation blocks non-HTTPS, private IPs, and IPv6 %25 Zone IDs
        for (badMirror in listOf(
            "http://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
            "https://127.0.0.1/geoip.metadb",
            "https://192.168.1.1/geoip.metadb",
            "https://169.254.169.254/geoip.metadb",
            "https://[::1%250]/geoip.metadb",
            "https://[2001:db8::1]/geoip.metadb",
            "https://@fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
        )) {
            val rejected = runCatching { GeoDbSeeder.validateAndResolveGeoMirrorUrl(URL(badMirror)) }.isFailure
            assertTrue("GeoDB mirror SSRF check must reject $badMirror", rejected)
        }
    }

    @Test
    fun acceptsGeoSiteWith123ByteFirstEntry0x7bWhileRejectingLeadingNewlineJsonErrors() {
        val dir = tempFolder.newFolder("geosite_0x7b_test")

        // Construct a valid GeoSite.dat whose 1st GeoSiteEntry is strictly 123 bytes (0x7B == '{'):
        // entry1 = [0x0A, 0x02, 'c', 'n'] (4 B) + [0x12, 0x75] (2 B) + [0x12, 0x73, <115 B>] (117 B) = 123 B!
        val entry1 = buildTestGeoSiteBytes(code = "cn", seed = 5, domainPayloadSize = 115)
        val entry2 = buildTestGeoSiteBytes(code = "geolocation-!cn", seed = 9, domainPayloadSize = 1400)
        val combined0x7bGeoSite = entry1 + entry2
        assertEquals(0x0A.toByte(), combined0x7bGeoSite[0])
        assertEquals('{'.code.toByte(), combined0x7bGeoSite[1]) // 0x7B == 123 == '{'
        assertEquals(0x0A.toByte(), combined0x7bGeoSite[2])

        val valid123EntryFile = File(dir, "GeoSite_123B.dat").apply {
            writeBytes(combined0x7bGeoSite)
        }
        assertTrue(
            "Valid GeoSite.dat with 123-byte (0x7B='{') first entry must NOT be rejected as JSON",
            GeoDbSeeder.isValidGeoDbFile(valid123EntryFile, GeoDbSeeder.GeoKind.GEOSITE),
        )

        // Meanwhile, JSON error payloads starting with '\n{' (0x0A, 0x7B, ...) MUST be rejected!
        for ((idx, jsonErrPayload) in listOf(
            "\n{\"error\":1,\"detail\":\"${"x".repeat(1500)}\"}",
            "\n{\n\"error\":1,\"detail\":\"${"x".repeat(1500)}\"}",
            "\n{\r\n  \"status\": 502, \"msg\": \"${"x".repeat(1500)}\"\r\n}",
        ).withIndex()) {
            val badJsonFile = File(dir, "bad_json_$idx.dat").apply {
                writeText(jsonErrPayload, Charsets.UTF_8)
            }
            assertFalse(
                "Leading-LF JSON error payload #$idx must be rejected",
                GeoDbSeeder.isValidGeoDbFile(badJsonFile, GeoDbSeeder.GeoKind.GEOSITE),
            )
        }
    }

    @Test
    fun purgesCorruptAliasesOnWarmBootFastPathAndEnforcesFailClosedMirrorProxy() {
        val homeDir = tempFolder.newFolder("warm_boot_alias_and_proxy")
        val geoipBytes = buildTestMmdbBytes(seed = 42)
        val assets = mapOf(
            "geodb/manifest.json" to buildManifest("geoip.metadb" to geoipBytes).toByteArray(Charsets.UTF_8),
            "geodb/geoip.metadb" to geoipBytes,
        )
        assertEquals(1, GeoDbSeeder.seedFromAssetOpener(homeDir) { p -> assets[p]?.let(::ByteArrayInputStream) })

        // Plant corrupt Country.mmdb and geoip.db while canonical geoip.metadb remains untouched & valid.
        val corruptCountry = File(homeDir, "Country.mmdb").apply {
            writeBytes(ByteArray(2048) { 0x55 })
        }
        val corruptGeoIpDb = File(homeDir, "geoip.db").apply {
            writeText("<html>502 Bad Gateway</html>" + "x".repeat(2048), Charsets.UTF_8)
        }

        // Warm-boot fast path returns 0 extracted files, yet MUST clean up corrupt aliases!
        val warmBootExtracted = GeoDbSeeder.seedFromAssetOpener(homeDir) { p ->
            assets[p]?.let(::ByteArrayInputStream)
        }
        assertEquals(0, warmBootExtracted)
        assertArrayEquals(geoipBytes, File(homeDir, "geoip.metadb").readBytes())
        assertFalse("Corrupt Country.mmdb must be removed on warm-boot fast path", corruptCountry.exists())
        assertFalse("Corrupt geoip.db must be removed on warm-boot fast path", corruptGeoIpDb.exists())

        // Fail-Closed mirror proxy behavior: zero DNS calls and immediate IOException when proxy unavailable or dead.
        val dnsCalls = AtomicInteger(0)
        val prevResolver = AiCompanionClient.dnsResolver
        AiCompanionClient.dnsResolver = { host ->
            dnsCalls.incrementAndGet()
            throw AssertionError("OS DNS must not be called under Fail-Closed or usingProxy=true: $host")
        }
        try {
            // usingProxy = true validates literal SSRF rules only without calling OS DNS.
            val proxiedAddrs = GeoDbSeeder.validateAndResolveGeoMirrorUrl(
                URL("https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb"),
                usingProxy = true,
            )
            assertTrue(proxiedAddrs.isEmpty())

            val targetFile = File(homeDir, "missing_asn.mmdb")
            val portZeroErr = runCatching {
                runBlocking {
                    GeoDbSeeder.downloadFromMirrors(
                        kind = GeoDbSeeder.GeoKind.ASN,
                        target = targetFile,
                        mirrors = GeoDbSeeder.GeoKind.ASN.mirrors,
                        localHttpProxyPort = 0,
                        failClosedWhenProxyUnavailable = true,
                    )
                }
            }.exceptionOrNull()
            assertTrue("Expected IOException when proxy port is 0 under Fail-Closed, got $portZeroErr", portZeroErr is IOException)

            val closedPort = ServerSocket(0).use { it.localPort }
            val deadProxyErr = runCatching {
                runBlocking {
                    GeoDbSeeder.downloadFromMirrors(
                        kind = GeoDbSeeder.GeoKind.ASN,
                        target = targetFile,
                        mirrors = GeoDbSeeder.GeoKind.ASN.mirrors,
                        localHttpProxyPort = closedPort,
                        failClosedWhenProxyUnavailable = true,
                    )
                }
            }.exceptionOrNull()
            assertTrue("Expected IOException when local proxy refuses connection under Fail-Closed, got $deadProxyErr", deadProxyErr is IOException)
            assertFalse("Target file must not exist after Fail-Closed abort", targetFile.exists())
            assertEquals(0, dnsCalls.get())
        } finally {
            AiCompanionClient.dnsResolver = prevResolver
        }
    }

    private fun buildManifest(
        vararg entries: Pair<String, ByteArray>,
        generatedAtMs: Long = 0L,
    ): String {
        val filesObj = JSONObject()
        for ((name, bytes) in entries) {
            filesObj.put(
                name,
                JSONObject()
                    .put("size", bytes.size)
                    .put("sha256", sha256Hex(bytes)),
            )
        }
        val root = JSONObject().put("schemaVersion", 1).put("files", filesObj)
        if (generatedAtMs > 0L) {
            root.put("generatedAtMs", generatedAtMs)
        }
        return root.toString()
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            sb.append(String.format(Locale.US, "%02x", b.toInt() and 0xFF))
        }
        return sb.toString()
    }

    @Test
    fun resolvesProxyLazilyOnlyWhenGeoDbMissingAndDownloadsViaAuthenticatedConnectProxy() {
        val homeDir = tempFolder.newFolder("lazy_proxy_geodb")
        val profileDir = tempFolder.newFolder("lazy_proxy_profile")
        val profileFile = File(profileDir, "test.yaml").apply {
            writeText("mode: rule\nrules:\n  - GEOIP,CN,DIRECT\n  - IP-ASN,13335,Proxy\n", Charsets.UTF_8)
        }

        // Seed both required DBs upfront -> proxyResolver must NOT be invoked!
        val geoipBytes = buildTestMmdbBytes(seed = 101)
        val asnBytes = buildTestMmdbBytes(seed = 202)
        File(homeDir, "geoip.metadb").writeBytes(geoipBytes)
        File(homeDir, "ASN.mmdb").writeBytes(asnBytes)

        val resolverCalls = AtomicInteger(0)
        runBlocking {
            GeoDbSeeder.ensureMissingGeoDatabasesInDir(
                homeDir = homeDir,
                profileFile = profileFile,
                failClosedWhenProxyUnavailable = true,
                proxyResolver = {
                    resolverCalls.incrementAndGet()
                    LocalProxyEndpoint(port = 0, basicAuthHeader = null)
                },
            )
        }
        assertEquals("proxyResolver must NOT be called when all required GeoDBs are already seeded", 0, resolverCalls.get())

        // Remove ASN.mmdb -> proxyResolver MUST be called once, and fail-closed if port == 0!
        assertTrue(File(homeDir, "ASN.mmdb").delete())
        val missingErr = runCatching {
            runBlocking {
                GeoDbSeeder.ensureMissingGeoDatabasesInDir(
                    homeDir = homeDir,
                    profileFile = profileFile,
                    failClosedWhenProxyUnavailable = true,
                    proxyResolver = {
                        resolverCalls.incrementAndGet()
                        LocalProxyEndpoint(port = 0, basicAuthHeader = null)
                    },
                )
            }
        }.exceptionOrNull()
        assertEquals("proxyResolver must be called once when ASN.mmdb is missing", 1, resolverCalls.get())
        assertTrue("Expected IOException when lazy proxy returns port 0 under Fail-Closed, got $missingErr", missingErr is IOException)

        // Now verify downloadFromMirrors succeeds over a mock authenticated 127.0.0.1 CONNECT proxy (407 without auth).
        val expectedAuth = VpnIpcServer.formatBasicProxyAuthHeader("prisme_host", "geo_secret_77")
        val innerHeads = CopyOnWriteArrayList<String>()
        val dnsCalls = AtomicInteger(0)

        val passthroughSslFactory = object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
            override fun createSocket(): Socket = throw UnsupportedOperationException()
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
                object : SSLSocket() {
                    private var params = SSLParameters()
                    override fun getInputStream(): InputStream = s.getInputStream()
                    override fun getOutputStream(): OutputStream = s.getOutputStream()
                    override fun close() = s.close()
                    override fun isClosed(): Boolean = s.isClosed
                    override fun setSoTimeout(timeout: Int) { s.soTimeout = timeout }
                    override fun getSupportedCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun getEnabledCipherSuites(): Array<String> = arrayOf("TLS_AES_128_GCM_SHA256")
                    override fun setEnabledCipherSuites(suites: Array<String>) {}
                    override fun getSupportedProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun getEnabledProtocols(): Array<String> = arrayOf("TLSv1.3")
                    override fun setEnabledProtocols(protocols: Array<String>) {}
                    override fun getSession(): SSLSession = java.lang.reflect.Proxy.newProxyInstance(
                        SSLSession::class.java.classLoader,
                        arrayOf(SSLSession::class.java),
                    ) { _, m, _ -> if (m.name == "isValid") true else null } as SSLSession
                    override fun addHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun removeHandshakeCompletedListener(listener: HandshakeCompletedListener?) {}
                    override fun startHandshake() {}
                    override fun setUseClientMode(mode: Boolean) {}
                    override fun getUseClientMode(): Boolean = true
                    override fun setNeedClientAuth(need: Boolean) {}
                    override fun getNeedClientAuth(): Boolean = false
                    override fun setWantClientAuth(want: Boolean) {}
                    override fun getWantClientAuth(): Boolean = false
                    override fun setEnableSessionCreation(flag: Boolean) {}
                    override fun getEnableSessionCreation(): Boolean = true
                    override fun getSSLParameters(): SSLParameters = params
                    override fun setSSLParameters(p: SSLParameters?) { if (p != null) params = p }
                }
            override fun createSocket(host: String, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(host: InetAddress, port: Int): Socket = throw UnsupportedOperationException()
            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = throw UnsupportedOperationException()
        }

        fun readHead(input: InputStream): String {
            val out = ByteArrayOutputStream()
            var state = 0
            while (true) {
                val b = input.read()
                if (b < 0) break
                out.write(b)
                state = when (state) {
                    0 -> if (b == '\r'.code) 1 else 0
                    1 -> if (b == '\n'.code) 2 else if (b == '\r'.code) 1 else 0
                    2 -> if (b == '\r'.code) 3 else 0
                    3 -> if (b == '\n'.code) return String(out.toByteArray(), Charsets.ISO_8859_1) else if (b == '\r'.code) 1 else 0
                    else -> 0
                }
            }
            return String(out.toByteArray(), Charsets.ISO_8859_1)
        }

        val prevDns = AiCompanionClient.dnsResolver
        val prevSsl = AiCompanionClient.tunneledSslSocketFactoryProvider
        val prevVerifier = AiCompanionClient.tunneledHostnameVerifier
        AiCompanionClient.dnsResolver = { host ->
            dnsCalls.incrementAndGet()
            throw AssertionError("OS DNS must not run during proxied GeoDB download: $host")
        }
        AiCompanionClient.tunneledSslSocketFactoryProvider = { passthroughSslFactory }
        AiCompanionClient.tunneledHostnameVerifier = HostnameVerifier { _, _ -> true }

        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val proxyPort = server.localPort
        val worker = Thread {
            while (!server.isClosed) {
                val client = try { server.accept() } catch (_: Throwable) { break }
                Thread {
                    client.use { sock ->
                        runCatching {
                            val input = sock.getInputStream()
                            val output = sock.getOutputStream()
                            val connectHead = readHead(input)
                            val auth = connectHead.split("\r\n")
                                .firstOrNull { it.startsWith("Proxy-Authorization:", ignoreCase = true) }
                                ?.substringAfter(':')
                                ?.trim()
                            if (auth != expectedAuth) {
                                output.write(
                                    ("HTTP/1.1 407 Proxy Authentication Required\r\n" +
                                        "Proxy-Authenticate: Basic\r\n" +
                                        "Content-Length: 0\r\n\r\n").toByteArray(Charsets.ISO_8859_1),
                                )
                                output.flush()
                                return@runCatching
                            }
                            output.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                            output.flush()
                            val inner = readHead(input)
                            innerHeads.add(inner)
                            output.write(
                                ("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: ${asnBytes.size}\r\nConnection: close\r\n\r\n")
                                    .toByteArray(Charsets.ISO_8859_1),
                            )
                            output.write(asnBytes)
                            output.flush()
                        }
                    }
                }.apply { isDaemon = true; start() }
            }
        }.apply { isDaemon = true; start() }

        try {
            val targetFile = File(homeDir, "ASN.mmdb")
            runBlocking {
                GeoDbSeeder.downloadFromMirrors(
                    kind = GeoDbSeeder.GeoKind.ASN,
                    target = targetFile,
                    mirrors = listOf("https://fastly.jsdelivr.invalid/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb"),
                    localHttpProxyPort = proxyPort,
                    failClosedWhenProxyUnavailable = true,
                    localProxyBasicAuth = expectedAuth,
                )
            }
            assertTrue("ASN.mmdb should be downloaded via authenticated CONNECT proxy", targetFile.isFile)
            assertArrayEquals(asnBytes, targetFile.readBytes())
            assertEquals(1, innerHeads.size)
            assertFalse(innerHeads[0].contains("Proxy-Authorization", ignoreCase = true))
            assertTrue(innerHeads[0].contains("Host: fastly.jsdelivr.invalid"))
            assertEquals(0, dnsCalls.get())
        } finally {
            AiCompanionClient.dnsResolver = prevDns
            AiCompanionClient.tunneledSslSocketFactoryProvider = prevSsl
            AiCompanionClient.tunneledHostnameVerifier = prevVerifier
            runCatching { server.close() }
            worker.interrupt()
        }
    }
}
