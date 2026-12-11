package dev.bordr.app.data

/** Which of its four faces the widget is wearing. */
enum class Tone { SETUP, ATTENTION, QUIET, OFFLINE }

data class WidgetRow(
    val title: String,
    val line: String,
    val need: Need,
    val path: String,
)

/**
 * The widget as words and numbers, with nothing Android in it, so the mapping
 * from a reading to what the home screen says can be tested on a plain JVM.
 */
data class WidgetView(
    val tone: Tone,
    /** The number shown large in the small size; null when there is nothing to count. */
    val count: Int?,
    val headline: String,
    val detail: String,
    val rows: List<WidgetRow>,
    /** Rows that did not fit. */
    val more: Int,
    /** One entry per machine that has something waiting, when more than one machine is linked. */
    val machines: List<String>,
    /** "19:52", or "19:52 · offline" when the reading is old. Empty before the first one. */
    val updated: String,
)

private fun plural(count: Int, one: String, many: String): String =
    if (count == 1) "$count $one" else "$count $many"

private fun machineName(name: String): String = name.ifEmpty { "this computer" }

/**
 * @param maxRows how many agents the current size has room to list
 * @param clock formats a reading's time; injected because the JVM's zone is not the phone's
 */
fun widgetView(model: WidgetModel, maxRows: Int, clock: (Long) -> String): WidgetView {
    val snapshot = model.snapshot
    if (!model.configured) {
        return WidgetView(
            tone = Tone.SETUP,
            count = null,
            headline = "Set up bordr",
            detail = "Tap to enter your instance's address",
            rows = emptyList(),
            more = 0,
            machines = emptyList(),
            updated = "",
        )
    }
    if (snapshot == null) {
        return WidgetView(
            tone = Tone.OFFLINE,
            count = null,
            headline = if (model.error == null) "Checking…" else "Can't reach bordr",
            detail = model.error ?: "Waiting for the first reading",
            rows = emptyList(),
            more = 0,
            machines = emptyList(),
            updated = "",
        )
    }

    val shown = snapshot.items.take(maxRows.coerceAtLeast(0)).map { item ->
        WidgetRow(
            title = item.title,
            line = listOf(item.where, item.line).filter { it.isNotEmpty() }.joinToString(" — "),
            need = item.need,
            path = conversationPath(item.paneId),
        )
    }
    // Naming machines only earns its line when there is more than one to tell apart.
    val machines = if (snapshot.machines.size < 2) emptyList() else snapshot.machines
        .filter { it.waiting + it.finished > 0 }
        .map { "${machineName(it.name)} ${it.waiting + it.finished}" }
    val stamp = clock(snapshot.fetchedAt)
    val needing = snapshot.items.size

    // An outage keeps the last reading on screen, marked as old, rather than
    // blanking a widget whose whole job is to be glanced at.
    if (model.error != null) {
        return WidgetView(
            tone = Tone.OFFLINE,
            count = needing.takeIf { it > 0 },
            headline = "Can't reach bordr",
            detail = model.error,
            rows = shown,
            more = needing - shown.size,
            machines = machines,
            updated = "$stamp · offline",
        )
    }

    if (needing == 0) {
        val fleet = plural(snapshot.total, "agent", "agents") +
            if (snapshot.machines.size > 1) " on ${snapshot.machines.size} machines" else ""
        return WidgetView(
            tone = Tone.QUIET,
            count = 0,
            headline = "All quiet",
            detail = if (snapshot.working > 0) "${snapshot.working} working · $fleet" else fleet,
            rows = emptyList(),
            more = 0,
            machines = emptyList(),
            updated = stamp,
        )
    }

    val parts = listOfNotNull(
        snapshot.waiting.takeIf { it > 0 }?.let { "$it to answer" },
        snapshot.finished.takeIf { it > 0 }?.let { "$it finished" },
    )
    return WidgetView(
        tone = Tone.ATTENTION,
        count = needing,
        headline = if (needing == 1) "1 agent needs you" else "$needing agents need you",
        detail = parts.joinToString(" · "),
        rows = shown,
        more = needing - shown.size,
        machines = machines,
        updated = stamp,
    )
}

/** The few words a quick-settings tile has room for under its name. */
fun tileLabel(view: WidgetView): String = when (view.tone) {
    Tone.ATTENTION -> if (view.count == 1) "1 needs you" else "${view.count} need you"
    Tone.QUIET -> "All quiet"
    Tone.OFFLINE -> "Offline"
    Tone.SETUP -> "Not set up"
}
