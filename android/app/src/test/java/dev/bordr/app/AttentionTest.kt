package dev.bordr.app

import dev.bordr.app.data.Agent
import dev.bordr.app.data.BordrJson
import dev.bordr.app.data.BordrUnavailable
import dev.bordr.app.data.Need
import dev.bordr.app.data.agentTitle
import dev.bordr.app.data.buildSnapshot
import dev.bordr.app.data.conversationPath
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AttentionTest {
    private val agents = BordrJson.agents(200, AGENTS_JSON)

    @Test
    fun `parses the real answer, extra fields and all`() {
        assertEquals(5, agents.size)
        assertEquals("laptop", agents[1].machine)
        assertNull(agents[0].machine)
        assertNull(agents[1].picker)
    }

    @Test
    fun `questions come before finished work, newest change first`() {
        val snapshot = buildSnapshot(agents, read = mapOf("w1:p5" to 10L), now = 1_000)
        assertEquals(listOf("laptop~w3:p1", "w1:p2", "w1:p5"), snapshot.items.map { it.paneId })
        assertEquals(listOf(Need.ANSWER, Need.ANSWER, Need.REVIEW), snapshot.items.map { it.need })
        assertEquals(2, snapshot.waiting)
        assertEquals(1, snapshot.finished)
    }

    @Test
    fun `a question is flattened to one line, and a blocked pane with none still says why it is listed`() {
        val snapshot = buildSnapshot(agents, read = emptyMap(), now = 0)
        val byPane = snapshot.items.associateBy { it.paneId }
        assertEquals("Allow edit to upload.test.ts?", byPane.getValue("w1:p2").line)
        assertEquals("Waiting on you", byPane.getValue("laptop~w3:p1").line)
    }

    @Test
    fun `a finished agent counts only while it is unread`() {
        val unread = buildSnapshot(agents, read = mapOf("w1:p5" to 29L), now = 0)
        val read = buildSnapshot(agents, read = mapOf("w1:p5" to 30L), now = 0)
        assertEquals(1, unread.finished)
        assertEquals(0, read.finished)
    }

    @Test
    fun `without a read state only questions are listed`() {
        val snapshot = buildSnapshot(agents, read = null, now = 0)
        assertTrue(snapshot.items.all { it.need == Need.ANSWER })
        assertEquals(2, snapshot.items.size)
    }

    @Test
    fun `a sub-agent's done is its parent's news, not its own`() {
        val snapshot = buildSnapshot(agents, read = emptyMap(), now = 0)
        assertTrue(snapshot.items.none { it.paneId == "w1:p6" })
    }

    @Test
    fun `machines are tallied with bordr's own first`() {
        val snapshot = buildSnapshot(agents, read = emptyMap(), now = 0)
        assertEquals(listOf("", "laptop"), snapshot.machines.map { it.name })
        val (here, laptop) = snapshot.machines
        assertEquals(listOf(1, 1, 0, 3), listOf(here.waiting, here.finished, here.working, here.total))
        assertEquals(listOf(1, 0, 1, 2), listOf(laptop.waiting, laptop.finished, laptop.working, laptop.total))
        assertEquals(5, snapshot.total)
        assertEquals(1, snapshot.working)
    }

    @Test
    fun `where a row runs names the machine only when it is not bordr's own`() {
        val byPane = buildSnapshot(agents, read = emptyMap(), now = 0).items.associateBy { it.paneId }
        assertEquals("claude", byPane.getValue("w1:p2").where)
        assertEquals("laptop · codex", byPane.getValue("laptop~w3:p1").where)
    }

    @Test
    fun `a shell's title gives way to the workspace, then the harness, then the pane`() {
        assertEquals("site", agentTitle(Agent("p", agent = "codex", title = "dev@laptop:~/site", workspaceLabel = "site")))
        assertEquals("codex", agentTitle(Agent("p", agent = "codex", title = "~/site", workspaceLabel = "~")))
        assertEquals("p", agentTitle(Agent("p", title = "", workspaceLabel = "/srv")))
        assertEquals("ship it", agentTitle(Agent("p", title = " ship it ", workspaceLabel = "site")))
    }

    @Test
    fun `a pane address opens as the link the web app writes, and anything odd is escaped into one segment`() {
        assertEquals("/a/laptop~w3:p1", conversationPath("laptop~w3:p1"))
        assertEquals("/a/up%2Fand%2Fout", conversationPath("up/and/out"))
        assertEquals("/a/w1-p2_x.y~z", conversationPath("w1-p2_x.y~z"))
        assertEquals("/a/caf%C3%A9%20%3F", conversationPath("café ?"))
    }

    @Test
    fun `herdr being down is reported in bordr's own words`() {
        val failure = assertThrows(BordrUnavailable::class.java) {
            BordrJson.agents(503, """{"agents":[],"error":"herdr socket not found"}""")
        }
        assertEquals("herdr socket not found", failure.message)
    }

    @Test
    fun `a refusal in plain text is reported by its first line`() {
        val failure = assertThrows(BordrUnavailable::class.java) {
            BordrJson.agents(421, "bordr does not answer to the hostname \"example.test\".\n\nIt serves loopback…\n")
        }
        assertEquals("bordr does not answer to the hostname \"example.test\".", failure.message)
    }

    @Test
    fun `something that is not bordr at all is reported by its status`() {
        val failure = assertThrows(BordrUnavailable::class.java) {
            BordrJson.agents(502, "<html><body>Bad Gateway</body></html>")
        }
        assertEquals("bordr answered 502", failure.message)
    }

    @Test
    fun `a 200 that is not bordr's JSON is not mistaken for an empty fleet`() {
        assertThrows(BordrUnavailable::class.java) { BordrJson.agents(200, "<html>router login</html>") }
    }

    @Test
    fun `read state survives a malformed answer as nothing read`() {
        assertEquals(mapOf("w1:p5" to 30L), BordrJson.readState("""{"w1:p5":30}"""))
        assertEquals(emptyMap<String, Long>(), BordrJson.readState("not json"))
    }
}
