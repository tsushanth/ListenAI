package com.listenai

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** Play forbids asking for a particular score: no rating string in any language may mention five stars. */
class RatingWordingTest {
    private val res: File = listOf(File("src/main/res"), File("app/src/main/res")).first { it.isDirectory }

    @Test fun noRatingStringAsksForAScore() {
        val rating = Regex("<string name=\"(settings_rate[a-z_]*)\">(.*?)</string>")
        val offenders = res.listFiles { f -> f.name.startsWith("values") }.orEmpty()
            .map { File(it, "strings.xml") }.filter { it.isFile }
            .flatMap { file -> rating.findAll(file.readText()).map { Triple(file.parentFile.name, it.groupValues[1], it.groupValues[2]) }.toList() }
            .filter { (_, _, text) -> text.any { it in "5５五★⭐" } }
        assertEquals(emptyList<Triple<String, String, String>>(), offenders)
    }
}
