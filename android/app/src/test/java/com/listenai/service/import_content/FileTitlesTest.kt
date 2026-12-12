package com.listenai.service.import_content

import org.junit.Assert.assertEquals
import org.junit.Test

class FileTitlesTest {
    @Test fun `the Downloads provider path becomes the file name without extension`() {
        assertEquals("ra unique20", FileTitles.fromPathSegment("raw:/storage/emulated/0/Download/ra unique20.pdf"))
    }

    @Test fun `provider prefixes and folders are dropped`() {
        assertEquals("notes", FileTitles.fromPathSegment("primary:Documents/notes.txt"))
        assertEquals("Annual report 2026", FileTitles.fromPathSegment("Annual_report-2026.pdf"))
    }

    @Test fun `an opaque id is not a title`() {
        assertEquals("", FileTitles.fromPathSegment("1234"))
        assertEquals("", FileTitles.fromPathSegment("msf:4321"))
        assertEquals("", FileTitles.fromPathSegment(null))
    }

    @Test fun `display names lose a real extension only`() {
        assertEquals("ra unique20", FileTitles.fromDisplayName("ra unique20.pdf"))
        assertEquals("Book. Part 2", FileTitles.fromDisplayName("Book. Part 2.EPUB"))
        assertEquals("v1.2 notes", FileTitles.fromDisplayName("v1.2 notes"))
        assertEquals("", FileTitles.fromDisplayName(null))
        assertEquals("a.verylongextension", FileTitles.fromDisplayName("a.verylongextension"))
    }
}
