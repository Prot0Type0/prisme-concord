package dev.prisme.concord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ExternalUrlValidatorTest {

    @Test
    fun allowsWhitelistedGithubAndTailscaleOAuthUrls() {
        val validUrls = listOf(
            "https://github.com/Prot0Type0/prisme-concord",
            "https://github.com/Prot0Type0/prisme-concord/releases/tag/v0.2.5",
            "https://github.com/Prot0Type0/prisme-concord/releases/download/v0.2.5/app-release.apk",
            "https://GITHUB.COM/Prot0Type0/prisme-concord/releases",
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/12345/app.apk",
            "https://github.com:443/Prot0Type0/prisme-concord",
            "https://login.tailscale.com/a/example123456",
            "https://LOGIN.TAILSCALE.COM/a/example123456",
        )
        for (url in validUrls) {
            assertTrue("Should allow $url", ExternalUrlValidator.isAllowed(url))
            assertNotNull("Normalized URL expected for $url", ExternalUrlValidator.normalizeAllowedUrl(url))
        }
    }

    @Test
    fun enforcesStrictCustomHeadscaleOriginMatching() {
        val configured = "https://hs.example.com:8443"
        assertTrue(
            ExternalUrlValidator.isAllowed(
                "https://hs.example.com:8443/register/nodekey:abc123",
                allowedCustomOriginUrl = configured,
            ),
        )
        // Default port 443 equivalence
        assertTrue(
            ExternalUrlValidator.isAllowed(
                "https://hs.example.com:443/register/abc",
                allowedCustomOriginUrl = "https://hs.example.com",
            ),
        )
        // Reject without configured custom controlUrl
        assertFalse(ExternalUrlValidator.isAllowed("https://hs.example.com:8443/register/abc"))
        // Reject port mismatch, subdomain mismatch, http downgrade, and embedded credentials
        assertFalse(
            ExternalUrlValidator.isAllowed(
                "https://hs.example.com:9443/register/abc",
                allowedCustomOriginUrl = configured,
            ),
        )
        assertFalse(
            ExternalUrlValidator.isAllowed(
                "https://evil.hs.example.com:8443/register/abc",
                allowedCustomOriginUrl = configured,
            ),
        )
        assertFalse(
            ExternalUrlValidator.isAllowed(
                "http://hs.example.com:8443/register/abc",
                allowedCustomOriginUrl = configured,
            ),
        )
        assertFalse(
            ExternalUrlValidator.isAllowed(
                "https://user:pass@hs.example.com:8443/register/abc",
                allowedCustomOriginUrl = configured,
            ),
        )
    }

    @Test
    fun rejectsNonHttpsOtherHostsSchemesAndTricks() {
        val rejectedUrls = listOf(
            null,
            "",
            "   ",
            "http://github.com/example-org/prisme-concord",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "intent://github.com/#Intent;scheme=https;end",
            "content://dev.prisme.concord/files/secret",
            "data:text/html,<script>alert(1)</script>",
            "https://evil.com/github.com/prisme-concord",
            "https://github.com.evil.com/prisme-concord",
            "https://gist.github.com/user/123",
            "https://raw.githubusercontent.com/org/repo/main/file",
            "https://user:pass@github.com/org/repo",
            "https://github.com@evil.com/org/repo",
            "https://github.com:8443/org/repo",
            "https://github.com/org/repo\nLocation: evil",
            "https://github.com/org\\repo",
        )
        for (url in rejectedUrls) {
            assertFalse("Should reject $url", ExternalUrlValidator.isAllowed(url))
            assertNull("Normalized URL must be null for $url", ExternalUrlValidator.normalizeAllowedUrl(url))
        }
    }

    @Test
    fun normalizesGithubRepoSlugsAndRejectsPlaceholders() {
        assertEquals("my-org/prisme-concord", ExternalUrlValidator.normalizeGithubRepo("my-org/prisme-concord"))
        assertEquals("my-org/prisme-concord", ExternalUrlValidator.normalizeGithubRepo("  /my-org/prisme-concord/ "))

        assertNull(ExternalUrlValidator.normalizeGithubRepo(""))
        assertNull(ExternalUrlValidator.normalizeGithubRepo("   "))
        assertNull(ExternalUrlValidator.normalizeGithubRepo("owner/repo"))
        assertNull(ExternalUrlValidator.normalizeGithubRepo("your-org/prisme-concord"))
        assertNull(ExternalUrlValidator.normalizeGithubRepo("https://github.com/a/b"))
        assertNull(ExternalUrlValidator.normalizeGithubRepo("a/../b"))
        assertNull(ExternalUrlValidator.normalizeGithubRepo("only-owner"))
    }
}
