package dev.bordr.app.notify

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import dev.bordr.app.MainActivity
import dev.bordr.app.R

/** Puts an [AlertPlan] on the phone as notifications that open the app. */
object Notifier {
    private const val CHANNEL = "agents-waiting"
    private const val GROUP = "dev.bordr.app.WAITING"
    private const val SUMMARY_TAG = "summary"

    /** One id for every notification; the tag (the pane) is what tells them apart. */
    private const val ID = 1

    fun apply(context: Context, plan: AlertPlan, enabled: Boolean) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        for (paneId in plan.cancel) manager.cancel(paneId, ID)
        if (plan.asking.isEmpty()) manager.cancel(SUMMARY_TAG, ID)
        if (!enabled || plan.post.isEmpty() || !manager.areNotificationsEnabled()) return

        ensureChannel(manager)
        for (alert in plan.post) {
            val notification = Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_bordr)
                .setColor(context.getColor(R.color.blocked))
                .setContentTitle(alert.title)
                .setContentText(alert.text.lineSequence().first())
                .setStyle(Notification.BigTextStyle().bigText(alert.text))
                .setContentIntent(open(context, alert.path))
                .setCategory(Notification.CATEGORY_STATUS)
                .setAutoCancel(true)
                .setGroup(GROUP)
                .build()
            manager.notify(alert.paneId, ID, notification)
        }

        // Android folds a group under its summary, and a tap on the summary
        // must go somewhere useful: the list, where blocked agents sit on top.
        if (plan.asking.size > 1) {
            val summary = Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_bordr)
                .setColor(context.getColor(R.color.blocked))
                .setContentTitle("${plan.asking.size} agents need you")
                .setContentIntent(open(context, "/"))
                .setAutoCancel(true)
                .setGroup(GROUP)
                .setGroupSummary(true)
                .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
                .build()
            manager.notify(SUMMARY_TAG, ID, summary)
        }
    }

    private fun ensureChannel(manager: NotificationManager) {
        val channel = NotificationChannel(CHANNEL, "Agents waiting", NotificationManager.IMPORTANCE_HIGH)
        channel.description = "An agent has stopped on a question only you can answer."
        manager.createNotificationChannel(channel)
    }

    private fun open(context: Context, path: String): PendingIntent = PendingIntent.getActivity(
        context,
        0,
        MainActivity.open(context, path),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}
