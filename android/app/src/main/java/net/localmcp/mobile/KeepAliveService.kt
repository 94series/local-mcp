package net.localmcp.mobile

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

class KeepAliveService : Service() {
    private lateinit var notificationHelper: NotificationHelper

    override fun onCreate() {
        super.onCreate()
        notificationHelper = NotificationHelper(this).also { it.ensureChannels() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_EXIT -> {
                isRunning = false
                stopForegroundCompat()
                onExitRequestedListener?.invoke()
                stopSelf()
                return START_NOT_STICKY
            }
        }

        val statusText = intent?.getStringExtra(EXTRA_STATUS_TEXT)?.trim().orEmpty()
        val notification = notificationHelper.buildKeepAliveNotification(statusText)
        try {
            val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
            } else {
                0
            }
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType)
            isRunning = true
        } catch (_: Exception) {
            isRunning = false
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        isRunning = false
        stopForegroundCompat()
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isRunning = false
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun stopForegroundCompat() {
        isRunning = false
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
    }

    companion object {
        const val ACTION_START = "net.localmcp.mobile.action.KEEP_ALIVE_START"
        const val ACTION_STOP = "net.localmcp.mobile.action.KEEP_ALIVE_STOP"
        const val ACTION_EXIT = "net.localmcp.mobile.action.KEEP_ALIVE_EXIT"
        const val EXTRA_STATUS_TEXT = "status_text"
        const val NOTIFICATION_ID = 9001

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var onExitRequestedListener: (() -> Unit)? = null

        fun start(context: Context, statusText: String = "") {
            val appCtx = context.applicationContext
            val intent = Intent(appCtx, KeepAliveService::class.java).apply {
                action = ACTION_START
                if (statusText.isNotBlank()) {
                    putExtra(EXTRA_STATUS_TEXT, statusText)
                }
            }
            try {
                ContextCompat.startForegroundService(appCtx, intent)
            } catch (_: Exception) {
            }
        }

        fun stop(context: Context) {
            val appCtx = context.applicationContext
            if (!isRunning) return
            val intent = Intent(appCtx, KeepAliveService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                appCtx.startService(intent)
            } catch (_: Exception) {
                try {
                    appCtx.stopService(Intent(appCtx, KeepAliveService::class.java))
                } catch (_: Exception) {
                }
            }
        }
    }
}
