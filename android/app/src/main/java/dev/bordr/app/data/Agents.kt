package dev.bordr.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * One row of bordr's `GET /api/agents`, cut down to what a home screen can show.
 *
 * Every field but the pane has a default: the server adds fields freely, and
 * an older or newer bordr must still parse rather than blank the widget.
 */
@Serializable
data class Agent(
    val paneId: String,
    val agent: String = "",
    val title: String = "",
    val status: String = "unknown",
    val seq: Long = 0,
    /** The machine this agent runs on; absent for the one bordr itself is on. */
    val machine: String? = null,
    val workspaceLabel: String = "",
    val parentPaneId: String? = null,
    val picker: Picker? = null,
)

/** The question a blocked agent is asking. */
@Serializable
data class Picker(val question: String = "")

@Serializable
private data class AgentsEnvelope(
    /** Null when the key is missing, which is how an answer from something else is told apart. */
    val agents: List<Agent>? = null,
    val error: String? = null,
)

/** Why a fetch gave nothing to show, in words fit for the widget. */
class BordrUnavailable(message: String) : Exception(message)

object BordrJson {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
        isLenient = true
    }

    /**
     * Read the answer to `GET /api/agents`.
     *
     * bordr answers 503 with a JSON `error` when herdr is down, and with a
     * plain-text reason when it refuses the hostname or the caller. Each is
     * worth showing as it is: it is the thing the person has to fix.
     */
    fun agents(status: Int, body: String): List<Agent> {
        val envelope = runCatching { json.decodeFromString<AgentsEnvelope>(body) }.getOrNull()
        val agents = envelope?.agents
        if (status == 200 && agents != null) return agents
        val reason = envelope?.error?.takeIf { it.isNotBlank() }
            ?: body.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("<") }
            ?: "bordr answered $status"
        throw BordrUnavailable(reason.take(160))
    }

    /** `GET /api/read-state`: how far each pane has been read, by pane id. */
    fun readState(body: String): Map<String, Long> =
        runCatching { json.decodeFromString<Map<String, Long>>(body) }.getOrDefault(emptyMap())

    private val asking = MapSerializer(String.serializer(), String.serializer())

    fun encodeAsking(value: Map<String, String>): String = json.encodeToString(asking, value)

    fun decodeAsking(text: String): Map<String, String> =
        runCatching { json.decodeFromString(asking, text) }.getOrDefault(emptyMap())

    fun encode(model: WidgetModel): String = json.encodeToString(WidgetModel.serializer(), model)

    fun decode(text: String): WidgetModel? =
        runCatching { json.decodeFromString(WidgetModel.serializer(), text) }.getOrNull()
}
