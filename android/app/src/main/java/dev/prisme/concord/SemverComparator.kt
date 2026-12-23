package dev.prisme.concord

/**
 * Pure-Kotlin Semantic Versioning 2.0.0 comparator used for GitHub release update checks.
 *
 * Handles optional leading `v`/`V`, missing patch segments (`0.2` -> `0.2.0`),
 * build metadata (`+...` ignored per SemVer §10), and pre-release precedence (`-alpha.1 < -beta.1 < stable`).
 */
object SemverComparator {

    data class Version(
        val major: Int,
        val minor: Int,
        val patch: Int,
        val preRelease: List<String> = emptyList(),
    ) : Comparable<Version> {
        override fun compareTo(other: Version): Int {
            if (major != other.major) return major.compareTo(other.major)
            if (minor != other.minor) return minor.compareTo(other.minor)
            if (patch != other.patch) return patch.compareTo(other.patch)

            val thisStable = preRelease.isEmpty()
            val otherStable = other.preRelease.isEmpty()
            if (thisStable && otherStable) return 0
            if (thisStable) return 1
            if (otherStable) return -1

            val maxLen = maxOf(preRelease.size, other.preRelease.size)
            for (i in 0 until maxLen) {
                if (i >= preRelease.size) return -1
                if (i >= other.preRelease.size) return 1
                val a = preRelease[i]
                val b = other.preRelease[i]
                if (a == b) continue
                val aNum = a.toLongOrNull()
                val bNum = b.toLongOrNull()
                return when {
                    aNum != null && bNum != null -> aNum.compareTo(bNum)
                    aNum != null -> -1 // Numeric identifiers always have lower precedence than non-numeric
                    bNum != null -> 1
                    else -> a.compareTo(b)
                }
            }
            return 0
        }
    }

    private val CORE_REGEX = Regex("^(\\d+)(?:\\.(\\d+))?(?:\\.(\\d+))?$")
    private val PRE_ID_REGEX = Regex("^[0-9A-Za-z-]+$")

    fun parse(raw: String?): Version? {
        val trimmed = raw?.trim()?.removePrefix("v")?.removePrefix("V")?.trim()
        if (trimmed.isNullOrEmpty()) return null

        val withoutBuild = trimmed.substringBefore('+')
        val dashIdx = withoutBuild.indexOf('-')
        val corePart = if (dashIdx >= 0) withoutBuild.substring(0, dashIdx) else withoutBuild
        val prePart = if (dashIdx >= 0) withoutBuild.substring(dashIdx + 1) else null

        val match = CORE_REGEX.matchEntire(corePart) ?: return null
        val major = match.groupValues[1].toIntOrNull() ?: return null
        val minor = match.groupValues[2].ifEmpty { "0" }.toIntOrNull() ?: return null
        val patch = match.groupValues[3].ifEmpty { "0" }.toIntOrNull() ?: return null

        val preList = if (prePart != null) {
            if (prePart.isEmpty()) return null
            val parts = prePart.split('.')
            if (parts.any { it.isEmpty() || !PRE_ID_REGEX.matches(it) }) return null
            parts
        } else {
            emptyList()
        }

        return Version(major = major, minor = minor, patch = patch, preRelease = preList)
    }

    /**
     * Returns positive if [candidate] is newer than [current], 0 if equal, negative if older.
     * Returns null if either version string cannot be parsed.
     */
    fun compare(current: String?, candidate: String?): Int? {
        val cur = parse(current) ?: return null
        val cand = parse(candidate) ?: return null
        return cand.compareTo(cur)
    }

    fun isUpdateAvailable(current: String?, latest: String?): Boolean {
        val cmp = compare(current, latest) ?: return false
        return cmp > 0
    }
}
