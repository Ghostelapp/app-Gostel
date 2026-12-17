package app.ghostel

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.content.pm.ServiceInfo

class GhostelActiveCallService : Service() {
  override fun onCreate() {
    super.onCreate()
    ensureChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.getStringExtra(EXTRA_CALL_ID) != requestedCallId || requestedCallId == null) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    val peerName = intent?.getStringExtra(EXTRA_PEER_NAME).orEmpty().ifBlank { "ghostel.app" }
    val openAppIntent = Intent(this, MainActivity::class.java).apply {
      this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingIntent = PendingIntent.getActivity(
      this,
      NOTIFICATION_ID,
      openAppIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    val notification = builder
      .setSmallIcon(android.R.drawable.sym_call_outgoing)
      .setContentTitle("ghostel.app")
      .setContentText("Aktywne połączenie z $peerName")
      .setCategory(Notification.CATEGORY_CALL)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(pendingIntent)
      .build()

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: SecurityException) {
      android.util.Log.e("GhostelCallService", "Microphone foreground service denied", e)
      stopSelf(startId)
      return START_NOT_STICKY
    }
    // A restarted service cannot restore the lost WebRTC session by itself.
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    manager.createNotificationChannel(
      NotificationChannel(
        CHANNEL_ID,
        "Active ghostel.app calls",
        NotificationManager.IMPORTANCE_LOW
      ).apply {
        description = "Keeps an active ghostel.app call running in the background"
        setSound(null, null)
        enableVibration(false)
      }
    )
  }

  companion object {
    @Volatile var requestedCallId: String? = null
    const val EXTRA_CALL_ID = "call_id"
    const val EXTRA_PEER_NAME = "peer_name"
    private const val CHANNEL_ID = "ghostel_active_calls_v1"
    private const val NOTIFICATION_ID = 9471
  }
}
