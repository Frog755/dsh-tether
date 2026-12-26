package com.frog755.dshnative

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import org.json.JSONArray
import org.json.JSONObject

class TetherMcpModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  private val policy by lazy { TetherMcpPolicy(reactContext) }

  override fun getName(): String = "TetherMcp"

  private fun notifyServiceRefresh() {
    val intent = Intent(reactContext, TetherMonitorService::class.java).apply {
      action = TetherMonitorService.ACTION_REFRESH_MCP
    }
    if (policy.enabled && !policy.killSwitch && policy.loadTargets().isNotEmpty()) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        reactContext.startForegroundService(intent)
      } else {
        reactContext.startService(intent)
      }
    } else if (TetherMonitorService.isRunning) {
      reactContext.startService(intent)
    }
  }

  @ReactMethod
  fun configureTargets(targetsJson: String, promise: Promise) {
    try {
      val arr = JSONArray(targetsJson)
      val list = mutableListOf<McpHostTarget>()
      for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        val url = o.optString("url", "").trim()
        val prefix = o.optString("routePrefix", "/api/companion/v1").trim()
        val token = o.optString("token", "").trim()
        if (url.isNotEmpty() && token.isNotEmpty()) {
          list.add(McpHostTarget(url, prefix, token))
        }
      }
      policy.saveTargets(list)
      notifyServiceRefresh()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_MCP_CONFIG", e.message, e)
    }
  }

  @ReactMethod
  fun getStatus(promise: Promise) {
    try {
      val overridesObj = JSONObject()
      policy.getToolOverrides().forEach { (k, v) -> overridesObj.put(k, v.name) }
      val status = JSONObject().apply {
        put("enabled", policy.enabled)
        put("killSwitch", policy.killSwitch)
        put("connected", TetherMcpWorker.isConnected)
        put("activeUrl", TetherMcpWorker.activeUrl)
        put("lastError", TetherMcpWorker.lastError)
        put("lastActivity", TetherMcpWorker.lastActivity)
        put("allFilesAccess", policy.hasAllFilesAccess())
        put("defaultLevel", policy.defaultLevel.name)
        put("overrides", overridesObj)
        put("serviceRunning", TetherMonitorService.isRunning)
        put("audit", policy.readAuditJsonArray(25))
      }
      promise.resolve(status.toString())
    } catch (e: Exception) {
      promise.reject("E_MCP_STATUS", e.message, e)
    }
  }

  @ReactMethod
  fun setEnabled(enabled: Boolean, promise: Promise) {
    try {
      policy.enabled = enabled
      if (enabled) policy.killSwitch = false
      notifyServiceRefresh()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_MCP_ENABLED", e.message, e)
    }
  }

  @ReactMethod
  fun setKillSwitch(paused: Boolean, promise: Promise) {
    try {
      policy.killSwitch = paused
      notifyServiceRefresh()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_MCP_KILL", e.message, e)
    }
  }

  @ReactMethod
  fun setDefaultPolicy(level: String, promise: Promise) {
    try {
      policy.defaultLevel = McpPermissionLevel.fromString(level)
      notifyServiceRefresh()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_MCP_POLICY", e.message, e)
    }
  }

  @ReactMethod
  fun setToolPolicy(toolName: String, level: String?, promise: Promise) {
    try {
      val parsed = if (level.isNullOrBlank() || level.equals("DEFAULT", ignoreCase = true)) {
        null
      } else {
        McpPermissionLevel.fromString(level)
      }
      policy.setToolOverride(toolName, parsed)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_MCP_TOOL_POLICY", e.message, e)
    }
  }

  @ReactMethod
  fun openAllFilesAccessSettings(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
          data = Uri.parse("package:${reactContext.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
          reactContext.startActivity(intent)
        } catch (_: Exception) {
          val fallback = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          reactContext.startActivity(fallback)
        }
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_MCP_STORAGE_SETTINGS", e.message, e)
    }
  }

  @ReactMethod
  fun clearAudit(promise: Promise) {
    policy.clearAudit()
    promise.resolve(true)
  }
}

class TetherMcpPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(TetherMcpModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
