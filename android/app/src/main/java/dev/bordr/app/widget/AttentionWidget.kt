package dev.bordr.app.widget

import android.content.Context
import android.text.format.DateFormat
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.provideContent
import dev.bordr.app.data.Store
import dev.bordr.app.data.WidgetModel
import dev.bordr.app.data.widgetView
import dev.bordr.app.sync.RefreshWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import java.util.Date

/**
 * The latest reading, for widgets that are already on screen.
 *
 * Glance keeps a widget's composition alive for a while after drawing it, and
 * a live composition only redraws when something it observes changes. A fresh
 * one starts from the stored reading instead, so both paths show the same thing.
 */
object WidgetFeed {
    val model = MutableStateFlow<WidgetModel?>(null)
}

/** Which machines and sessions need you, at a glance. One widget that redraws as it is resized. */
class AttentionWidget : GlanceAppWidget() {
    override val sizeMode: SizeMode = SizeMode.Responsive(WidgetSizes.ALL)

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val stored = withContext(Dispatchers.IO) { Store(context).model }
        provideContent {
            val live by WidgetFeed.model.collectAsState()
            val size = LocalSize.current
            val clock = clockFor(LocalContext.current)
            WidgetContent(widgetView(live ?: stored, WidgetSizes.rowsFor(size), clock), size)
        }
    }
}

object WidgetSizes {
    /** One line: the count and a word. */
    val COMPACT = DpSize(110.dp, 40.dp)

    /** The headline and the most urgent agent. */
    val ONE = DpSize(220.dp, 110.dp)

    // Each height is what its rows add up to: 20 of padding, a 22 headline,
    // an 18 breakdown, a 15 footer, and 41 for every agent. Measured against
    // the rendered images, where a size that is too generous clips its last row.
    val TWO = DpSize(220.dp, 160.dp)
    val THREE = DpSize(220.dp, 210.dp)
    val FIVE = DpSize(220.dp, 290.dp)

    val ALL = setOf(COMPACT, ONE, TWO, THREE, FIVE)

    /** How many agents a widget this tall can list without clipping the last one. */
    fun rowsFor(size: DpSize): Int = when {
        size.height >= FIVE.height -> 5
        size.height >= THREE.height -> 3
        size.height >= TWO.height -> 2
        size.height >= ONE.height -> 1
        else -> 0
    }
}

/** The phone's own idea of a clock time: 19:52, or 7:52 pm where that is the habit. */
fun clockFor(context: Context): (Long) -> String {
    val format = DateFormat.getTimeFormat(context)
    return { millis -> format.format(Date(millis)) }
}

class AttentionWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = AttentionWidget()

    /** The first widget on the home screen is what makes background readings worth scheduling. */
    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        RefreshWorker.schedule(context)
        RefreshWorker.refreshNow(context)
    }
}

/** The refresh button: ask for a reading now instead of waiting for the next scheduled one. */
class RefreshAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        RefreshWorker.refreshNow(context)
    }
}
