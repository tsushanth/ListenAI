package com.listenai.service.update

import java.util.concurrent.ConcurrentHashMap

/**
 * Process-wide "an import is running" flag, read by the update prompt so a Play dialog never lands on top of one.
 * Each import view model reports under its own key, so two screens importing at once do not clear each other.
 * Written from [com.listenai.ui.import_content.ImportViewModel].
 */
object ImportInProgress {
    private val active: MutableSet<Any> = ConcurrentHashMap.newKeySet()

    fun set(owner: Any, running: Boolean) {
        if (running) active.add(owner) else active.remove(owner)
    }

    fun isActive(): Boolean = active.isNotEmpty()
}
