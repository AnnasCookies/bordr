package dev.bordr.app

import dev.bordr.app.data.BordrJson
import dev.bordr.app.data.buildSnapshot
import dev.bordr.app.notify.planAlerts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertPlanTest {
    private val agents = BordrJson.agents(200, AGENTS_JSON)
    private val snapshot = buildSnapshot(agents, read = emptyMap(), now = 0)

    @Test
    fun `each newly asked question notifies once, and opens that conversation`() {
        val plan = planAlerts(previous = emptyMap(), snapshot)
        assertEquals(listOf("laptop/w3:p1", "w1:p2"), plan.post.map { it.paneId })
        val upload = plan.post.single { it.paneId == "w1:p2" }
        assertEquals("fix flaky upload test", upload.title)
        assertEquals("Allow edit to upload.test.ts?\nclaude", upload.text)
        assertEquals("/a/w1%3Ap2", upload.path)
        assertTrue(plan.cancel.isEmpty())
    }

    @Test
    fun `the same question on the next reading stays quiet`() {
        val first = planAlerts(previous = emptyMap(), snapshot)
        val second = planAlerts(previous = first.asking, snapshot)
        assertTrue(second.post.isEmpty())
        assertTrue(second.cancel.isEmpty())
        assertEquals(first.asking, second.asking)
    }

    @Test
    fun `a different question from the same pane is news again`() {
        val before = mapOf("w1:p2" to "Run the migration?", "laptop/w3:p1" to "Waiting on you")
        val plan = planAlerts(previous = before, snapshot)
        assertEquals(listOf("w1:p2"), plan.post.map { it.paneId })
    }

    @Test
    fun `an answered question takes its notification away`() {
        val first = planAlerts(previous = emptyMap(), snapshot)
        val answered = buildSnapshot(agents.filter { it.paneId != "w1:p2" }, read = emptyMap(), now = 0)
        val plan = planAlerts(previous = first.asking, answered)
        assertEquals(listOf("w1:p2"), plan.cancel)
        assertTrue(plan.post.isEmpty())
        assertEquals(setOf("laptop/w3:p1"), plan.asking.keys)
    }

    @Test
    fun `finished work never notifies from the phone`() {
        val plan = planAlerts(previous = emptyMap(), snapshot)
        assertTrue(plan.post.none { it.paneId == "w1:p5" })
        assertTrue("w1:p5" !in plan.asking)
    }
}
