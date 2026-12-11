package dev.bordr.app.widget

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import dev.bordr.app.MainActivity
import dev.bordr.app.R
import dev.bordr.app.data.Need
import dev.bordr.app.data.Tone
import dev.bordr.app.data.WidgetRow
import dev.bordr.app.data.WidgetView

/**
 * The web app's dark palette. The widget is dark on every wallpaper: it sits
 * among other people's widgets, and a card that flips with the system theme
 * would stop looking like bordr half the day.
 */
private object Palette {
    val ink = ColorProvider(Color(0xFFE5E5E5))
    val muted = ColorProvider(Color(0xFFA3A3A3))
    val faint = ColorProvider(Color(0xFF737373))
    val blocked = ColorProvider(Color(0xFFF59E0B))
    val done = ColorProvider(Color(0xFF22C55E))
    val offline = ColorProvider(Color(0xFFF87171))
}

private fun toneColour(tone: Tone): ColorProvider = when (tone) {
    Tone.ATTENTION -> Palette.blocked
    Tone.QUIET -> Palette.done
    Tone.OFFLINE -> Palette.offline
    Tone.SETUP -> Palette.muted
}

private fun needColour(need: Need): ColorProvider = when (need) {
    Need.ANSWER -> Palette.blocked
    Need.REVIEW -> Palette.done
}

@Composable
fun WidgetContent(view: WidgetView, size: DpSize) {
    val context = LocalContext.current
    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(ImageProvider(R.drawable.widget_background))
            .clickable(actionStartActivity(MainActivity.open(context, "/"))),
    ) {
        if (size.height < WidgetSizes.ONE.height) Compact(view) else Full(view, size)
    }
}

/** A single line for a one-row widget: the mark, the number, a word. */
@Composable
private fun Compact(view: WidgetView) {
    Row(
        modifier = GlanceModifier.fillMaxSize().padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Mark(view.tone)
        Spacer(GlanceModifier.width(6.dp))
        // Only a live count is a number worth showing large: a zero says less
        // than "all quiet", and an old count beside "offline" reads as current.
        if (view.tone == Tone.ATTENTION && view.count != null) {
            Text(
                text = view.count.toString(),
                style = TextStyle(color = toneColour(view.tone), fontSize = 20.sp, fontWeight = FontWeight.Bold),
                maxLines = 1,
            )
            Spacer(GlanceModifier.width(5.dp))
        }
        // Short enough to fit two cells: the narrowest size has about 60dp for words.
        Text(
            text = when (view.tone) {
                Tone.ATTENTION -> "waiting"
                Tone.QUIET -> "all quiet"
                Tone.OFFLINE -> "offline"
                Tone.SETUP -> "set up"
            },
            style = TextStyle(color = Palette.muted, fontSize = 12.sp),
            maxLines = 1,
        )
    }
}

@Composable
private fun Full(view: WidgetView, size: DpSize) {
    // At the shortest size the breakdown gives its line to the agent: the
    // rail's colour already says whether that agent is asking or finished.
    val breakdown = view.rows.isEmpty() || size.height >= WidgetSizes.TWO.height
    // Glance draws a container's first ten children and silently drops the
    // rest, which is how the footer once vanished from the taller sizes. So
    // the headline and breakdown share one child and each agent is exactly
    // one: five agents, the spring and the footer come to eight.
    Column(modifier = GlanceModifier.fillMaxSize().padding(horizontal = 14.dp, vertical = 10.dp)) {
        Column(modifier = GlanceModifier.fillMaxWidth()) {
            Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Mark(view.tone)
                Spacer(GlanceModifier.width(8.dp))
                Text(
                    text = view.headline,
                    style = TextStyle(color = Palette.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold),
                    maxLines = 1,
                    modifier = GlanceModifier.defaultWeight(),
                )
                Image(
                    provider = ImageProvider(R.drawable.ic_refresh),
                    contentDescription = "Refresh",
                    colorFilter = ColorFilter.tint(Palette.faint),
                    modifier = GlanceModifier.size(20.dp).clickable(actionRunCallback<RefreshAction>()),
                )
            }
            if (breakdown) {
                Spacer(GlanceModifier.height(2.dp))
                Text(
                    text = view.detail,
                    style = TextStyle(color = Palette.muted, fontSize = 12.sp),
                    // An outage's reason is the one detail worth a second line.
                    maxLines = if (view.tone == Tone.OFFLINE && view.rows.isEmpty()) 3 else 1,
                )
            }
        }

        for (row in view.rows) AgentRow(row)

        Spacer(GlanceModifier.defaultWeight())
        val left = listOfNotNull(
            view.more.takeIf { it > 0 }?.let { "+$it more" },
            view.machines.takeIf { it.isNotEmpty() }?.joinToString(" · "),
        ).joinToString(" · ")
        if (left.isNotEmpty() || view.updated.isNotEmpty()) {
            Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = left,
                    style = TextStyle(color = Palette.faint, fontSize = 11.sp),
                    maxLines = 1,
                    modifier = GlanceModifier.defaultWeight(),
                )
                Text(
                    text = view.updated,
                    style = TextStyle(color = Palette.faint, fontSize = 11.sp),
                    maxLines = 1,
                )
            }
        }
    }
}

/** One agent: a coloured rail for why it is here, its name, and what it wants. Opens its conversation. */
@Composable
private fun AgentRow(row: WidgetRow) {
    val context = LocalContext.current
    Row(
        // The gap above is padding, not a spacer, so a row stays a single child of the column.
        modifier = GlanceModifier
            .fillMaxWidth()
            .padding(top = 8.dp)
            .clickable(actionStartActivity(MainActivity.open(context, row.path))),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(modifier = GlanceModifier.width(3.dp).height(30.dp).background(needColour(row.need))) {}
        Spacer(GlanceModifier.width(9.dp))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Text(
                text = row.title,
                style = TextStyle(color = Palette.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                maxLines = 1,
            )
            Text(
                text = row.line,
                style = TextStyle(color = Palette.muted, fontSize = 11.sp),
                maxLines = 1,
            )
        }
    }
}

/** bordr's collie, tinted with the widget's mood. */
@Composable
private fun Mark(tone: Tone) {
    Image(
        provider = ImageProvider(R.drawable.ic_stat_bordr),
        contentDescription = null,
        colorFilter = ColorFilter.tint(toneColour(tone)),
        modifier = GlanceModifier.size(20.dp),
    )
}
