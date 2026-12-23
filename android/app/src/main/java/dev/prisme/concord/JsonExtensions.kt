package dev.prisme.concord

import org.json.JSONObject

/**
 * Safely reads a nullable String from Android's `org.json.JSONObject`.
 * Avoids the Android `optString()` pitfall that converts `JSONObject.NULL` into the literal `"null"`.
 */
internal fun JSONObject.optNullableString(key: String): String? {
    if (!has(key) || isNull(key)) return null
    return optString(key).ifEmpty { null }
}
