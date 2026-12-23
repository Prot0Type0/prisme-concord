package dev.prisme.concord

import org.junit.Assert.assertTrue
import org.junit.Test

class MainActivityFileChooserTest {

    @Test
    fun `json accept types expand to json plain and wildcard for Android SAF`() {
        val mimes = MainActivity.buildFileChooserMimeTypes(arrayOf("application/json,.json")).toSet()
        assertTrue(mimes.contains("application/json"))
        assertTrue(mimes.contains("text/plain"))
        assertTrue(mimes.contains("*/*"))
    }

    @Test
    fun `null or empty accept types still allow wildcard selection`() {
        val mimesNull = MainActivity.buildFileChooserMimeTypes(null).toSet()
        val mimesEmpty = MainActivity.buildFileChooserMimeTypes(emptyArray()).toSet()
        assertTrue(mimesNull.contains("*/*"))
        assertTrue(mimesEmpty.contains("*/*"))
    }

    @Test
    fun `yaml and zip extensions map cleanly alongside wildcard`() {
        val yamlMimes = MainActivity.buildFileChooserMimeTypes(arrayOf(".yaml", ".yml")).toSet()
        assertTrue(yamlMimes.contains("text/yaml"))
        assertTrue(yamlMimes.contains("text/plain"))
        assertTrue(yamlMimes.contains("*/*"))

        val zipMimes = MainActivity.buildFileChooserMimeTypes(arrayOf(".zip")).toSet()
        assertTrue(zipMimes.contains("application/zip"))
        assertTrue(zipMimes.contains("*/*"))
    }
}
