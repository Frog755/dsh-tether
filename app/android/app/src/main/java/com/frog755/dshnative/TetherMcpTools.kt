package com.frog755.dshnative

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.StatFs
import androidx.core.app.NotificationCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

class TetherMcpTools(
  private val context: Context,
  private val policy: TetherMcpPolicy,
  private val httpClient: OkHttpClient,
) {
  companion object {
    private const val TRASH_DIR_NAME = ".tether-trash"
    private const val NOTIFY_CHANNEL_ID = "tether-mcp-notify"
    private const val MAX_GREP_FILE_BYTES = 5L * 1024L * 1024L
  }

  private fun trashRoot(): File = File(policy.storageRoot(), TRASH_DIR_NAME)
  private fun trashFilesDir(): File = File(trashRoot(), "files").apply { mkdirs() }
  private fun trashInfoDir(): File = File(trashRoot(), "info").apply { mkdirs() }
  private fun snapshotsDir(): File = File(trashRoot(), "snapshots").apply { mkdirs() }

  private fun isoNow(): String {
    val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
    return sdf.format(Date())
  }

  private fun savePreWriteSnapshot(target: File): String? {
    if (!target.exists() || !target.isFile) return null
    val id = "snap_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(6)}"
    val dir = File(snapshotsDir(), id).apply { mkdirs() }
    val backupFile = File(dir, target.name)
    target.copyTo(backupFile, overwrite = true)
    val meta = JSONObject().apply {
      put("id", id)
      put("kind", "snapshot")
      put("original_path", target.canonicalPath)
      put("backup_file", backupFile.canonicalPath)
      put("created_at", isoNow())
      put("size", target.length())
    }
    File(dir, "meta.json").writeText(meta.toString(2))
    return id
  }

  fun execute(tool: String, args: JSONObject, targetHost: McpHostTarget): JSONObject {
    return when (tool) {
      "phone_device_info" -> deviceInfo()
      "phone_list_dir" -> listDir(args)
      "phone_read_file" -> readFile(args)
      "phone_write_file" -> writeFile(args)
      "phone_edit_file" -> editFile(args)
      "phone_search_files" -> searchFiles(args)
      "phone_grep_files" -> grepFiles(args)
      "phone_trash_delete" -> trashDelete(args)
      "phone_rollback" -> rollback(args)
      "phone_pull_file" -> pullFile(args, targetHost)
      "phone_push_file" -> pushFile(args, targetHost)
      "phone_notify" -> notifyPhone(args)
      "phone_open_url" -> openUrl(args)
      else -> throw IllegalArgumentException("Unsupported phone tool: $tool")
    }
  }

  private fun deviceInfo(): JSONObject {
    val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
    val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
      ?: batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
    val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL

    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    val activeNet = cm?.activeNetwork
    val caps = if (activeNet != null) cm.getNetworkCapabilities(activeNet) else null
    val networkType = when {
      caps == null -> "offline"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
      else -> "other"
    }

    val root = policy.storageRoot()
    val statFs = StatFs(root.path)
    val totalBytes = statFs.totalBytes
    val freeBytes = statFs.availableBytes

    val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
    val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager

    return JSONObject().apply {
      put("ok", true)
      put("model", Build.MODEL)
      put("manufacturer", Build.MANUFACTURER)
      put("device", Build.DEVICE)
      put("android_version", Build.VERSION.RELEASE)
      put("sdk_int", Build.VERSION.SDK_INT)
      put("battery_percent", level)
      put("charging", charging)
      put("network_type", networkType)
      put("screen_on", pm?.isInteractive ?: false)
      put("device_locked", km?.isKeyguardLocked ?: false)
      put("storage_root", root.path)
      put("storage_free_bytes", freeBytes)
      put("storage_total_bytes", totalBytes)
      put("all_files_access", policy.hasAllFilesAccess())
      put("mcp_default_policy", policy.defaultLevel.name)
    }
  }

  private fun listDir(args: JSONObject): JSONObject {
    val dir = policy.resolveStoragePath(args.optString("path", ""))
    if (!dir.exists()) throw IllegalArgumentException("Directory does not exist: ${dir.path}")
    if (!dir.isDirectory) throw IllegalArgumentException("Path is not a directory: ${dir.path}")
    val maxEntries = args.optInt("max_entries", 200).coerceIn(1, 1000)
    val includeHidden = args.optBoolean("include_hidden", false)

    val children = dir.listFiles()
      ?: throw SecurityException("Cannot list directory (check All Files Access permission): ${dir.path}")
    val filtered = children
      .filter { includeHidden || !it.name.startsWith(".") }
      .sortedWith(compareBy<File> { !it.isDirectory }.thenBy { it.name.lowercase(Locale.US) })

    val items = JSONArray()
    val slice = filtered.take(maxEntries)
    for (f in slice) {
      items.put(JSONObject().apply {
        put("name", f.name)
        put("path", f.canonicalPath)
        put("type", if (f.isDirectory) "dir" else "file")
        put("size", if (f.isFile) f.length() else 0L)
        put("mtime_ms", f.lastModified())
      })
    }
    return JSONObject().apply {
      put("ok", true)
      put("path", dir.canonicalPath)
      put("total_entries", filtered.size)
      put("truncated", filtered.size > maxEntries)
      put("entries", items)
    }
  }

  private fun readFile(args: JSONObject): JSONObject {
    val file = policy.resolveStoragePath(args.optString("path", ""))
    if (!file.exists()) throw IllegalArgumentException("File does not exist: ${file.path}")
    if (!file.isFile) throw IllegalArgumentException("Path is not a file: ${file.path}")

    val startLine = args.optInt("start_line", 1).coerceAtLeast(1)
    val endLineArg = if (args.has("end_line") && !args.isNull("end_line")) args.optInt("end_line", Int.MAX_VALUE) else Int.MAX_VALUE
    val maxBytes = args.optInt("max_bytes", 65536).coerceIn(1024, 262144)

    val sb = StringBuilder()
    var totalLines = 0
    var returnedLines = 0
    var bytesUsed = 0
    var truncated = false

    file.bufferedReader(Charsets.UTF_8).use { reader ->
      var lineNo = 0
      while (true) {
        val line = reader.readLine() ?: break
        lineNo++
        totalLines = lineNo
        if (lineNo < startLine) continue
        if (lineNo > endLineArg) continue
        val formatted = "$lineNo: $line\n"
        val lineBytes = formatted.toByteArray(Charsets.UTF_8).size
        if (bytesUsed + lineBytes > maxBytes) {
          truncated = true
          continue
        }
        sb.append(formatted)
        bytesUsed += lineBytes
        returnedLines++
      }
    }

    return JSONObject().apply {
      put("ok", true)
      put("path", file.canonicalPath)
      put("size_bytes", file.length())
      put("total_lines", totalLines)
      put("start_line", startLine)
      put("returned_lines", returnedLines)
      put("truncated", truncated)
      put("content", sb.toString())
    }
  }

  private fun writeFile(args: JSONObject): JSONObject {
    val file = policy.resolveStoragePath(args.optString("path", ""))
    val content = args.getString("content")
    val append = args.optBoolean("append", false)

    file.parentFile?.mkdirs()
    val snapshotId = if (file.exists() && file.isFile) savePreWriteSnapshot(file) else null

    if (append) {
      file.appendText(content, Charsets.UTF_8)
    } else {
      val tmp = File(file.parentFile, ".${file.name}.tether-tmp-${UUID.randomUUID().toString().take(6)}")
      tmp.writeText(content, Charsets.UTF_8)
      if (!tmp.renameTo(file)) {
        tmp.copyTo(file, overwrite = true)
        tmp.delete()
      }
    }

    return JSONObject().apply {
      put("ok", true)
      put("path", file.canonicalPath)
      put("bytes_written", content.toByteArray(Charsets.UTF_8).size)
      put("append", append)
      if (snapshotId != null) put("snapshot_id", snapshotId)
    }
  }

  private fun editFile(args: JSONObject): JSONObject {
    val file = policy.resolveStoragePath(args.optString("path", ""))
    if (!file.exists() || !file.isFile) throw IllegalArgumentException("File does not exist: ${file.path}")
    val target = args.getString("target")
    val replacement = args.getString("replacement")
    val replaceAll = args.optBoolean("replace_all", false)
    if (target.isEmpty()) throw IllegalArgumentException("target cannot be empty")

    val original = file.readText(Charsets.UTF_8)
    var count = 0
    var idx = original.indexOf(target)
    while (idx != -1) {
      count++
      idx = original.indexOf(target, idx + target.length)
    }
    if (count == 0) throw IllegalArgumentException("target text not found in ${file.path}")
    if (count > 1 && !replaceAll) {
      throw IllegalArgumentException("target text matched $count times; pass replace_all=true or provide more context")
    }

    val snapshotId = savePreWriteSnapshot(file)
    val updated = if (replaceAll) original.replace(target, replacement) else original.replaceFirst(target, replacement)
    file.writeText(updated, Charsets.UTF_8)

    return JSONObject().apply {
      put("ok", true)
      put("path", file.canonicalPath)
      put("replacements", if (replaceAll) count else 1)
      if (snapshotId != null) put("snapshot_id", snapshotId)
    }
  }

  private fun shouldSkipDir(dir: File): Boolean {
    val name = dir.name
    if (name == TRASH_DIR_NAME || name == ".thumbnails" || name == ".git") return true
    val rootPath = policy.storageRoot().path
    val rel = dir.canonicalPath.removePrefix("$rootPath/")
    return rel == "Android/data" || rel == "Android/obb"
  }

  private fun searchFiles(args: JSONObject): JSONObject {
    val startDir = policy.resolveStoragePath(args.optString("path", ""))
    if (!startDir.exists() || !startDir.isDirectory) throw IllegalArgumentException("Directory does not exist: ${startDir.path}")
    val query = args.getString("query")
    val isRegex = args.optBoolean("regex", false)
    val maxResults = args.optInt("max_results", 100).coerceIn(1, 500)
    val regex = if (isRegex) Regex(query, RegexOption.IGNORE_CASE) else null

    val matches = JSONArray()
    var hitCount = 0
    var truncated = false
    val queue = ArrayDeque<File>()
    queue.add(startDir)

    while (queue.isNotEmpty()) {
      val current = queue.removeFirst()
      val list = current.listFiles() ?: continue
      for (f in list) {
        if (f.isDirectory) {
          if (!shouldSkipDir(f)) queue.add(f)
        }
        val matched = if (regex != null) regex.containsMatchIn(f.name) else f.name.contains(query, ignoreCase = true)
        if (matched) {
          if (hitCount >= maxResults) {
            truncated = true
            break
          }
          matches.put(JSONObject().apply {
            put("path", f.canonicalPath)
            put("type", if (f.isDirectory) "dir" else "file")
            put("size", if (f.isFile) f.length() else 0L)
          })
          hitCount++
        }
      }
      if (truncated) break
    }

    return JSONObject().apply {
      put("ok", true)
      put("count", hitCount)
      put("truncated", truncated)
      put("matches", matches)
    }
  }

  private fun isLikelyBinary(file: File): Boolean {
    return try {
      FileInputStream(file).use { fis ->
        val buf = ByteArray(1024)
        val n = fis.read(buf)
        if (n <= 0) return false
        for (i in 0 until n) {
          if (buf[i].toInt() == 0) return true
        }
        false
      }
    } catch (_: Exception) {
      true
    }
  }

  private fun grepFiles(args: JSONObject): JSONObject {
    val start = policy.resolveStoragePath(args.optString("path", ""))
    if (!start.exists()) throw IllegalArgumentException("Path does not exist: ${start.path}")
    val pattern = args.getString("pattern")
    val isRegex = args.optBoolean("regex", false)
    val caseSensitive = args.optBoolean("case_sensitive", false)
    val maxResults = args.optInt("max_results", 100).coerceIn(1, 300)
    val regex = if (isRegex) {
      if (caseSensitive) Regex(pattern) else Regex(pattern, RegexOption.IGNORE_CASE)
    } else null

    val matches = JSONArray()
    var hitCount = 0
    var truncated = false

    fun scanFile(file: File) {
      if (!file.isFile || file.length() > MAX_GREP_FILE_BYTES || isLikelyBinary(file)) return
      try {
        file.bufferedReader(Charsets.UTF_8).use { reader ->
          var lineNo = 0
          while (true) {
            val line = reader.readLine() ?: break
            lineNo++
            val ok = if (regex != null) {
              regex.containsMatchIn(line)
            } else {
              line.contains(pattern, ignoreCase = !caseSensitive)
            }
            if (ok) {
              if (hitCount >= maxResults) {
                truncated = true
                return
              }
              matches.put(JSONObject().apply {
                put("path", file.canonicalPath)
                put("line", lineNo)
                put("text", line.take(300))
              })
              hitCount++
            }
          }
        }
      } catch (_: Exception) {
        // Skip unreadable file
      }
    }

    if (start.isFile) {
      scanFile(start)
    } else {
      val queue = ArrayDeque<File>()
      queue.add(start)
      while (queue.isNotEmpty() && !truncated) {
        val current = queue.removeFirst()
        val list = current.listFiles() ?: continue
        for (f in list) {
          if (truncated) break
          if (f.isDirectory) {
            if (!shouldSkipDir(f)) queue.add(f)
          } else {
            scanFile(f)
          }
        }
      }
    }

    return JSONObject().apply {
      put("ok", true)
      put("count", hitCount)
      put("truncated", truncated)
      put("matches", matches)
    }
  }

  private fun trashDelete(args: JSONObject): JSONObject {
    val target = policy.resolveStoragePath(args.optString("path", ""))
    if (!target.exists()) throw IllegalArgumentException("Path does not exist: ${target.path}")
    if (target.canonicalPath == policy.storageRoot().path) {
      throw SecurityException("Cannot delete shared storage root")
    }
    val id = "trash_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(6)}"
    val trashName = "${id}_${target.name}"
    val dest = File(trashFilesDir(), trashName)
    val info = File(trashInfoDir(), "$trashName.trashinfo")
    val originalPath = target.canonicalPath

    if (!target.renameTo(dest)) {
      if (target.isDirectory) {
        target.copyRecursively(dest, overwrite = true)
        target.deleteRecursively()
      } else {
        target.copyTo(dest, overwrite = true)
        target.delete()
      }
    }
    info.writeText("[Trash Info]\nPath=$originalPath\nDeletionDate=${isoNow()}\n")

    return JSONObject().apply {
      put("ok", true)
      put("trash_id", id)
      put("original_path", originalPath)
      put("trash_path", dest.canonicalPath)
    }
  }

  private fun rollback(args: JSONObject): JSONObject {
    val action = args.optString("action", "list")
    if (action == "list") {
      val items = JSONArray()
      // Trash entries
      trashInfoDir().listFiles()?.sortedByDescending { it.lastModified() }?.take(30)?.forEach { info ->
        val lines = info.readLines()
        val orig = lines.firstOrNull { it.startsWith("Path=") }?.removePrefix("Path=") ?: ""
        val delDate = lines.firstOrNull { it.startsWith("DeletionDate=") }?.removePrefix("DeletionDate=") ?: ""
        val trashName = info.name.removeSuffix(".trashinfo")
        val id = trashName.substringBefore("_").let { prefix ->
          val parts = trashName.split("_")
          if (parts.size >= 3) "${parts[0]}_${parts[1]}_${parts[2]}" else trashName
        }
        items.put(JSONObject().apply {
          put("id", id)
          put("kind", "trash")
          put("original_path", orig)
          put("created_at", delDate)
        })
      }
      // Snapshot entries
      snapshotsDir().listFiles()?.filter { it.isDirectory }?.sortedByDescending { it.lastModified() }?.take(30)?.forEach { dir ->
        val metaFile = File(dir, "meta.json")
        if (metaFile.exists()) {
          try { items.put(JSONObject(metaFile.readText())) } catch (_: Exception) {}
        }
      }
      return JSONObject().apply {
        put("ok", true)
        put("entries", items)
      }
    }

    if (action == "restore") {
      val id = args.optString("id", "").trim()
      if (id.isEmpty()) throw IllegalArgumentException("id is required for action=restore")

      // 1) Check snapshots
      val snapDir = File(snapshotsDir(), id)
      val metaFile = File(snapDir, "meta.json")
      if (metaFile.exists()) {
        val meta = JSONObject(metaFile.readText())
        val orig = policy.resolveStoragePath(meta.getString("original_path"))
        val backup = File(meta.getString("backup_file"))
        if (!backup.exists()) throw IllegalStateException("Snapshot backup file missing")
        orig.parentFile?.mkdirs()
        backup.copyTo(orig, overwrite = true)
        return JSONObject().apply {
          put("ok", true)
          put("restored_id", id)
          put("kind", "snapshot")
          put("restored_path", orig.canonicalPath)
        }
      }

      // 2) Check trashinfo
      val matchedInfo = trashInfoDir().listFiles()?.firstOrNull { it.name.startsWith("${id}_") && it.name.endsWith(".trashinfo") }
        ?: throw IllegalArgumentException("No trash or snapshot entry found for id '$id'")
      val origPath = matchedInfo.readLines().firstOrNull { it.startsWith("Path=") }?.removePrefix("Path=")
        ?: throw IllegalStateException("Corrupt trashinfo file")
      val trashName = matchedInfo.name.removeSuffix(".trashinfo")
      val trashedFile = File(trashFilesDir(), trashName)
      if (!trashedFile.exists()) throw IllegalStateException("Trashed payload missing")
      val dest = policy.resolveStoragePath(origPath)
      dest.parentFile?.mkdirs()
      if (!trashedFile.renameTo(dest)) {
        if (trashedFile.isDirectory) {
          trashedFile.copyRecursively(dest, overwrite = true)
          trashedFile.deleteRecursively()
        } else {
          trashedFile.copyTo(dest, overwrite = true)
          trashedFile.delete()
        }
      }
      matchedInfo.delete()
      return JSONObject().apply {
        put("ok", true)
        put("restored_id", id)
        put("kind", "trash")
        put("restored_path", dest.canonicalPath)
      }
    }

    throw IllegalArgumentException("Unknown rollback action: $action")
  }

  private fun pullFile(args: JSONObject, targetHost: McpHostTarget): JSONObject {
    val file = policy.resolveStoragePath(args.getString("phone_path"))
    if (!file.exists() || !file.isFile) throw IllegalArgumentException("Phone file not found: ${file.path}")
    val transferId = args.getString("transfer_id")
    val uploadUrl = "${targetHost.url}${targetHost.routePrefix}/node/transfer/upload?transferId=${Uri.encode(transferId)}"

    val body = object : RequestBody() {
      override fun contentType() = "application/octet-stream".toMediaType()
      override fun contentLength() = file.length()
      override fun writeTo(sink: BufferedSink) {
        file.source().use { src -> sink.writeAll(src) }
      }
    }

    val req = Request.Builder()
      .url(uploadUrl)
      .header("Authorization", "Bearer ${targetHost.token}")
      .post(body)
      .build()

    httpClient.newCall(req).execute().use { resp ->
      val respText = resp.body?.string() ?: "{}"
      if (!resp.isSuccessful) {
        throw IllegalStateException("Upload failed (HTTP ${resp.code}): $respText")
      }
      val json = try { JSONObject(respText) } catch (_: Exception) { JSONObject() }
      return JSONObject().apply {
        put("ok", true)
        put("phone_path", file.canonicalPath)
        put("bytes", json.optLong("bytes", file.length()))
        put("sha256", json.optString("sha256", ""))
      }
    }
  }

  private fun pushFile(args: JSONObject, targetHost: McpHostTarget): JSONObject {
    val dest = policy.resolveStoragePath(args.getString("phone_dest_path"))
    val transferId = args.getString("transfer_id")
    val dlUrl = "${targetHost.url}${targetHost.routePrefix}/node/transfer/download?transferId=${Uri.encode(transferId)}"

    dest.parentFile?.mkdirs()
    val snapshotId = if (dest.exists() && dest.isFile) savePreWriteSnapshot(dest) else null
    val tmp = File(dest.parentFile, ".${dest.name}.tether-tmp-${UUID.randomUUID().toString().take(6)}")

    val req = Request.Builder()
      .url(dlUrl)
      .header("Authorization", "Bearer ${targetHost.token}")
      .get()
      .build()

    val md = MessageDigest.getInstance("SHA-256")
    var totalBytes = 0L
    try {
      httpClient.newCall(req).execute().use { resp ->
        if (!resp.isSuccessful) {
          throw IllegalStateException("Download failed (HTTP ${resp.code})")
        }
        val stream = resp.body?.byteStream() ?: throw IllegalStateException("Empty download body")
        FileOutputStream(tmp).use { out ->
          val buf = ByteArray(32 * 1024)
          while (true) {
            val n = stream.read(buf)
            if (n <= 0) break
            out.write(buf, 0, n)
            md.update(buf, 0, n)
            totalBytes += n
          }
        }
      }
      if (!tmp.renameTo(dest)) {
        tmp.copyTo(dest, overwrite = true)
        tmp.delete()
      }
    } catch (e: Exception) {
      tmp.delete()
      throw e
    }

    val sha256 = md.digest().joinToString("") { "%02x".format(it) }
    return JSONObject().apply {
      put("ok", true)
      put("phone_dest_path", dest.canonicalPath)
      put("bytes", totalBytes)
      put("sha256", sha256)
      if (snapshotId != null) put("snapshot_id", snapshotId)
    }
  }

  private fun notifyPhone(args: JSONObject): JSONObject {
    val title = args.getString("title").take(120)
    val body = args.getString("body").take(500)
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      if (manager.getNotificationChannel(NOTIFY_CHANNEL_ID) == null) {
        val ch = NotificationChannel(NOTIFY_CHANNEL_ID, "Tether MCP 通知", NotificationManager.IMPORTANCE_HIGH)
        manager.createNotificationChannel(ch)
      }
    }
    val launchIntent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pi = PendingIntent.getActivity(
      context,
      0,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val notifId = (System.currentTimeMillis() and 0x7FFFFFFF).toInt()
    val notification = NotificationCompat.Builder(context, NOTIFY_CHANNEL_ID)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setSmallIcon(R.mipmap.ic_launcher)
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setContentIntent(pi)
      .build()
    manager.notify(notifId, notification)
    return JSONObject().apply {
      put("ok", true)
      put("notification_id", notifId)
    }
  }

  private fun openUrl(args: JSONObject): JSONObject {
    val rawUrl = args.getString("url").trim()
    if (rawUrl.isEmpty()) throw IllegalArgumentException("url cannot be empty")
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl)).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(intent)
    return JSONObject().apply {
      put("ok", true)
      put("opened_url", rawUrl)
    }
  }
}
