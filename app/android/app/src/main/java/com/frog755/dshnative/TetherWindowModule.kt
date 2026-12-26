package com.frog755.dshnative

import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.os.Build
import androidx.core.view.WindowCompat
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

class TetherWindowModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "TetherWindow"

  @ReactMethod
  fun setDrawerEdge(enabled: Boolean) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    UiThreadUtil.runOnUiThread {
      val view = currentActivity?.window?.decorView ?: return@runOnUiThread
      // Android allows at most 200dp per side. Leave the rest available for Back.
      val density = view.resources.displayMetrics.density
      val h = minOf(view.height, (200 * density).toInt())
      val top = (view.height - h) / 2
      view.systemGestureExclusionRects = if (enabled) {
        listOf(Rect(0, top, (64 * density).toInt(), top + h))
      } else emptyList()
    }
  }

  @ReactMethod
  fun setNavigationTheme(dark: Boolean) {
    UiThreadUtil.runOnUiThread {
      val window = currentActivity?.window ?: return@runOnUiThread
      window.setBackgroundDrawable(ColorDrawable(if (dark) 0xff111318.toInt() else 0xfff7f8fa.toInt()))
      WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = !dark
    }
  }
}
