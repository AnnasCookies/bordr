package dev.bordr.app

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.Switch
import android.widget.TextView
import dev.bordr.app.data.BordrClient
import dev.bordr.app.data.BordrUnavailable
import dev.bordr.app.data.InstanceUrl
import dev.bordr.app.data.Store
import dev.bordr.app.data.WidgetModel
import dev.bordr.app.sync.RefreshWorker
import kotlin.concurrent.thread

/**
 * First run, and "change address" ever after: where is your bordr?
 *
 * The address is the only thing the app has to be told. It is checked before
 * it is saved, because a typo here would otherwise surface later as a blank
 * widget with no hint of why.
 */
class SetupActivity : Activity() {
    private lateinit var store: Store
    private lateinit var address: EditText
    private lateinit var alerts: Switch
    private lateinit var status: TextView
    private lateinit var check: Button
    private lateinit var saveAnyway: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        setContentView(R.layout.activity_setup)

        address = findViewById(R.id.setup_address)
        alerts = findViewById(R.id.setup_alerts)
        status = findViewById(R.id.setup_status)
        check = findViewById(R.id.setup_check)
        saveAnyway = findViewById(R.id.setup_save_anyway)

        if (savedInstanceState == null) address.setText(store.instance.orEmpty())
        alerts.isChecked = store.alerts

        check.setOnClickListener { checkThenSave() }
        saveAnyway.setOnClickListener {
            InstanceUrl.normalise(address.text.toString()).onSuccess(::save)
        }
        address.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_DONE) checkThenSave()
            action == EditorInfo.IME_ACTION_DONE
        }

        // Same reason as the main screen: the window runs under the bars and the keyboard.
        findViewById<View>(R.id.setup_root).setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val edges = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime(),
                )
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(
                    insets.systemWindowInsetLeft,
                    insets.systemWindowInsetTop,
                    insets.systemWindowInsetRight,
                    insets.systemWindowInsetBottom,
                )
            }
            insets
        }
    }

    private fun checkThenSave() {
        saveAnyway.visibility = View.GONE
        val instance = InstanceUrl.normalise(address.text.toString()).getOrElse { problem ->
            status.text = problem.message
            return
        }
        address.setText(instance)
        check.isEnabled = false
        status.text = getString(R.string.setup_checking, instance)

        thread(name = "bordr-setup-check") {
            val outcome = try {
                Result.success(BordrClient(instance).agents().size)
            } catch (unavailable: BordrUnavailable) {
                Result.failure<Int>(unavailable)
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                check.isEnabled = true
                outcome.onSuccess { save(instance) }.onFailure { failure ->
                    status.text = getString(R.string.setup_failed, failure.message.orEmpty())
                    // Away from the tailnet is a fine time to set this up; let them.
                    saveAnyway.visibility = View.VISIBLE
                }
            }
        }
    }

    private fun save(instance: String) {
        if (store.instance != instance) {
            // A different bordr has different panes: nothing remembered carries over.
            store.asking = emptyMap()
            store.model = WidgetModel(configured = true)
        }
        store.instance = instance
        store.alerts = alerts.isChecked
        RefreshWorker.schedule(this)
        RefreshWorker.refreshNow(this)
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        )
        finish()
    }
}
