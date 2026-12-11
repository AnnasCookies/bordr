package dev.bordr.app

import dev.bordr.app.data.BordrJson
import dev.bordr.app.data.Tone
import dev.bordr.app.data.WidgetModel
import dev.bordr.app.data.buildSnapshot
import dev.bordr.app.data.tileLabel
import dev.bordr.app.data.widgetView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetViewTest {
    private val agents = BordrJson.agents(200, AGENTS_JSON)
    private val busy = buildSnapshot(agents, read = emptyMap(), now = 1_000)
    private val clock: (Long) -> String = { "19:52" }

    @Test
    fun `before an address is saved the widget asks for one`() {
        val view = widgetView(WidgetModel(configured = false), maxRows = 3, clock)
        assertEquals(Tone.SETUP, view.tone)
        assertEquals("Set up bordr", view.headline)
        assertNull(view.count)
        assertTrue(view.rows.isEmpty())
    }

    @Test
    fun `waiting agents make the headline, and each row opens its own conversation`() {
        val view = widgetView(WidgetModel(configured = true, snapshot = busy), maxRows = 3, clock)
        assertEquals(Tone.ATTENTION, view.tone)
        assertEquals(3, view.count)
        assertEquals("3 agents need you", view.headline)
        assertEquals("2 to answer · 1 finished", view.detail)
        assertEquals(
            listOf("/a/laptop%2Fw3%3Ap1", "/a/w1%3Ap2", "/a/w1%3Ap5"),
            view.rows.map { it.path },
        )
        assertEquals("laptop · codex — Waiting on you", view.rows[0].line)
        assertEquals("claude — Allow edit to upload.test.ts?", view.rows[1].line)
        assertEquals("19:52", view.updated)
    }

    @Test
    fun `a size with room for one row says how many it left out`() {
        val view = widgetView(WidgetModel(configured = true, snapshot = busy), maxRows = 1, clock)
        assertEquals(1, view.rows.size)
        assertEquals(2, view.more)
        assertEquals(3, view.count)
    }

    @Test
    fun `machines are named only when there is more than one, and only those with something waiting`() {
        val both = widgetView(WidgetModel(configured = true, snapshot = busy), maxRows = 3, clock)
        assertEquals(listOf("this computer 2", "laptop 1"), both.machines)

        val alone = buildSnapshot(agents.filter { it.machine == null }, read = emptyMap(), now = 0)
        val single = widgetView(WidgetModel(configured = true, snapshot = alone), maxRows = 3, clock)
        assertTrue(single.machines.isEmpty())
    }

    @Test
    fun `one waiting agent is singular`() {
        val one = buildSnapshot(agents.filter { it.paneId == "w1:p2" }, read = emptyMap(), now = 0)
        val view = widgetView(WidgetModel(configured = true, snapshot = one), maxRows = 3, clock)
        assertEquals("1 agent needs you", view.headline)
        assertEquals("1 to answer", view.detail)
    }

    @Test
    fun `nothing waiting reads as quiet, with the size of the fleet`() {
        val calm = buildSnapshot(agents.filter { it.status == "working" || it.parentPaneId != null }, read = emptyMap(), now = 0)
        val view = widgetView(WidgetModel(configured = true, snapshot = calm), maxRows = 3, clock)
        assertEquals(Tone.QUIET, view.tone)
        assertEquals(0, view.count)
        assertEquals("All quiet", view.headline)
        assertEquals("1 working · 2 agents on 2 machines", view.detail)
    }

    @Test
    fun `an outage keeps the last reading on screen and marks it as old`() {
        val model = WidgetModel(configured = true, snapshot = busy, error = "No answer in 8s. Is Tailscale connected?")
        val view = widgetView(model, maxRows = 3, clock)
        assertEquals(Tone.OFFLINE, view.tone)
        assertEquals("Can't reach bordr", view.headline)
        assertEquals("No answer in 8s. Is Tailscale connected?", view.detail)
        assertEquals(3, view.rows.size)
        assertEquals("19:52 · offline", view.updated)
    }

    @Test
    fun `an outage before any reading has only its reason to show`() {
        val view = widgetView(WidgetModel(configured = true, error = "Connection refused. Is bordr running?"), maxRows = 3, clock)
        assertEquals(Tone.OFFLINE, view.tone)
        assertEquals("Connection refused. Is bordr running?", view.detail)
        assertNull(view.count)
        assertEquals("", view.updated)
    }

    @Test
    fun `a saved address with no reading yet says it is checking, not that it failed`() {
        val view = widgetView(WidgetModel(configured = true), maxRows = 3, clock)
        assertEquals("Checking…", view.headline)
    }

    @Test
    fun `the quick-settings tile says the same thing in fewer words`() {
        val one = buildSnapshot(agents.filter { it.paneId == "w1:p2" }, read = emptyMap(), now = 0)
        assertEquals("3 need you", tileLabel(widgetView(WidgetModel(configured = true, snapshot = busy), 0, clock)))
        assertEquals("1 needs you", tileLabel(widgetView(WidgetModel(configured = true, snapshot = one), 0, clock)))
        assertEquals("Offline", tileLabel(widgetView(WidgetModel(configured = true, snapshot = busy, error = "x"), 0, clock)))
        assertEquals("Not set up", tileLabel(widgetView(WidgetModel(configured = false), 0, clock)))
    }

    @Test
    fun `the model survives being stored and read back`() {
        val model = WidgetModel(configured = true, snapshot = busy, error = "offline")
        assertEquals(model, BordrJson.decode(BordrJson.encode(model)))
        assertNull(BordrJson.decode("not a model"))
    }
}
