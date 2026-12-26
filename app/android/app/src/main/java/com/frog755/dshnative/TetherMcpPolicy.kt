package com.frog755.dshnative

import android.content.Context
import android.os.Build
import android.os.Environment
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

enum class McpPermissionLevel {
  ALLOW,
  ASK,
  FORBID;

  companion object {
    fun fromString(value: String?): McpPermissionLevel = when (value?.uppercase()) {
      "ALLOW" -> ALLOW
      "ASK", "CAUTION" -> ASK
      "FORBID", "DENY" -> FORBID
      else -> ASK
    }
  }
}

data class McpHostTarget(
  val url: String,
  val routePrefix: String,
  val token: String,
)

class TetherMcpPolicy(private val context: Context) {
  companion object {
    private const val PREFS_NAME = "tether_mcp_prefs"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_KILL_SWITCH = "kill_switch"
    private const val KEY_DEFAULT_LEVEL = "default_level"
    private const val KEY_OVERRIDES = "tool_overrides"
    private const val KEY_TARGETS = "host_targets"
    private const val AUDIT_FILE_NAME = "mcp_audit.jsonl"
    private const val MAX_AUDIT_LINES = 100
  }

  private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  private val auditLock = Any()

  var enabled: Boolean
    get() = prefs.getBoolean(KEY_ENABLED, false)
    set(value) { prefs.edit().putBoolean(KEY_ENABLED, value).apply() }

  var killSwitch: Boolean
    get() = prefs.getBoolean(KEY_KILL_SWITCH, false)
    set(value) { prefs.edit().putBoolean(KEY_KILL_SWITCH, value).apply() }

  var defaultLevel: McpPermissionLevel
    get() = McpPermissionLevel.fromString(prefs.getString(KEY_DEFAULT_LEVEL, "ASK"))
    set(value) { prefs.edit().putString(KEY_DEFAULT_LEVEL, value.name).apply() }

  fun getToolOverrides(): Map<String, McpPermissionLevel> {
    val raw = prefs.getString(KEY_OVERRIDES, null) ?: return emptyMap()
    return try {
      val obj = JSONObject(raw)
      val out = mutableMapOf<String, McpPermissionLevel>()
      val keys = obj.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        out[k] = McpPermissionLevel.fromString(obj.optString(k))
      }
      out
    } catch (_: Exception) {
      emptyMap()
    }
  }

  fun setToolOverride(toolName: String, level: McpPermissionLevel?) {
    val map = getToolOverrides().toMutableMap()
    if (level == null) map.remove(toolName) else map[toolName] = level
    val obj = JSONObject()
    map.forEach { (k, v) -> obj.put(k, v.name) }
    prefs.edit().putString(KEY_OVERRIDES, obj.toString()).apply()
  }

  fun resolveLevel(toolName: String): McpPermissionLevel {
    if (!enabled || killSwitch) return McpPermissionLevel.FORBID
    return getToolOverrides()[toolName] ?: defaultLevel
  }

  fun saveTargets(targets: List<McpHostTarget>) {
    val arr = JSONArray()
    for (t in targets) {
      if (t.url.isBlank() || t.token.isBlank()) continue
      arr.put(JSONObject().apply {
        put("url", t.url.trim().trimEnd('/'))
        put("routePrefix", t.routePrefix.trim().trimEnd('/').ifEmpty { "/api/companion/v1" })
        put("token", t.token.trim())
      })
    }
    prefs.edit().putString(KEY_TARGETS, arr.toString()).apply()
  }

  fun loadTargets(): List<McpHostTarget> {
    val raw = prefs.getString(KEY_TARGETS, null) ?: return emptyList()
    return try {
      val arr = JSONArray(raw)
      val out = mutableListOf<McpHostTarget>()
      for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        val url = o.optString("url", "").trim().trimEnd('/')
        val prefix = o.optString("routePrefix", "/api/companion/v1").trim().trimEnd('/')
        val token = o.optString("token", "").trim()
        if (url.isNotEmpty() && token.isNotEmpty()) {
          out.add(McpHostTarget(url, prefix.ifEmpty { "/api/companion/v1" }, token))
        }
      }
      out
    } catch (_: Exception) {
      emptyList()
    }
  }

  fun hasAllFilesAccess(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      Environment.isExternalStorageManager()
    } else {
      true
    }
  }

  fun storageRoot(): File = Environment.getExternalStorageDirectory().canonicalFile

  fun resolveStoragePath(rawPath: String?): File {
    val root = storageRoot()
    val rootPath = root.path
    val input = (rawPath ?: "").trim()

    val candidate = when {
      input.isEmpty() || input == "." || input == "/" || input == "~" -> root
      input == "/sdcard" || input == "/sdcard/" -> root
      input.startsWith("/sdcard/") -> File(root, input.removePrefix("/sdcard/"))
      input == rootPath || input.startsWith("$rootPath/") -> File(input)
      input.startsWith("~/") -> File(root, input.removePrefix("~/"))
      input.startsWith("/") -> throw SecurityException(
        "Path '$input' is outside user shared storage ($rootPath). Use a path under /sdcard or relative to shared storage."
      )
      else -> File(root, input)
    }

    val canonical = candidate.canonicalFile
    val canonicalPath = canonical.path
    if (canonicalPath != rootPath && !canonicalPath.startsWith("$rootPath/")) {
      throw SecurityException("Path traversal blocked: '$input' resolves outside $rootPath")
    }

    val rel = if (canonicalPath == rootPath) "" else canonicalPath.removePrefix("$rootPath/")
    if (rel == "Android/data" || rel.startsWith("Android/data/") ||
      rel == "Android/obb" || rel.startsWith("Android/obb/")
    ) {
      throw SecurityException(
        "Android 11+ restricts access to /sdcard/Android/data and /sdcard/Android/obb even with All Files Access."
      )
    }
    return canonical
  }

  fun recordAudit(tool: String, status: String, summary: String) {
    synchronized(auditLock) {
      try {
        val file = File(context.filesDir, AUDIT_FILE_NAME)
        val lines = if (file.exists()) file.readLines().toMutableList() else mutableListOf()
        val entry = JSONObject().apply {
          put("ts", System.currentTimeMillis())
          put("tool", tool)
          put("status", status)
          put("summary", summary.take(240))
        }
        lines.add(entry.toString())
        val trimmed = if (lines.size > MAX_AUDIT_LINES) lines.takeLast(MAX_AUDIT_LINES) else lines
        file.writeText(trimmed.joinToString("\n") + "\n")
      } catch (_: Exception) {
        // Ignore audit write errors
      }
    }
  }

  fun readAuditJsonArray(limit: Int = 30): JSONArray {
    synchronized(auditLock) {
      val arr = JSONArray()
      try {
        val file = File(context.filesDir, AUDIT_FILE_NAME)
        if (!file.exists()) return arr
        val lines = file.readLines().filter { it.isNotBlank() }.takeLast(limit).reversed()
        for (line in lines) {
          try { arr.put(JSONObject(line)) } catch (_: Exception) {}
        }
      } catch (_: Exception) {}
      return arr
    }
  }

  fun clearAudit() {
    synchronized(auditLock) {
      try {
        File(context.filesDir, AUDIT_FILE_NAME).delete()
      } catch (_: Exception) {}
    }
  }
}
