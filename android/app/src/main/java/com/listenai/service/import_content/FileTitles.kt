package com.listenai.service.import_content

/**
 * Titles for imported files. A file picked from the Downloads provider has a URI whose last segment is a document id such as
 * `raw:/storage/emulated/0/Download/ra unique20.pdf` or `primary:Documents/notes.txt`, which made a title that was a path.
 * Only the file name counts, without its extension.
 */
object FileTitles {
    /** The file name in a URI's last path segment, without folders, provider prefix or extension; "" when it does not look like a file name. */
    fun fromPathSegment(segment: String?): String {
        val name = segment?.substringAfterLast('/')?.substringAfterLast(':')?.trim().orEmpty()
        if (!name.contains('.')) return ""
        return stripExtension(name).replace("_", " ").replace("-", " ").trim()
    }

    /** A display name ("ra unique20.pdf") without its extension; a name with no extension is returned as it is. */
    fun fromDisplayName(name: String?): String = stripExtension(name?.substringAfterLast('/').orEmpty()).trim()

    private fun stripExtension(name: String): String {
        val dot = name.lastIndexOf('.')
        // ".hidden" and "name." keep their dots; only a real extension (1 to 5 letters or digits) goes.
        if (dot <= 0 || name.length - dot - 1 !in 1..5 || !name.substring(dot + 1).all { it.isLetterOrDigit() }) return name
        return name.substring(0, dot)
    }
}
