package com.frog755.dshnative

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

class TetherMonitorService : Service() {
  companion object {
    const val CHANNEL_ID = "tether-monitor"
    const val NOTIFICATION_ID = 42001
    const val ACTION_REFRESH_MCP = "com.frog755.dshnative.ACTION_REFRESH_MCP"
    const val ACTION_TOGGLE_KILL_SWITCH = "com.frog755.dshnative.ACTION_TOGGLE_KILL_SWITCH"

    @Volatile
    var isRunning: Boolean = false
      private set
  }

  private var mcpWorker: TetherMcpWorker? = null
  @Volatile
  private var statusLine: String = "保持连接以实时接收任务、审批与远程 MCP 指令"

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    mcpWorker = TetherMcpWorker(applicationContext) { text ->
      statusLine = text
      updateNotification()
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureChannel()
    when (intent?.action) {
      ACTION_TOGGLE_KILL_SWITCH -> {
        mcpWorker?.let { w ->
          val nextKill = !w.policy.killSwitch
          w.policy.killSwitch = nextKill
          statusLine = if (nextKill) "MCP 节点已熔断暂停" else "MCP 节点正在恢复..."
          w.reconnect()
        }
      }
      ACTION_REFRESH_MCP -> {
        mcpWorker?.reconnect()
      }
    }

    val notification = buildNotification()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
      )
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }

    isRunning = true
    mcpWorker?.start()
    return START_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    // Android 15 graceful timeout handler to avoid ForegroundServiceDidNotStopInTimeException
    stopSelf()
  }

  override fun onDestroy() {
    isRunning = false
    mcpWorker?.stop()
    mcpWorker = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val existing = manager.getNotificationChannel(CHANNEL_ID)
      if (existing == null) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "Tether 后台保活与 MCP 节点",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "保持后台监听以接收任务完成、审批与 DSH 远程 MCP 工具指令"
          setShowBadge(false)
          enableVibration(false)
          setSound(null, null)
        }
        manager.createNotificationChannel(channel)
      }
    }
  }

  private fun updateNotification() {
    if (!isRunning) return
    try {
      val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.notify(NOTIFICATION_ID, buildNotification())
    } catch (_: Exception) {}
  }

  private fun buildNotification(): Notification {
    val launchIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }
    val pendingIntent = PendingIntent.getActivity(this, 0, launchIntent, pendingFlags)

    val killIntent = Intent(this, TetherMonitorService::class.java).apply {
      action = ACTION_TOGGLE_KILL_SWITCH
    }
    val killPi = PendingIntent.getService(this, 1, killIntent, pendingFlags)
    val isPaused = mcpWorker?.policy?.killSwitch == true
    val killLabel = if (isPaused) "恢复 MCP" else "熔断 MCP"

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle("Tether 后台监听与 MCP 节点")
      .setContentText(statusLine)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setOngoing(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setContentIntent(pendingIntent)
      .addAction(0, killLabel, killPi)
      .build()
  }
}
