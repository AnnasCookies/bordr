package dev.bordr.app.data

import kotlinx.serialization.Serializable

/** What an agent wants from you. */
enum class Need {
    /** Blocked on a question. */
    ANSWER,

    /** Finished, and nobody has looked yet. */
    REVIEW,
}

@Serializable
data class AttentionItem(
    val paneId: String,
    val title: String,
    val need: Need,
    /** The question being asked, or a short word for why the row is here. */
    val line: String,
    /** Where it runs: the machine when it is not bordr's own, then the harness. */
    val where: String,
    val seq: Long,
)

@Serializable
data class MachineTally(
    /** Empty for the machine bordr runs on, as in the web app. */
    val name: String,
    val waiting: Int,
    val finished: Int,
    val working: Int,
    val total: Int,
)

/** One reading of the instance: who needs you, and how busy each machine is. */
@Serializable
data class Snapshot(
    val items: List<AttentionItem>,
    val machines: List<MachineTally>,
    val fetchedAt: Long,
) {
    val waiting: Int get() = items.count { it.need == Need.ANSWER }
    val finished: Int get() = items.count { it.need == Need.REVIEW }
    val working: Int get() = machines.sumOf { it.working }
    val total: Int get() = machines.sumOf { it.total }
}

/** Everything the widget, the tile and the notifications are drawn from. */
@Serializable
data class WidgetModel(
    /** False until an instance address has been saved. */
    val configured: Boolean = false,
    /** The last reading that worked; kept through an outage so the widget can say how old it is. */
    val snapshot: Snapshot? = null,
    /** Why the latest attempt failed; null when it worked. */
    val error: String? = null,
)

/**
 * What a shell writes as a terminal title and no harness would: `user@host:path`,
 * a bare path, or nothing. Mirrors `agentTitle` in the web app's `grouping.ts`,
 * so a row is called the same thing on the widget as in the list.
 */
private val SHELL_TITLE = Regex("""^(?:[\w.-]+@[\w.-]+(?::.*)?|~(?:/.*)?|/.*)$""")

fun agentTitle(agent: Agent): String {
    val named = agent.title.trim()
    if (named.isNotEmpty() && !SHELL_TITLE.matches(named)) return named
    val workspace = agent.workspaceLabel.trim()
    if (workspace.isNotEmpty() && !SHELL_TITLE.matches(workspace)) return workspace
    return agent.agent.trim().ifEmpty { agent.paneId }
}

/** A sub-agent reports to its parent, so its own `done` is not news. Mirrors `familyStatus`. */
private fun familyStatus(agent: Agent): String =
    if (agent.parentPaneId != null && agent.status == "done") "idle" else agent.status

private fun oneLine(text: String): String = text.trim().replace(Regex("""\s+"""), " ")

/**
 * Turn the agent list into the home-screen reading.
 *
 * [read] is the server's read state, or null when it could not be fetched: a
 * finished agent only counts as needing you when bordr can say it is unread,
 * so an unknown read state shows questions alone rather than every finished
 * agent there has ever been.
 */
fun buildSnapshot(agents: List<Agent>, read: Map<String, Long>?, now: Long): Snapshot {
    val items = agents.mapNotNull { agent ->
        val where = listOfNotNull(
            agent.machine?.trim()?.takeIf { it.isNotEmpty() },
            agent.agent.trim().takeIf { it.isNotEmpty() },
        ).joinToString(" · ")
        when {
            agent.status == "blocked" -> AttentionItem(
                paneId = agent.paneId,
                title = agentTitle(agent),
                need = Need.ANSWER,
                line = agent.picker?.question?.let(::oneLine)?.takeIf { it.isNotEmpty() }
                    ?: "Waiting on you",
                where = where,
                seq = agent.seq,
            )

            familyStatus(agent) == "done" && read != null && (read[agent.paneId] ?: 0) < agent.seq ->
                AttentionItem(
                    paneId = agent.paneId,
                    title = agentTitle(agent),
                    need = Need.REVIEW,
                    line = "Finished",
                    where = where,
                    seq = agent.seq,
                )

            else -> null
        }
    }
        // Questions before finished work; within each, the most recent change first.
        .sortedWith(compareBy<AttentionItem> { it.need.ordinal }.thenByDescending { it.seq })

    // bordr's own machine first, then the others in the order the server listed them.
    val names = (listOf("") + agents.map { it.machine?.trim().orEmpty() }).distinct()
    val needs = items.associateBy { it.paneId }
    val machines = names.mapNotNull { name ->
        val mine = agents.filter { it.machine?.trim().orEmpty() == name }
        if (mine.isEmpty()) return@mapNotNull null
        MachineTally(
            name = name,
            waiting = mine.count { needs[it.paneId]?.need == Need.ANSWER },
            finished = mine.count { needs[it.paneId]?.need == Need.REVIEW },
            working = mine.count { it.status == "working" },
            total = mine.size,
        )
    }
    return Snapshot(items = items, machines = machines, fetchedAt = now)
}

/** The page that opens an agent's conversation. */
fun conversationPath(paneId: String): String = "/a/" + encodeSegment(paneId)

/**
 * Percent-encode one path segment.
 *
 * A pane address is `w3:p1`, or `machine~w3:p1` on another machine (see
 * `src/lib/server/herdr/address.ts`). Both `:` and `~` are legal in a path
 * segment and are left alone, so the address opened here is byte for byte the
 * link the web app writes for the same agent. Anything else outside the
 * unreserved set is escaped; a slash above all, which would split the segment.
 */
fun encodeSegment(segment: String): String = buildString {
    for (byte in segment.toByteArray(Charsets.UTF_8)) {
        val char = byte.toInt().toChar()
        if (char in 'a'..'z' || char in 'A'..'Z' || char in '0'..'9' || char in "-._~:") append(char)
        else append('%').append("%02X".format(byte.toInt() and 0xFF))
    }
}
