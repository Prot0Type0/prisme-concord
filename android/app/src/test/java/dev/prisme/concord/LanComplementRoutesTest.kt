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

    private fun parseIpv6(ip: String): BigInteger = BigInteger(1, InetAddress.getByName(ip).address)

    private fun ipv6CidrToRange(ip: String, prefix: Int): Pair<BigInteger, BigInteger> {
        require(prefix in 0..128) { "Invalid IPv6 prefix: $prefix" }
        val base = parseIpv6(ip)
        val size = BigInteger.ONE.shiftLeft(128 - prefix)
        val mask = BigInteger.ONE.shiftLeft(128).subtract(BigInteger.ONE)
            .xor(size.subtract(BigInteger.ONE))
        assertEquals("IPv6 CIDR $ip/$prefix must be aligned to network boundary", base.and(mask), base)
        return base to base.add(size).subtract(BigInteger.ONE)
    }

    private fun containsIpv6(cidrs: List<Pair<String, Int>>, ip: String): Boolean {
        val target = parseIpv6(ip)
        return cidrs.any { (net, p) ->
            val (s, e) = ipv6CidrToRange(net, p)
            target >= s && target <= e
        }
    }

    private fun assertExactIpv6Partition(
        excluded: List<Pair<String, Int>>,
        included: List<Pair<String, Int>>,
    ) {
        val allRanges = (excluded + included)
            .map { (ip, p) -> ipv6CidrToRange(ip, p) }
            .sortedBy { it.first }
        val maxIpv6 = BigInteger.ONE.shiftLeft(128).subtract(BigInteger.ONE)
        assertEquals(BigInteger.ZERO, allRanges.first().first)
        var cursor = BigInteger.valueOf(-1L)
        for ((s, e) in allRanges) {
            assertEquals("Gap or overlap detected in 128-bit IPv6 partition", cursor.add(BigInteger.ONE), s)
            cursor = e
        }
        assertEquals(maxIpv6, cursor)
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

        // IPv6 (Tailscale disabled): exact 128-bit partition keeping Mihomo/Concord Fake-IP
        // (fc00::/18, fdfe:dcba:9876::/64) and public IPv6 in TUN while excluding generic ULA,
        // link-local fe80::/10, multicast ff00::/8, and Tailscale ULA.
        val v6Excluded = PrismeVpnService.lanExcludeCidrsV6(tailscaleEnabled = false)
        val v6Included = PrismeVpnService.lanComplementRoutesV6(tailscaleEnabled = false)
        assertEquals(10, v6Included.size)
        assertTrue(v6Excluded.contains("fe80::" to 10))
        assertTrue(v6Excluded.contains("ff00::" to 8))
        assertExactIpv6Partition(v6Excluded, v6Included)

        for (mustRouteV6 in listOf(
            "fc00::1",
            "fc00:3fff:ffff::1",
            "fdfe:dcba:9876::1",
            "fdfe:dcba:9876::2",
            "2001:4860:4860::8888",
            "2606:4700:4700::1111",
        )) {
            assertTrue("$mustRouteV6 must be routed through TUN", containsIpv6(v6Included, mustRouteV6))
            assertFalse("$mustRouteV6 must not be excluded", containsIpv6(v6Excluded, mustRouteV6))
        }

        for (mustBypassV6 in listOf(
            "fc00:4000::1",
            "fd12:3456:789a::1",
            "fd7a:115c:a1e0::1",
            "fe80::1",
            "ff02::1",
        )) {
            assertTrue("$mustBypassV6 must be excluded", containsIpv6(v6Excluded, mustBypassV6))
            assertFalse("$mustBypassV6 must not be in complement routes", containsIpv6(v6Included, mustBypassV6))
        }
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

        // 2) IPv6 exact 128-bit partition with Tailscale enabled:
        // Keeps Mihomo Fake-IP (fc00::/18), TUN/Fake-IP6 (fdfe:dcba:9876::/64),
        // Tailscale (fd7a:115c:a1e0::/48), and all public IPv6 in TUN.
        val v6ExcludedTs = PrismeVpnService.lanExcludeCidrsV6(tailscaleEnabled = true)
        val v6IncludedTs = PrismeVpnService.lanComplementRoutesV6(tailscaleEnabled = true)
        assertEquals(11, v6IncludedTs.size)
        assertTrue(v6ExcludedTs.contains("fe80::" to 10))
        assertTrue(v6ExcludedTs.contains("ff00::" to 8))
        assertExactIpv6Partition(v6ExcludedTs, v6IncludedTs)

        for (mustRouteV6 in listOf(
            "fc00::1",
            "fc00:3fff:ffff::ff",
            "fdfe:dcba:9876::1",
            "fdfe:dcba:9876::abcd",
            "fd7a:115c:a1e0::1",
            "fd7a:115c:a1e0::abcd:1234",
            "2001:4860:4860::8888",
        )) {
            assertTrue("$mustRouteV6 must be routed through TUN when Tailscale is enabled", containsIpv6(v6IncludedTs, mustRouteV6))
            assertFalse("$mustRouteV6 must not be excluded when Tailscale is enabled", containsIpv6(v6ExcludedTs, mustRouteV6))
        }

        for (mustBypassV6 in listOf(
            "fc00:4000::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "ff02::1",
        )) {
            assertTrue("$mustBypassV6 must remain excluded", containsIpv6(v6ExcludedTs, mustBypassV6))
            assertFalse("$mustBypassV6 must not be in complement routes", containsIpv6(v6IncludedTs, mustBypassV6))
        }
    }
}
