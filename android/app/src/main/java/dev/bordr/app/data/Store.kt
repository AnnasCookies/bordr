package dev.bordr.app.data

import android.content.Context
import android.content.SharedPreferences
import java.security.SecureRandom

/** The little the app remembers: where bordr is, and the last thing it said. */
class Store(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("bordr", Context.MODE_PRIVATE)

    /** The saved instance address, or null before first run. */
    var instance: String?
        get() = prefs.getString(KEY_INSTANCE, null)?.takeIf { it.isNotEmpty() }
        set(value) = prefs.edit().putString(KEY_INSTANCE, value).apply()

    /** Whether a newly blocked agent should raise a notification. */
    var alerts: Boolean
        get() = prefs.getBoolean(KEY_ALERTS, true)
        set(value) = prefs.edit().putBoolean(KEY_ALERTS, value).apply()

    /**
     * A secret only this app knows, made on first use.
     *
     * The launcher activity has to be exported, so any app on the phone can
     * send it an intent. The widget, the tile and the notifications put this
     * token in theirs, and an intent without it cannot choose which page opens.
     */
    val openToken: String
        get() = prefs.getString(KEY_TOKEN, null) ?: ByteArray(16)
            .also(SecureRandom()::nextBytes)
            .joinToString("") { "%02x".format(it) }
            .also { prefs.edit().putString(KEY_TOKEN, it).apply() }

    /** The notification permission is asked for once, not on every launch. */
    var askedToNotify: Boolean
        get() = prefs.getBoolean(KEY_ASKED, false)
        set(value) = prefs.edit().putBoolean(KEY_ASKED, value).apply()

    var model: WidgetModel
        get() = prefs.getString(KEY_MODEL, null)?.let(BordrJson::decode)
            ?: WidgetModel(configured = instance != null)
        set(value) = prefs.edit().putString(KEY_MODEL, BordrJson.encode(value)).apply()

    /** Each pane that was asking at the last reading, and what it asked. */
    var asking: Map<String, String>
        get() = prefs.getString(KEY_ASKING, null)?.let(BordrJson::decodeAsking).orEmpty()
        set(value) = prefs.edit().putString(KEY_ASKING, BordrJson.encodeAsking(value)).apply()

    private companion object {
        const val KEY_INSTANCE = "instance"
        const val KEY_ALERTS = "alerts"
        const val KEY_ASKED = "asked-to-notify"
        const val KEY_MODEL = "model"
        const val KEY_ASKING = "asking"
        const val KEY_TOKEN = "open-token"
    }
}
