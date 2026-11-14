package expo.modules.diaryscreenlock

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import expo.modules.core.BasePackage
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class DiaryScreenLockPackage : BasePackage() {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOf(object : ReactActivityLifecycleListener {
      private var cover: View? = null
      private var focusListener: ViewTreeObserver.OnWindowFocusChangeListener? = null

      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          // Apply before the diary can render, including when the app lock is off.
          activity.setRecentsScreenshotEnabled(false)
        }
        val listener = ViewTreeObserver.OnWindowFocusChangeListener { focused ->
          if (focused) uncoverDiary() else coverDiary(activity)
        }
        activity.window.decorView.viewTreeObserver.addOnWindowFocusChangeListener(listener)
        focusListener = listener
      }

      override fun onUserLeaveHint(activity: Activity) = coverDiary(activity)

      override fun onPause(activity: Activity) = coverDiary(activity)

      override fun onDestroy(activity: Activity) {
        focusListener?.let { activity.window.decorView.viewTreeObserver.removeOnWindowFocusChangeListener(it) }
        focusListener = null
        uncoverDiary()
      }

      private fun uncoverDiary() {
        cover?.let { (it.parent as? ViewGroup)?.removeView(it) }
        cover = null
      }

      private fun coverDiary(activity: Activity) {
        if (cover != null) return
        val root = activity.findViewById<ViewGroup>(android.R.id.content) ?: return
        cover = View(activity).apply {
          setBackgroundColor(Color.rgb(38, 78, 64))
          isClickable = true
          importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
          root.addView(this, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
      }
    })
}
