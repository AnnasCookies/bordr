package dev.bordr.app

import android.app.Activity
import android.content.Context
import android.os.Looper
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import androidx.compose.ui.unit.DpSize
import androidx.glance.appwidget.ExperimentalGlanceRemoteViewsApi
import androidx.glance.appwidget.GlanceRemoteViews
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bordr.app.data.BordrJson
import dev.bordr.app.data.WidgetModel
import dev.bordr.app.data.buildSnapshot
import dev.bordr.app.data.widgetView
import dev.bordr.app.widget.WidgetContent
import dev.bordr.app.widget.WidgetSizes
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Draws the real widget to PNG files, with no phone and no emulator.
 *
 * Glance turns the composable into the same RemoteViews a launcher would be
 * handed, Robolectric inflates them with Android's own code, and Roborazzi
 * captures the pixels. The images land in `app/build/outputs/widget/`.
 *
 * Look at them after changing the layout: a size whose rows no longer fit
 * shows up here as a clipped last row, which no assertion below would catch.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class WidgetRenderTest {
    private val agents = BordrJson.agents(200, AGENTS_JSON)
    private val busy = buildSnapshot(agents, read = emptyMap(), now = 0)
    private val calm = buildSnapshot(agents.filter { it.status == "working" || it.parentPaneId != null }, read = emptyMap(), now = 0)

    @OptIn(ExperimentalGlanceRemoteViewsApi::class)
    private fun render(name: String, size: DpSize, model: WidgetModel) {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val view = widgetView(model, WidgetSizes.rowsFor(size)) { "19:52" }
        val remoteViews = runBlocking {
            GlanceRemoteViews().compose(context, size) { WidgetContent(view, size) }.remoteViews
        }

        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val density = activity.resources.displayMetrics.density
        // A wallpaper-coloured margin, so the card's rounded corners have something to show against.
        val wallpaper = FrameLayout(activity)
        wallpaper.setBackgroundColor(0xFF24324A.toInt())
        val margin = (16 * density).toInt()
        wallpaper.setPadding(margin, margin, margin, margin)
        val widget = remoteViews.apply(activity, wallpaper)
        wallpaper.addView(
            widget,
            FrameLayout.LayoutParams((size.width.value * density).toInt(), (size.height.value * density).toInt()),
        )
        activity.setContentView(wallpaper, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        shadowOf(Looper.getMainLooper()).idle()

        val file = File("build/outputs/widget/$name.png")
        file.parentFile?.mkdirs()
        wallpaper.captureRoboImage(file.path)
        assertTrue("$name was not drawn", file.length() > 1_000)
    }

    @Test
    fun `agents waiting, three listed`() =
        render("attention-tall", WidgetSizes.THREE, WidgetModel(configured = true, snapshot = busy))

    /** Seven waiting at the tallest size: five rows, "+2 more", and the footer still there under them. */
    @Test
    fun `more agents waiting than the tallest size can list`() {
        val crowd = agents + (1..4).map { number ->
            agents[0].copy(paneId = "w2:p$number", title = "review pull request ${100 + number}", seq = 60L + number)
        }
        val model = WidgetModel(configured = true, snapshot = buildSnapshot(crowd, read = emptyMap(), now = 0))
        render("attention-large", WidgetSizes.FIVE, model)
    }

    @Test
    fun `agents waiting, two listed`() =
        render("attention-two", WidgetSizes.TWO, WidgetModel(configured = true, snapshot = busy))

    @Test
    fun `agents waiting, one listed`() =
        render("attention-medium", WidgetSizes.ONE, WidgetModel(configured = true, snapshot = busy))

    @Test
    fun `agents waiting, one row high`() =
        render("attention-compact", WidgetSizes.COMPACT, WidgetModel(configured = true, snapshot = busy))

    @Test
    fun `all quiet`() =
        render("quiet-medium", WidgetSizes.ONE, WidgetModel(configured = true, snapshot = calm))

    @Test
    fun `all quiet, one row high`() =
        render("quiet-compact", WidgetSizes.COMPACT, WidgetModel(configured = true, snapshot = calm))

    @Test
    fun `unreachable, with the last reading kept`() = render(
        "offline-tall",
        WidgetSizes.THREE,
        WidgetModel(configured = true, snapshot = busy, error = "No answer in 8s. Is Tailscale connected?"),
    )

    @Test
    fun `not set up yet`() =
        render("setup-medium", WidgetSizes.ONE, WidgetModel(configured = false))
}
