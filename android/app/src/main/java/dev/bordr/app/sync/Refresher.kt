package dev.bordr.app.sync

import android.content.Context
import androidx.glance.appwidget.updateAll
import dev.bordr.app.data.BordrClient
import dev.bordr.app.data.BordrUnavailable
import dev.bordr.app.data.Store
import dev.bordr.app.data.WidgetModel
import dev.bordr.app.data.buildSnapshot
import dev.bordr.app.notify.Notifier
import dev.bordr.app.notify.planAlerts
import dev.bordr.app.widget.AttentionWidget
import dev.bordr.app.widget.WidgetFeed
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** One reading of the instance, written everywhere it is shown. */
object Refresher {
    suspend fun refresh(context: Context): WidgetModel {
        val app = context.applicationContext
        val store = Store(app)
        val instance = store.instance
        val previous = store.model

        val model = if (instance == null) WidgetModel(configured = false) else withContext(Dispatchers.IO) {
            try {
                val client = BordrClient(instance)
                val agents = client.agents()
                val snapshot = buildSnapshot(agents, client.readState(), System.currentTimeMillis())
                WidgetModel(configured = true, snapshot = snapshot, error = null)
            } catch (unavailable: BordrUnavailable) {
                // Keep the last good reading: the widget marks it as old.
                WidgetModel(configured = true, snapshot = previous.snapshot, error = unavailable.message)
            }
        }
        store.model = model

        // Only a reading that worked can say a question is new or gone. An
        // outage must neither ring the phone nor clear what is still waiting.
        val snapshot = model.snapshot
        if (model.error == null && snapshot != null) {
            val plan = planAlerts(store.asking, snapshot)
            store.asking = plan.asking
            Notifier.apply(app, plan, enabled = store.alerts)
        }

        WidgetFeed.model.value = model
        AttentionWidget().updateAll(app)
        return model
    }
}
