package dev.bordr.app

import dev.bordr.app.data.InstanceUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InstanceUrlTest {
    private fun tidy(input: String): String? = InstanceUrl.normalise(input).getOrNull()

    @Test
    fun `a typed scheme is kept, and a trailing slash is dropped`() {
        assertEquals("https://box.example.ts.net", tidy(" https://Box.Example.ts.net/ "))
        assertEquals("http://box.example.ts.net:7682", tidy("http://box.example.ts.net:7682"))
        assertEquals("https://box.example.ts.net/bordr", tidy("https://box.example.ts.net/bordr/"))
    }

    @Test
    fun `a bare name is https, and a bare address or port is http`() {
        assertEquals("https://box.example.ts.net", tidy("box.example.ts.net"))
        assertEquals("http://100.64.0.7:7682", tidy("100.64.0.7:7682"))
        assertEquals("http://100.64.0.7", tidy("100.64.0.7"))
        assertEquals("http://box:7682", tidy("box:7682"))
        assertEquals("http://localhost", tidy("localhost"))
    }

    @Test
    fun `what cannot be an instance is refused with a reason`() {
        for (bad in listOf("", "   ", "ftp://box", "https://", "https://user:pw@box", "https://box/?x=1", "https://box/#top", "http://exa mple")) {
            val result = InstanceUrl.normalise(bad)
            assertTrue("$bad should be refused", result.isFailure)
            assertFalse(result.exceptionOrNull()?.message.isNullOrBlank())
        }
    }

    @Test
    fun `a page inside the instance is its address plus the path`() {
        assertEquals("https://box.example.ts.net/a/w1%3Ap2", InstanceUrl.resolve("https://box.example.ts.net", "/a/w1%3Ap2"))
        assertEquals("https://box.example.ts.net/bordr/search", InstanceUrl.resolve("https://box.example.ts.net/bordr", "/search"))
    }

    @Test
    fun `a path that could lead off the instance opens the front page instead`() {
        val home = "https://box.example.ts.net"
        for (hostile in listOf("//evil.example/x", "https://evil.example", "evil.example", "/\\evil.example", "/a/\nx", "@evil.example")) {
            assertEquals("$hostile must not be followed", "$home/", InstanceUrl.resolve(home, hostile))
        }
        assertEquals("$home/", InstanceUrl.resolve(home, null))
    }

    @Test
    fun `only the instance's own origin counts as inside`() {
        val home = "https://box.example.ts.net"
        assertTrue(InstanceUrl.sameOrigin(home, "https://box.example.ts.net/a/w1"))
        assertTrue(InstanceUrl.sameOrigin(home, "https://BOX.example.ts.net:443/"))
        assertFalse(InstanceUrl.sameOrigin(home, "http://box.example.ts.net/"))
        assertFalse(InstanceUrl.sameOrigin(home, "https://box.example.ts.net:8443/"))
        assertFalse(InstanceUrl.sameOrigin(home, "https://github.com/AnnasCookies/bordr"))
        assertFalse(InstanceUrl.sameOrigin(home, "mailto:someone@example.test"))
        assertTrue(InstanceUrl.sameOrigin("http://100.64.0.7:7682", "http://100.64.0.7:7682/search"))
    }
}
