package dev.prisme.concord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigInteger
import java.net.InetAddress

class LanComplementRoutesTest {

    private data class Range(val start: Long, val end: Long) : Comparable<Range> {
        override fun compareTo(other: Range): Int = start.compareTo(other.start)
    }

    private fun parseIpv4(ip: String): Long {
        val parts = ip.split('.')
        require(parts.size == 4) { "Invalid IPv4: $ip" }
        var acc = 0L
        for (p in parts) {
            val octet = p.toLong()
            require(octet in 0L..255L) { "Invalid octet in $ip" }
            acc = (acc shl 8) or octet
        }
        return acc
    }

    private fun cidrToRange(ip: String, prefix: Int): Range {
        require(prefix in 0..32) { "Invalid prefix: $prefix" }
        val base = parseIpv4(ip)
        val mask = if (prefix == 0) 0L else (0xFFFF_FFFFL shl (32 - prefix)) and 0xFFFF_FFFFL
        assertEquals("CIDR $ip/$prefix must be aligned to network boundary", base and mask, base)
        val size = 1L shl (32 - prefix)
        return Range(base, base + size - 1L)
    }

    private fun containsIp(cidrs: List<Pair<String, Int>>, ip: String): Boolean {
        val target = parseIpv4(ip)
        return cidrs.any { (net, prefix) ->
            val r = cidrToRange(net, prefix)
            target in r.start..r.end
        }
    }

    @Test
    fun api26To32ComplementRoutesAreExactPartitionOfIpv4Space() {
        val excluded = PrismeVpnService.LAN_EXCLUDE_CIDRS_V4
        val included = PrismeVpnService.LAN_BYPASS_COMPLEMENT_ROUTES_V4

        assertEquals(66, included.size)

        val allRanges = (excluded + included).map { (ip, prefix) -> cidrToRange(ip, prefix) }.sorted()

        // Must cover 0.0.0.0 .. 255.255.255.255 with zero gaps and zero overlaps.
        assertEquals(0L, allRanges.first().start)
        var cursor = -1L
        var totalCovered = 0L
        for (range in allRanges) {
            assertEquals("Gap or overlap detected at ${range.start}", cursor + 1L, range.start)
            totalCovered += (range.end - range.start + 1L)
            cursor = range.end
        }
        assertEquals(0xFFFF_FFFFL, cursor)
        assertEquals(1L shl 32, totalCovered)
    }

