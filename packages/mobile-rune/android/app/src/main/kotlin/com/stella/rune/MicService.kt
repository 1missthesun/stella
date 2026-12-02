package com.stella.rune

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Keeps dictation recording while Stella isn't on screen, like a voice memo: Android gives an app in
 * the background only silence from the microphone (and, from Android 15, no network) unless it runs a
 * foreground service of type `microphone`, which shows its notification for as long as it runs.
 * Mic.kt starts it the moment the recorder runs (always from the app in front, as Android requires)
 * and stops it when dictation ends. The notification's Stop ends dictation the way the composer's
 * check does: what was said is kept and transcribed.
 */
class MicService : Service() {
  companion object {
    private const val CHANNEL = "dictation"
    private const val NOTIFICATION_ID = 0x5D1C
    private const val ACTION_STOP = "com.stella.rune.mic.STOP"

    fun start(ctx: Context) {
      try {
        ctx.startForegroundService(Intent(ctx, MicService::class.java))
      } catch (t: Throwable) {
        // Recording still works while the app is in front; only leaving it would silence the microphone.
        AppLog.write("warn", "[mic] couldn't keep recording in the background: ${t.message}")
      }
    }

    fun stop(ctx: Context) {
      ctx.stopService(Intent(ctx, MicService::class.java))
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      Mic.stopFromNotification()
      return START_NOT_STICKY
    }
    try {
      startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
    } catch (t: Throwable) {
      AppLog.write("warn", "[mic] foreground service refused: ${t.message}")
      stopSelf()
      return START_NOT_STICKY
    }
    // Dictation ended before the service came up.
    if (!Mic.isRecording) stopSelf()
    return START_NOT_STICKY
  }

  /** The app's task swiped away while recording: the recording goes with it. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    Mic.stopFromNotification()
    super.onTaskRemoved(rootIntent)
  }

  private fun notification(): Notification {
    val nm = getSystemService(NotificationManager::class.java)
    if (nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Dictation", NotificationManager.IMPORTANCE_LOW).apply {
        setShowBadge(false)
      })
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
    }
    val openIntent = open?.let { PendingIntent.getActivity(this, 1, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
    val stopIntent = PendingIntent.getService(this, 2, Intent(this, MicService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_stella)
      .setContentTitle("Stella is listening")
      // The time recorded so far, counting up.
      .setUsesChronometer(true)
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setContentIntent(openIntent)
      .addAction(0, "Stop", stopIntent)
      .build()
  }
}
