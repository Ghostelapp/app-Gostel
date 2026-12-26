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
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import android.content.pm.ServiceInfo

class GhostelActiveCallService : Service() {
  private var promotedTicket: GhostelCallLifecycle.Ticket? = null
  override fun onCreate() {
    super.onCreate()
    ensureChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val ticket = lifecycle.current
    if (ticket == null || intent?.getStringExtra(EXTRA_CALL_ID) != ticket.callId ||
      intent?.getLongExtra(EXTRA_GENERATION, -1L) != ticket.generation) {
      // A stale start must not stop a different, currently leased service.
      if (ticket == null) stopSelf(startId)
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
    } catch (e: Exception) {
      android.util.Log.w("GhostelCallService", "Microphone foreground promotion failed", e)
      fail(ticket)
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (lifecycle.isTerminal(ticket.callId)) {
      fail(ticket)
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (lifecycle.promoted(ticket)) {
      promotedTicket = ticket
      resolveWaiters(true)
    }
    // A restarted service cannot restore the lost WebRTC session by itself.
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    // Destruction of an old service instance must never release a new lease.
    promotedTicket?.let { fail(it) }
    super.onDestroy()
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
    private val main = Handler(Looper.getMainLooper())
    private val lifecycle = GhostelCallLifecycle { SystemClock.elapsedRealtime() }
    private val waiters = mutableListOf<(Boolean) -> Unit>()
    private const val START_TIMEOUT_MS = 4_000L
    const val EXTRA_CALL_ID = "call_id"
    const val EXTRA_PEER_NAME = "peer_name"
    private const val EXTRA_GENERATION = "generation"

    private fun resolveWaiters(ok: Boolean) {
      val pending = waiters.toList()
      waiters.clear()
      pending.forEach { callback -> runCatching { callback(ok) } }
    }

    private fun fail(ticket: GhostelCallLifecycle.Ticket) {
      if (lifecycle.release(ticket)) resolveWaiters(false)
    }

    // Serialize bridge starts, FCM stops, and Android service callbacks on main.
    fun startForCall(context: Context, callId: String, peerName: String, done: (Boolean) -> Unit) {
      val app = context.applicationContext
      main.post {
        val existing = lifecycle.current
        val ticket = lifecycle.request(callId)
        if (ticket == null) { done(false); return@post }
        if (lifecycle.foreground) { done(true); return@post }
        if (waiters.size >= 16) { done(false); return@post }
        waiters.add(done)
        if (existing != null) return@post
        val intent = Intent(app, GhostelActiveCallService::class.java).apply {
          putExtra(EXTRA_CALL_ID, ticket.callId)
          putExtra(EXTRA_GENERATION, ticket.generation)
          putExtra(EXTRA_PEER_NAME, peerName)
        }
        try {
          ContextCompat.startForegroundService(app, intent)
        } catch (_: Exception) {
          fail(ticket)
          return@post
        }
        main.postDelayed({
          if (lifecycle.current == ticket && !lifecycle.foreground) {
            fail(ticket)
            runCatching { app.stopService(Intent(app, GhostelActiveCallService::class.java)) }
          }
        }, START_TIMEOUT_MS)
      }
    }

    fun suppressIncoming(callId: String): Boolean = lifecycle.suppressIncoming(callId)

    fun applyControl(context: Context, callId: String, action: String) {
      val normalized = GhostelCallLifecycle.controlAction(action) ?: return
      lifecycle.recordControl(callId, normalized)
      if (normalized != "accepted") stopForCall(context, callId)
    }

    fun stopForCall(context: Context, callId: String, done: (Boolean) -> Unit = {}) {
      val app = context.applicationContext
      main.post {
        // Also release the matching lock-screen window when there was no FGS
        // lease (for example an incoming call cancelled before being answered).
        MainActivity.closeIncomingCallWindow(callId)
        val ticket = lifecycle.forCall(callId)
        if (ticket == null) { done(false); return@post }
        fail(ticket)
        val stopped = runCatching { app.stopService(Intent(app, GhostelActiveCallService::class.java)) }.isSuccess
        done(stopped)
      }
    }
    private const val CHANNEL_ID = "ghostel_active_calls_v1"
    private const val NOTIFICATION_ID = 9471
  }
}
