package com.listenai.service.tts.chain

import java.io.File
import java.util.UUID

/**
 * A random per-install id (UUID v4) sent as `X-Install-Id` on the speech authorize call. The backend's quota (lib/ttsQuota.ts)
 * hashes it into a per-install bucket and its daily listening totals count distinct installs by it; without it every phone
 * shares one anonymous bucket per network address and the totals cannot tell installs apart.
 *
 * Made on this phone, never derived from a device or account id, and not linked to the analytics install id
 * (LifecycleReporter). Kept in noBackupFilesDir, so a restore onto a new phone starts a new id.
 */
class InstallId(private val file: File, private val newId: () -> String = { UUID.randomUUID().toString() }) {
    @Volatile private var cached: String? = null

    /** The id, made on first use. Null only if the file cannot be read or written (the call then goes without it, as before). */
    fun get(): String? {
        cached?.let { return it }
        return synchronized(this) {
            cached ?: try {
                val stored = if (file.exists()) file.readText().trim() else ""
                val id = if (valid(stored)) stored else newId().lowercase().also { file.parentFile?.mkdirs(); file.writeText(it) }
                id.takeIf(::valid)?.also { cached = it }
            } catch (e: Exception) {
                null
            }
        }
    }

    companion object {
        const val HEADER = "X-Install-Id"
        private val UUID_RE = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
        fun valid(id: String) = UUID_RE.matches(id) && id != "00000000-0000-0000-0000-000000000000"
    }
}
