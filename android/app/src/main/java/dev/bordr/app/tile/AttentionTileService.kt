package dev.bordr.app.tile

import android.app.PendingIntent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import dev.bordr.app.MainActivity
import dev.bordr.app.data.Store
import dev.bordr.app.data.Tone
import dev.bordr.app.data.tileLabel
import dev.bordr.app.data.widgetView
import dev.bordr.app.sync.RefreshWorker
import dev.bordr.app.widget.clockFor

/**
 * A quick-settings tile: how many agents need you, from the notification
 * shade, lit when the answer is not zero. Tapping it opens the list.
 */
class AttentionTileService : TileService() {
    /** Called each time the shade opens: show the stored reading at once, and ask for a newer one. */
    override fun onStartListening() {
        super.onStartListening()
        val tile = qsTile ?: return
        val view = widgetView(Store(this).model, maxRows = 0, clockFor(this))
        tile.state = if (view.tone == Tone.ATTENTION) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        tile.contentDescription = view.headline
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) tile.subtitle = tileLabel(view)
        tile.updateTile()
        RefreshWorker.refreshNow(this)
    }

    override fun onClick() {
        super.onClick()
        val intent = MainActivity.open(this, "/")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // Android 14 refuses the plain-intent form for apps that target it.
            startActivityAndCollapse(
                PendingIntent.getActivity(
                    this,
                    0,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        } else {
            @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated")
            startActivityAndCollapse(intent)
        }
    }
}
