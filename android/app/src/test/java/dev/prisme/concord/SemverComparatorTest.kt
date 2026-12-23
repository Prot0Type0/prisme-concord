package dev.prisme.concord

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SemverComparatorTest {

    @Test
    fun comparesMajorMinorPatchAndLeadingV() {
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4", "0.2.5"))
        assertTrue(SemverComparator.isUpdateAvailable("v0.2.4", "v0.2.5"))
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4", "v0.10.0"))
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4", "1.0.0"))
        assertTrue(SemverComparator.isUpdateAvailable("0.2", "0.2.1"))

        assertFalse(SemverComparator.isUpdateAvailable("0.2.4", "0.2.4"))
        assertFalse(SemverComparator.isUpdateAvailable("v0.2.4", "0.2.4"))
        assertFalse(SemverComparator.isUpdateAvailable("0.2.5", "0.2.4"))
        assertFalse(SemverComparator.isUpdateAvailable("0.10.0", "0.2.9"))
    }

    @Test
    fun handlesPreReleaseAndBuildMetadata() {
        // Stable release is strictly newer than pre-release of the same version.
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4-beta.1", "0.2.4"))
        assertFalse(SemverComparator.isUpdateAvailable("0.2.4", "0.2.4-rc.1"))

        // Pre-release ordering: alpha.1 < alpha.2 < alpha.10 < beta.1 < rc.1
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4-alpha.1", "0.2.4-alpha.2"))
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4-alpha.2", "0.2.4-alpha.10"))
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4-alpha.10", "0.2.4-beta.1"))
        assertTrue(SemverComparator.isUpdateAvailable("0.2.4-beta.1", "0.2.4-rc.1"))

        // Build metadata (+sha) does not affect precedence.
        assertEquals(0, SemverComparator.compare("0.2.4+abc123", "v0.2.4+def456"))
        assertFalse(SemverComparator.isUpdateAvailable("0.2.4+abc123", "0.2.4+def456"))
    }

    @Test
    fun rejectsMalformedVersionsSafely() {
        assertNull(SemverComparator.parse(null))
        assertNull(SemverComparator.parse(""))
        assertNull(SemverComparator.parse("latest"))
        assertNull(SemverComparator.parse("0.2.4-"))
        assertNull(SemverComparator.parse("0.2.4-alpha..1"))
        assertNotNull(SemverComparator.parse("V1.2.3-rc.1+build.42"))
        assertFalse(SemverComparator.isUpdateAvailable("0.2.4", "nightly"))
    }
}
