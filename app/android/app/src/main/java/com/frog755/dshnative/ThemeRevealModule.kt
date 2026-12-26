package com.frog755.dshnative

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import androidx.core.view.WindowInsetsControllerCompat
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager
import kotlin.math.hypot

private class CircularRevealOverlayView(
  context: Context,
  private var snapshot: Bitmap?
) : View(context) {
  private val clearPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_OUT)
  }

  private var cx: Float = 0f
  private var cy: Float = 0f
  private var radius: Float = 0f

  init {
    setLayerType(LAYER_TYPE_HARDWARE, null)
    isClickable = true
    isFocusable = false
  }

  fun setRevealCircle(centerX: Float, centerY: Float, revealRadius: Float) {
    cx = centerX
    cy = centerY
    radius = revealRadius
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val bmp = snapshot ?: return
    if (bmp.isRecycled) return
    canvas.drawBitmap(bmp, 0f, 0f, null)
    if (radius > 0f) {
      canvas.drawCircle(cx, cy, radius, clearPaint)
    }
  }

  fun release() {
    val bmp = snapshot
    snapshot = null
    if (bmp != null && !bmp.isRecycled) {
      bmp.recycle()
    }
  }
}

class ThemeRevealModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  private val mainHandler = Handler(Looper.getMainLooper())
  private var activeOverlay: CircularRevealOverlayView? = null
  private var activeAnimator: ValueAnimator? = null
  private var capturing: Boolean = false
  private var orphanCleanupRunnable: Runnable? = null

  override fun getName(): String = "ThemeReveal"

  private fun clearOrphanTimer() {
    orphanCleanupRunnable?.let { mainHandler.removeCallbacks(it) }
    orphanCleanupRunnable = null
  }

  private fun cleanupOverlayOnUiThread() {
    clearOrphanTimer()
    activeAnimator?.cancel()
    activeAnimator = null
    val overlay = activeOverlay
    activeOverlay = null
    if (overlay != null) {
      (overlay.parent as? ViewGroup)?.removeView(overlay)
      overlay.release()
    }
    capturing = false
  }

  @ReactMethod
  fun captureOverlay(promise: Promise) {
    UiThreadUtil.runOnUiThread {
      if (capturing || activeOverlay != null) {
        promise.resolve(false)
        return@runOnUiThread
      }
      val activity: Activity? = currentActivity
      val window = activity?.window
      val decorView = window?.decorView as? ViewGroup
      if (activity == null || window == null || decorView == null) {
        promise.resolve(false)
        return@runOnUiThread
      }
      val width = decorView.width
      val height = decorView.height
      if (width <= 0 || height <= 0) {
        promise.resolve(false)
        return@runOnUiThread
      }

      capturing = true
      val bitmap = try {
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      } catch (_: OutOfMemoryError) {
        capturing = false
        promise.resolve(false)
        return@runOnUiThread
      }

      val onSnapshotReady: (Boolean) -> Unit = { ok ->
        capturing = false
        if (!ok || activity.isFinishing || activity.isDestroyed) {
          if (!bitmap.isRecycled) bitmap.recycle()
          promise.resolve(false)
        } else {
          val overlay = CircularRevealOverlayView(activity, bitmap)
          val lp = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
          )
          decorView.addView(overlay, lp)
          activeOverlay = overlay

          // Safety net: if JS never triggers startReveal (e.g. error), never leave UI covered.
          val safety = Runnable { cleanupOverlayOnUiThread() }
          orphanCleanupRunnable = safety
          mainHandler.postDelayed(safety, 1500L)

          overlay.post { promise.resolve(true) }
        }
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        try {
          PixelCopy.request(
            window,
            bitmap,
            { copyResult -> onSnapshotReady(copyResult == PixelCopy.SUCCESS) },
            mainHandler
          )
        } catch (_: Exception) {
          onSnapshotReady(false)
        }
      } else {
        try {
          val canvas = Canvas(bitmap)
          decorView.draw(canvas)
          onSnapshotReady(true)
        } catch (_: Exception) {
          onSnapshotReady(false)
        }
      }
    }
  }

  @ReactMethod
  fun startReveal(
    cxDp: Double,
    cyDp: Double,
    durationMs: Int,
    nextIsDark: Boolean,
    promise: Promise
  ) {
    UiThreadUtil.runOnUiThread {
      val overlay = activeOverlay
      val activity = currentActivity
      val window = activity?.window
      val decorView = window?.decorView
      if (overlay == null || window == null || decorView == null) {
        cleanupOverlayOnUiThread()
        promise.resolve(false)
        return@runOnUiThread
      }

      clearOrphanTimer()

      val width = overlay.width.takeIf { it > 0 } ?: decorView.width
      val height = overlay.height.takeIf { it > 0 } ?: decorView.height
      val density = reactContext.resources.displayMetrics.density

      val cx = if (cxDp >= 0.0) (cxDp * density).toFloat().coerceIn(0f, width.toFloat()) else width / 2f
      val cy = if (cyDp >= 0.0) (cyDp * density).toFloat().coerceIn(0f, height.toFloat()) else height / 2f

      val farthestX = maxOf(cx, width - cx)
      val farthestY = maxOf(cy, height - cy)
      val maxRadius = hypot(farthestX.toDouble(), farthestY.toDouble()).toFloat()

      // Sync system status/navigation bar icon appearance right when the circular wave reaches top/bottom.
      val insetsController = WindowInsetsControllerCompat(window, decorView)
      val lightBars = !nextIsDark
      var statusBarSynced = false
      var navBarSynced = false
      val topThreshold = cy
      val bottomThreshold = (height - cy).coerceAtLeast(0f)

      val clampedDuration = durationMs.coerceIn(180, 900).toLong()
      val animator = ValueAnimator.ofFloat(0f, maxRadius).apply {
        duration = clampedDuration
        // Emphasized cubic-bezier curve to counter quadratic area growth (pi * r^2)
        interpolator = PathInterpolator(0.42f, 0.0f, 0.18f, 1.0f)
        addUpdateListener { anim ->
          val r = anim.animatedValue as Float
          overlay.setRevealCircle(cx, cy, r)
          if (!statusBarSynced && r >= topThreshold) {
            statusBarSynced = true
            insetsController.isAppearanceLightStatusBars = lightBars
          }
          if (!navBarSynced && r >= bottomThreshold) {
            navBarSynced = true
            insetsController.isAppearanceLightNavigationBars = lightBars
          }
        }
        addListener(object : AnimatorListenerAdapter() {
          private var resolved = false
          private fun finish() {
            if (!statusBarSynced) {
              insetsController.isAppearanceLightStatusBars = lightBars
            }
            if (!navBarSynced) {
              insetsController.isAppearanceLightNavigationBars = lightBars
            }
            cleanupOverlayOnUiThread()
            if (!resolved) {
              resolved = true
              promise.resolve(true)
            }
          }

          override fun onAnimationEnd(animation: Animator) = finish()
          override fun onAnimationCancel(animation: Animator) = finish()
        })
      }

      activeAnimator = animator
      animator.start()
    }
  }

  @ReactMethod
  fun cancelReveal() {
    UiThreadUtil.runOnUiThread { cleanupOverlayOnUiThread() }
  }

  override fun invalidate() {
    UiThreadUtil.runOnUiThread { cleanupOverlayOnUiThread() }
    super.invalidate()
  }
}

class ThemeRevealPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(ThemeRevealModule(reactContext), TetherWindowModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
