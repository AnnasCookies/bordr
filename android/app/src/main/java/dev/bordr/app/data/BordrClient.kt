package dev.bordr.app.data

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * The two reads the home screen needs. Both are plain GETs the web app already
 * makes, so the widget asks nothing of the server that a browser tab does not.
 *
 * No credentials are sent because bordr has none: its boundary is the tailnet,
 * which the phone is on or is not.
 */
class BordrClient(private val instance: String) {
    private data class Answer(val status: Int, val body: String)

    private fun get(path: String): Answer {
        val connection = URL(instance + path).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.setRequestProperty("accept", "application/json")
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            return Answer(status, body)
        } finally {
            connection.disconnect()
        }
    }

    /** Every agent on every linked machine. Throws [BordrUnavailable] with a reason worth showing. */
    fun agents(): List<Agent> {
        val answer = try {
            get("/api/agents")
        } catch (failure: IOException) {
            throw BordrUnavailable(describe(failure))
        }
        return BordrJson.agents(answer.status, answer.body)
    }

    /** How far each pane has been read, or null when bordr would not say. */
    fun readState(): Map<String, Long>? = try {
        val answer = get("/api/read-state")
        if (answer.status == 200) BordrJson.readState(answer.body) else null
    } catch (failure: IOException) {
        null
    }

    private fun describe(failure: IOException): String = when (failure) {
        is java.net.UnknownHostException -> "No such host. Is Tailscale connected on this phone?"
        is java.net.SocketTimeoutException -> "No answer in ${TIMEOUT_MS / 1000}s. Is Tailscale connected?"
        is java.net.ConnectException -> "Connection refused. Is bordr running?"
        is javax.net.ssl.SSLException -> "The secure connection failed: ${failure.message.orEmpty()}".take(160)
        else -> (failure.message ?: failure.javaClass.simpleName).take(160)
    }

    private companion object {
        const val TIMEOUT_MS = 8_000
    }
}
