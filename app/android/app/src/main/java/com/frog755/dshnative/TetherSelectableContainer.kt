package com.frog755.dshnative

import android.content.Context
import android.graphics.Rect
import android.view.View
import android.widget.ScrollView
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewGroupManager
import com.facebook.react.views.scroll.ReactScrollView
import com.facebook.react.views.scroll.ReactScrollViewHelper
import com.facebook.react.views.view.ReactViewGroup

/**
 * Prevents an inverted ancestor ReactScrollView (scaleY = -1) from teleporting
 * scrollY when a selectable TextView gains focus or updates selection handles.
 */
class TetherSelectableContainer(context: Context) : ReactViewGroup(context) {
  private fun findInvertedScrollView(): ScrollView? {
    var p = parent
    while (p is View) {
      if (p is ScrollView && p.scaleY < 0f) return p
      p = (p as View).parent
    }
    return null
  }

  override fun requestChildFocus(child: View, focused: View?) {
    val sv = findInvertedScrollView()
    if (sv == null) {
      super.requestChildFocus(child, focused)
      return
    }
    val savedX = sv.scrollX
    val savedY = sv.scrollY
    super.requestChildFocus(child, focused)
    if (sv.scrollX != savedX || sv.scrollY != savedY) {
      sv.scrollTo(savedX, savedY)
      if (sv is ReactScrollView) {
        sv.postDelayed({
          ReactScrollViewHelper.emitScrollEvent(sv, 0f, 0f)
        }, 20)
      }
    }
  }

  override fun requestChildRectangleOnScreen(
    child: View,
    rectangle: Rect,
    immediate: Boolean,
  ): Boolean {
    if (findInvertedScrollView() != null) {
      return false
    }
    return super.requestChildRectangleOnScreen(child, rectangle, immediate)
  }
}

class TetherSelectableContainerManager : ViewGroupManager<TetherSelectableContainer>() {
  override fun getName(): String = "TetherSelectableContainer"

  override fun createViewInstance(reactContext: ThemedReactContext): TetherSelectableContainer =
    TetherSelectableContainer(reactContext)
}
