package com.listenai.service.review

import android.content.SharedPreferences
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

class CountedListensTest {
    /** Just the calls CountedListens makes, kept in memory (the android.jar interfaces have no test double here). */
    private fun memoryPrefs(): SharedPreferences {
        val data = HashMap<String, Any>()
        lateinit var editor: SharedPreferences.Editor
        editor = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SharedPreferences.Editor::class.java)) { _, m, args ->
            if (m.name == "putLong" || m.name == "putString") data[args[0] as String] = args[1]
            if (m.name == "apply") null else editor
        } as SharedPreferences.Editor
        return Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SharedPreferences::class.java)) { _, m, args ->
            if (m.name == "edit") editor else data[args[0] as String] ?: args[1]
        } as SharedPreferences
    }

    @Test fun anArticleCountsOncePerDayAcrossRestarts() {
        val prefs = memoryPrefs()
        assertTrue(CountedListens(prefs).firstTime("a", day = 1))
        assertFalse(CountedListens(prefs).firstTime("a", day = 1))
        assertTrue(CountedListens(prefs).firstTime("b", day = 1))
        assertFalse(CountedListens(prefs).firstTime("a", day = 1))
        assertTrue(CountedListens(prefs).firstTime("a", day = 2))
    }
}
