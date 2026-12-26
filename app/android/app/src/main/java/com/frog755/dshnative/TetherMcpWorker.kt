package com.frog755.dshnative

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class TetherMcpWorker(
  private val context: Context,
  private val onStateChange: (statusText: String) -> Unit,
) {
  companion object {
    private const val TAG = "TetherMcpWorker"
    private const val APPROVAL_CHANNEL_ID = "tether-mcp-approval"
    const val ACTION_APPROVE = "com.frog755.dshnative.MCP_APPROVE"
    const val ACTION_DENY = "com.frog755.dshnative.MCP_DENY"
    const val EXTRA_CALL_ID = "call_id"
    private const val APPROVAL_TIMEOUT_SEC = 60L

    @Volatile var isConnected: Boolean = false
      private set
    @Volatile var activeUrl: String = ""
      private set
    @Volatile var lastError: String = ""
      private set
    @Volatile var lastActivity: String = ""
      private set
  }

  val policy = TetherMcpPolicy(context)

  private val sseClient: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(12, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS) // infinite read timeout for SSE
    .writeTimeout(30, TimeUnit.SECONDS)
    .retryOnConnectionFailure(true)
    .build()

  private val rpcClient: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(120, TimeUnit.SECONDS)
    .writeTimeout(120, TimeUnit.SECONDS)
    .build()

  private val tools = TetherMcpTools(context, policy, rpcClient)
  private val running = AtomicBoolean(false)
  private val executor = Executors.newCachedThreadPool()
  private var loopThread: Thread? = null
  @Volatile private var activeSseCall: Call? = null
  @Volatile private var currentTarget: McpHostTarget? = null

  private data class PendingApproval(
    val latch: CountDownLatch = CountDownLatch(1),
    @Volatile var approved: Boolean = false,
    @Volatile var cancelled: Boolean = false,
    val notifId: Int,
  )

  private val pendingApprovals = ConcurrentHashMap<String, PendingApproval>()
  private val inFlightTasks = ConcurrentHashMap<String, Thread>()

  private val approvalReceiver = object : BroadcastReceiver() {
    override fun onReceive(ctx: Context?, intent: Intent?) {
      val callId = intent?.getStringExtra(EXTRA_CALL_ID) ?: return
      val pending = pendingApprovals[callId] ?: return
      pending.approved = intent.action == ACTION_APPROVE
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(pending.notifId)
      pending.latch.countDown()
    }
  }

  fun start() {
    if (!running.compareAndSet(false, true)) return
    registerApprovalReceiver()
    loopThread = Thread({ runLoop() }, "TetherMcpWorkerLoop").apply {
      isDaemon = true
      start()
    }
  }

  fun stop() {
    if (!running.compareAndSet(true, false)) return
    try { activeSseCall?.cancel() } catch (_: Exception) {}
    loopThread?.interrupt()
    loopThread = null
    for ((callId, pending) in pendingApprovals) {
      pending.cancelled = true
      pending.latch.countDown()
      pendingApprovals.remove(callId)
    }
    try { context.unregisterReceiver(approvalReceiver) } catch (_: Exception) {}
    isConnected = false
    activeUrl = ""
    onStateChange("MCP 节点已停止")
  }

  fun reconnect() {
    try { activeSseCall?.cancel() } catch (_: Exception) {}
    loopThread?.interrupt()
  }

  private fun registerApprovalReceiver() {
    val filter = IntentFilter().apply {
      addAction(ACTION_APPROVE)
      addAction(ACTION_DENY)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(approvalReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("DEPRECATION")
      context.registerReceiver(approvalReceiver, filter)
    }
  }

  private fun runLoop() {
    val backoffsMs = longArrayOf(1000L, 2000L, 5000L, 10000L, 20000L, 30000L)
    var attempt = 0
    var targetIndex = 0

    while (running.get()) {
      if (!policy.enabled) {
        isConnected = false
        activeUrl = ""
        onStateChange("MCP 节点已关闭")
        sleepQuietly(3000L)
        continue
      }
      if (policy.killSwitch) {
        isConnected = false
        activeUrl = ""
        onStateChange("MCP 节点已熔断暂停")
        sleepQuietly(2000L)
        continue
      }
      val targets = policy.loadTargets()
      if (targets.isEmpty()) {
        isConnected = false
        activeUrl = ""
        onStateChange("等待配置已配对 DSH 宿主")
        sleepQuietly(3000L)
        continue
      }

      val target = targets[targetIndex % targets.size]
      currentTarget = target
      val connectedOk = connectOnce(target)
      if (connectedOk) {
        attempt = 0
      } else {
        targetIndex = (targetIndex + 1) % targets.size
        val delay = backoffsMs[attempt.coerceAtMost(backoffsMs.lastIndex)]
        attempt++
        sleepQuietly(delay)
      }
    }
  }

  private fun connectOnce(target: McpHostTarget): Boolean {
    val model = Uri.encode(Build.MODEL ?: "Android")
    val ver = Uri.encode(Build.VERSION.RELEASE ?: "")
    val url = "${target.url}${target.routePrefix}/node/events?model=$model&androidVersion=$ver&capabilities=tier1"
    val req = Request.Builder()
      .url(url)
      .header("Authorization", "Bearer ${target.token}")
      .header("Accept", "text/event-stream")
      .header("Cache-Control", "no-cache")
      .get()
      .build()

    val call = sseClient.newCall(req)
    activeSseCall = call
    var everReady = false

    try {
      call.execute().use { resp ->
        if (!resp.isSuccessful) {
          lastError = "HTTP ${resp.code} (${target.url})"
          isConnected = false
          onStateChange("MCP 重连中: HTTP ${resp.code}")
          return false
        }
        val body = resp.body ?: return false
        val reader = BufferedReader(InputStreamReader(body.byteStream(), Charsets.UTF_8))
        var eventName = "message"
        val dataBuf = StringBuilder()

        while (running.get() && policy.enabled && !policy.killSwitch) {
          val line = reader.readLine() ?: break
          if (line.isEmpty()) {
            if (dataBuf.isNotEmpty()) {
              val payload = dataBuf.toString()
              dataBuf.setLength(0)
              if (eventName == "ready") {
                everReady = true
                isConnected = true
                activeUrl = target.url
                lastError = ""
                onStateChange("MCP 节点在线 (${policy.defaultLevel.name})")
              } else if (eventName == "rpc_call") {
                handleRpcCall(payload, target)
              } else if (eventName == "rpc_cancel") {
                handleRpcCancel(payload)
              }
              eventName = "message"
            }
            continue
          }
          if (line.startsWith(":")) continue
          when {
            line.startsWith("event:") -> eventName = line.substring(6).trim()
            line.startsWith("data:") -> {
              if (dataBuf.isNotEmpty()) dataBuf.append('\n')
              dataBuf.append(line.substring(5).trimStart())
            }
          }
        }
      }
    } catch (e: Exception) {
      if (running.get() && policy.enabled && !policy.killSwitch) {
        lastError = e.message ?: e.javaClass.simpleName
        Log.w(TAG, "SSE loop disconnected (${target.url}): $lastError")
      }
    } finally {
      isConnected = false
      activeSseCall = null
      if (running.get() && policy.enabled && !policy.killSwitch) {
        onStateChange("MCP 断线重连中...")
      }
    }
    return everReady
  }

  private fun handleRpcCancel(rawPayload: String) {
    try {
      val json = JSONObject(rawPayload)
      val callId = json.optString("callId", "")
      if (callId.isEmpty()) return
      pendingApprovals.remove(callId)?.let { pending ->
        pending.cancelled = true
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(pending.notifId)
        pending.latch.countDown()
      }
      inFlightTasks.remove(callId)?.interrupt()
    } catch (_: Exception) {}
  }

  private fun handleRpcCall(rawPayload: String, target: McpHostTarget) {
    executor.execute {
      var callId = ""
      var toolName = ""
      try {
        val json = JSONObject(rawPayload)
        callId = json.getString("callId")
        toolName = json.getString("tool")
        val args = json.optJSONObject("args") ?: JSONObject()
        inFlightTasks[callId] = Thread.currentThread()

        val level = policy.resolveLevel(toolName)
        if (level == McpPermissionLevel.FORBID) {
          policy.recordAudit(toolName, "forbid", "Blocked by policy (enabled=${policy.enabled}, kill=${policy.killSwitch})")
          postRpcResult(target, callId, false, null, "tool_forbidden", "Tool '$toolName' is forbidden by phone policy or kill switch")
          return@execute
        }

        if (level == McpPermissionLevel.ASK) {
          postRpcAck(target, callId, "awaiting_approval")
          onStateChange("等待手机审批: $toolName")
          val approved = requestUserApproval(callId, toolName, args)
          if (!approved) {
            policy.recordAudit(toolName, "denied", "Denied or timed out")
            postRpcResult(target, callId, false, null, "permission_denied", "User denied or approval timed out for '$toolName'")
            onStateChange("MCP 节点在线 (${policy.defaultLevel.name})")
            return@execute
          }
        } else {
          postRpcAck(target, callId, "accepted")
        }

        lastActivity = toolName
        onStateChange("DSH 正在执行: $toolName")
        val result = tools.execute(toolName, args, target)
        policy.recordAudit(toolName, "ok", args.toString().take(120))
        postRpcResult(target, callId, true, result, null, null)
        onStateChange("MCP 节点在线 · 最近: $toolName")
      } catch (e: Exception) {
        val msg = e.message ?: e.javaClass.simpleName
        policy.recordAudit(toolName.ifEmpty { "unknown" }, "error", msg)
        if (callId.isNotEmpty()) {
          postRpcResult(target, callId, false, null, "execution_error", msg)
        }
        onStateChange("MCP 节点在线 · 异常: $toolName")
      } finally {
        if (callId.isNotEmpty()) inFlightTasks.remove(callId)
      }
    }
  }

  private fun requestUserApproval(callId: String, toolName: String, args: JSONObject): Boolean {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      if (nm.getNotificationChannel(APPROVAL_CHANNEL_ID) == null) {
        nm.createNotificationChannel(
          NotificationChannel(APPROVAL_CHANNEL_ID, "Tether MCP 工具审批", NotificationManager.IMPORTANCE_HIGH)
        )
      }
    }
    val notifId = (callId.hashCode() and 0x7FFFFFFF)
    val pending = PendingApproval(notifId = notifId)
    pendingApprovals[callId] = pending

    val allowIntent = Intent(ACTION_APPROVE).setPackage(context.packageName).putExtra(EXTRA_CALL_ID, callId)
    val denyIntent = Intent(ACTION_DENY).setPackage(context.packageName).putExtra(EXTRA_CALL_ID, callId)
    val allowPi = PendingIntent.getBroadcast(context, notifId, allowIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val denyPi = PendingIntent.getBroadcast(context, notifId + 1, denyIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    val summary = args.toString().take(140)
    val notif = NotificationCompat.Builder(context, APPROVAL_CHANNEL_ID)
      .setContentTitle("DSH 请求执行: $toolName")
      .setContentText(summary)
      .setStyle(NotificationCompat.BigTextStyle().bigText(summary))
      .setSmallIcon(R.mipmap.ic_launcher)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .addAction(0, "允许", allowPi)
      .addAction(0, "拒绝", denyPi)
      .build()

    nm.notify(notifId, notif)
    return try {
      val completed = pending.latch.await(APPROVAL_TIMEOUT_SEC, TimeUnit.SECONDS)
      nm.cancel(notifId)
      completed && pending.approved && !pending.cancelled
    } catch (_: InterruptedException) {
      nm.cancel(notifId)
      false
    } finally {
      pendingApprovals.remove(callId)
    }
  }

  private fun postRpcAck(target: McpHostTarget, callId: String, status: String) {
    try {
      val payload = JSONObject().apply {
        put("callId", callId)
        put("status", status)
      }.toString()
      val req = Request.Builder()
        .url("${target.url}${target.routePrefix}/node/rpc/ack")
        .header("Authorization", "Bearer ${target.token}")
        .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
        .build()
      rpcClient.newCall(req).execute().close()
    } catch (_: Exception) {}
  }

  private fun postRpcResult(
    target: McpHostTarget,
    callId: String,
    ok: Boolean,
    result: JSONObject?,
    errCode: String?,
    errMsg: String?,
  ) {
    try {
      val payload = JSONObject().apply {
        put("callId", callId)
        put("ok", ok)
        if (ok && result != null) {
          put("result", result)
        } else if (!ok) {
          put("error", JSONObject().apply {
            put("code", errCode ?: "error")
            put("message", errMsg ?: "unknown error")
          })
        }
      }.toString()
      val req = Request.Builder()
        .url("${target.url}${target.routePrefix}/node/rpc/result")
        .header("Authorization", "Bearer ${target.token}")
        .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
        .build()
      rpcClient.newCall(req).execute().close()
    } catch (e: Exception) {
      Log.w(TAG, "Failed to post rpc result for $callId: ${e.message}")
    }
  }

  private fun sleepQuietly(ms: Long) {
    try { Thread.sleep(ms) } catch (_: InterruptedException) {}
  }
}