    @Test
    fun preservesTunDnsFakeIpAndPublicWhileExcludingLanBlocks() {
        val included = PrismeVpnService.LAN_BYPASS_COMPLEMENT_ROUTES_V4
        val excluded = PrismeVpnService.LAN_EXCLUDE_CIDRS_V4

        // Critical VPN-internal & public addresses must remain routed through TUN.
        for (mustRoute in listOf("172.19.0.1", "172.19.0.2", "198.18.0.1", "198.19.255.254", "1.1.1.1", "8.8.8.8")) {
            assertTrue("$mustRoute must be in complement routes", containsIp(included, mustRoute))
            assertFalse("$mustRoute must not be excluded", containsIp(excluded, mustRoute))
        }

        // LAN / loopback / link-local / CGNAT / multicast must stay excluded.
        for (mustBypass in listOf("10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "172.18.0.1", "172.20.0.1", "192.168.1.1", "224.0.0.251")) {
            assertTrue("$mustBypass must be excluded", containsIp(excluded, mustBypass))
            assertFalse("$mustBypass must not be in complement routes", containsIp(included, mustBypass))
        }

        // IPv6 exclusion list (Tailscale disabled) includes ULA fc00::/7, link-local fe80::/10, multicast ff00::/8.
        val v6Off = PrismeVpnService.lanExcludeCidrsV6(tailscaleEnabled = false)
        assertTrue(v6Off.contains("fc00::" to 7))
        assertTrue(v6Off.contains("fe80::" to 10))
        assertTrue(v6Off.contains("ff00::" to 8))
    }

    @Test
    fun tailscaleEnabledKeepsCgnatIpv4AndTailscaleIpv6InsideTunWithExactPartitions() {
        // 1) IPv4 exact partition with Tailscale enabled (65 complement routes + 12 excluded CIDRs)
        val excludedTs = PrismeVpnService.lanExcludeCidrsV4(tailscaleEnabled = true)
        val includedTs = PrismeVpnService.lanComplementRoutesV4(tailscaleEnabled = true)

        assertEquals(65, includedTs.size)
        assertFalse(excludedTs.contains("100.64.0.0" to 10))

        val allRanges = (excludedTs + includedTs).map { (ip, prefix) -> cidrToRange(ip, prefix) }.sorted()
        assertEquals(0L, allRanges.first().start)
        var cursor = -1L
        var totalCovered = 0L
        for (range in allRanges) {
            assertEquals("Gap or overlap in Tailscale IPv4 partition", cursor + 1L, range.start)
            totalCovered += (range.end - range.start + 1L)
            cursor = range.end
        }
        assertEquals(0xFFFF_FFFFL, cursor)
        assertEquals(1L shl 32, totalCovered)

        // Tailscale IPv4 peers & MagicDNS 100.100.100.100 MUST stay inside TUN
        for (tsIp in listOf("100.64.0.1", "100.100.100.100", "100.127.255.254", "172.19.0.2", "198.18.0.1")) {
            assertTrue("$tsIp must be routed through TUN when Tailscale is enabled", containsIp(includedTs, tsIp))
            assertFalse("$tsIp must not be excluded when Tailscale is enabled", containsIp(excludedTs, tsIp))
        }
        // RFC1918 LAN MUST remain excluded
        for (lanIp in listOf("10.0.0.1", "127.0.0.1", "192.168.1.1", "172.16.0.1")) {
            assertTrue("$lanIp must remain excluded", containsIp(excludedTs, lanIp))
            assertFalse("$lanIp must not be in complement routes", containsIp(includedTs, lanIp))
        }

        // 2) IPv6 exact 128-bit partition: (fc00::/7 \ fd7a:115c:a1e0::/48) + fd7a:115c:a1e0::/48 == fc00::/7
        val v6ExcludedTs = PrismeVpnService.lanExcludeCidrsV6(tailscaleEnabled = true)
        assertTrue(v6ExcludedTs.contains("fe80::" to 10))
        assertTrue(v6ExcludedTs.contains("ff00::" to 8))

        val ulaExcludedParts = v6ExcludedTs.filterNot { it == ("fe80::" to 10) || it == ("ff00::" to 8) }
        assertEquals(41, ulaExcludedParts.size) // 48 - 7 = 41 disjoint prefixes

        fun parseV6(ip: String): BigInteger = BigInteger(1, InetAddress.getByName(ip).address)
        fun v6Range(ip: String, prefix: Int): Pair<BigInteger, BigInteger> {
            val base = parseV6(ip)
            val size = BigInteger.ONE.shiftLeft(128 - prefix)
            return base to base.add(size).subtract(BigInteger.ONE)
        }
        fun v6Contains(cidrs: List<Pair<String, Int>>, ip: String): Boolean {
            val target = parseV6(ip)
            return cidrs.any { (net, p) ->
                val (s, e) = v6Range(net, p)
                target >= s && target <= e
            }
        }

        val fullUlaRanges = (ulaExcludedParts + ("fd7a:115c:a1e0::" to 48))
            .map { (ip, p) -> v6Range(ip, p) }
            .sortedBy { it.first }

        val (ulaStart, ulaEnd) = v6Range("fc00::", 7)
        assertEquals(ulaStart, fullUlaRanges.first().first)
        var v6Cursor = ulaStart.subtract(BigInteger.ONE)
        for ((s, e) in fullUlaRanges) {
            assertEquals("Gap or overlap in IPv6 ULA subtraction", v6Cursor.add(BigInteger.ONE), s)
            v6Cursor = e
        }
        assertEquals(ulaEnd, v6Cursor)

        // Tailscale IPv6 peers must NOT be excluded, while generic ULA addresses ARE excluded
        assertFalse(v6Contains(v6ExcludedTs, "fd7a:115c:a1e0::1"))
        assertFalse(v6Contains(v6ExcludedTs, "fd7a:115c:a1e0::abcd:1234"))
        assertTrue(v6Contains(v6ExcludedTs, "fc00::1"))
        assertTrue(v6Contains(v6ExcludedTs, "fd12:3456:789a::1"))
        assertTrue(v6Contains(v6ExcludedTs, "fe80::1"))
    }
}
