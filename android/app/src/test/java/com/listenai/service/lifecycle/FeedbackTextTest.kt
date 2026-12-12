package com.listenai.service.lifecycle

import com.listenai.R
import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/** The localized feedback texts cover every form and option, and the English resource equals the English in ReadAloudSignals. */
class FeedbackTextTest {
    private val res: File = listOf(File("src/main/res"), File("app/src/main/res")).first { it.isDirectory }

    private fun english(): Map<String, String> {
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(res, "values/strings.xml"))
        val out = HashMap<String, String>()
        val nodes = doc.documentElement.childNodes
        for (i in 0 until nodes.length) (nodes.item(i) as? Element)?.takeIf { it.tagName == "string" }?.let { out[it.getAttribute("name")] = it.textContent.replace("\\'", "'") }
        return out
    }

    private val nameById: Map<Int, String> = R.string::class.java.fields.filter { it.type == Int::class.javaPrimitiveType }.associate { it.getInt(null) to it.name }

    @Test fun `every form and option has a localized text and nothing extra is mapped`() {
        val forms = ReadAloudSignals.config().forms
        val promptKeys = forms.map { it.id }.toSet()
        val optionKeys = forms.flatMap { f -> f.questions.flatMap { q -> q.options.map { f.id to it.id } } }.toSet()
        assertEquals(promptKeys, FeedbackText.promptIds().keys)
        assertEquals(optionKeys, FeedbackText.optionIds().keys)
    }

    @Test fun `the English resource text equals the English in the form config`() {
        val en = english()
        for (f in ReadAloudSignals.config().forms) {
            val q = f.questions.first()
            assertEquals(f.id, q.prompt.resolve("en"), en[nameById[FeedbackText.prompt(f.id)]])
            for (o in q.options) {
                val id = FeedbackText.option(f.id, o.id)!!
                assertEquals("${f.id}/${o.id}", o.label.resolve("en"), en[nameById[id]])
            }
        }
    }
}
