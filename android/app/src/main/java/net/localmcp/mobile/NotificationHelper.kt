package net.localmcp.mobile

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicInteger

class NotificationHelper(private val context: Context) {
    private val seq = AtomicInteger(1000)

    fun ensureChannels() {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_AGENT_TASKS,
            context.getString(R.string.notif_channel_tasks_name),
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = context.getString(R.string.notif_channel_tasks_desc)
            enableVibration(true)
        }
        manager.createNotificationChannel(channel)

        val updatesChannel = NotificationChannel(
            CHANNEL_AGENT_UPDATES,
            context.getString(R.string.notif_channel_updates_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = context.getString(R.string.notif_channel_updates_desc)
            setSound(null, null)
            enableVibration(false)
        }
        manager.createNotificationChannel(updatesChannel)

        val keepAliveChannel = NotificationChannel(
            CHANNEL_KEEP_ALIVE,
            context.getString(R.string.notif_channel_keepalive_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = context.getString(R.string.notif_channel_keepalive_desc)
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
        }
        manager.createNotificationChannel(keepAliveChannel)
    }

    fun buildKeepAliveNotification(statusText: String = ""): android.app.Notification {
        ensureChannels()
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            context,
            9001,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val exitIntent = Intent(context, KeepAliveService::class.java).apply {
            action = KeepAliveService.ACTION_EXIT
        }
        val exitPending = PendingIntent.getService(
            context,
            9002,
            exitIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val body = statusText.ifBlank { context.getString(R.string.notif_keepalive_running) }
        return NotificationCompat.Builder(context, CHANNEL_KEEP_ALIVE)
            .setSmallIcon(R.drawable.ic_stat_localmcp)
            .setColor(0xFFDFB053.toInt())
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText(body)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openPending)
            .addAction(0, context.getString(R.string.notif_keepalive_exit), exitPending)
            .build()
    }

    fun showTaskNotification(title: String, body: String, sessionId: String, kind: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }
        ensureChannels()

        val normalizedKind = kind.trim().lowercase()
        val isUrgent = normalizedKind == "approval" || normalizedKind == "ask_user" || normalizedKind == "error"
        val channelId = if (isUrgent) CHANNEL_AGENT_TASKS else CHANNEL_AGENT_UPDATES

        val launchIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(MainActivity.EXTRA_SESSION_ID, sessionId)
        }
        val rawId = if (sessionId.isNotBlank()) {
            "${if (isUrgent) "urgent" else "update"}:$sessionId".hashCode()
        } else {
            seq.incrementAndGet()
        }
        val notifId = if (rawId == KeepAliveService.NOTIFICATION_ID) rawId + 1 else rawId
        val pendingIntent = PendingIntent.getActivity(
            context,
            notifId,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val priority = if (isUrgent) {
            NotificationCompat.PRIORITY_HIGH
        } else {
            NotificationCompat.PRIORITY_LOW
        }
        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_localmcp)
            .setColor(0xFFDFB053.toInt())
            .setContentTitle(title.ifBlank { context.getString(R.string.app_name) })
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(priority)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
        if (!isUrgent) {
            builder.setSilent(true)
        }
        val notif = builder.build()

        try {
            NotificationManagerCompat.from(context).notify(notifId, notif)
        } catch (_: SecurityException) {
        }
    }

    companion object {
        const val CHANNEL_AGENT_TASKS = "localmcp_agent_tasks"
        const val CHANNEL_AGENT_UPDATES = "localmcp_agent_updates"
        const val CHANNEL_KEEP_ALIVE = "localmcp_keep_alive"
    }
}
