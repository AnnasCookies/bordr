package dev.bordr.app.notify

import dev.bordr.app.data.Need
import dev.bordr.app.data.Snapshot
import dev.bordr.app.data.conversationPath

/** One notification to put up. */
data class Alert(
    val paneId: String,
    val title: String,
    val text: String,
    val path: String,
)

data class AlertPlan(
    /** Questions that are new since the last reading. */
    val post: List<Alert>,
    /** Panes whose notification is stale: answered, closed, or no longer asking. */
    val cancel: List<String>,
    /** What to remember for next time: each asking pane, and the question it asked. */
    val asking: Map<String, String>,
)

/**
 * Decide which notifications one reading calls for.
 *
 * A question notifies once. The same pane asking the same thing on the next
 * poll stays quiet, or a fifteen-minute refresh would ring the phone all
 * afternoon for one unanswered prompt; a different question from that pane is
 * news again. Finished agents never notify from here: the server only pushes
 * those for panes someone chose to watch, and the list does not say which.
 */
fun planAlerts(previous: Map<String, String>, snapshot: Snapshot): AlertPlan {
    val asking = snapshot.items.filter { it.need == Need.ANSWER }
    val now = asking.associate { it.paneId to it.line }
    val post = asking
        .filter { previous[it.paneId] != it.line }
        .map { item ->
            Alert(
                paneId = item.paneId,
                title = item.title,
                text = listOf(item.line, item.where).filter { it.isNotEmpty() }.joinToString("\n"),
                path = conversationPath(item.paneId),
            )
        }
    return AlertPlan(post = post, cancel = previous.keys.filter { it !in now }, asking = now)
}
