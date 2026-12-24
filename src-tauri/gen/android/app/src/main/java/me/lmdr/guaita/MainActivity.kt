package me.lmdr.guaita

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Read before the webview exists. The theme lives in the webview's local
    // storage, which Android cannot see, so the last value the page pushed is
    // mirrored here — otherwise every cold start opens with the system's idea
    // of the theme and corrects itself a beat later, in full view.
    val light = prefs().getBoolean(KEY_LIGHT, false)

    enableEdgeToEdge(
      statusBarStyle = barStyle(light),
      navigationBarStyle = barStyle(light),
    )
    super.onCreate(savedInstanceState)
    paintBackground(light)
  }

  /**
   * The bridge the page uses to colour the system bars.
   *
   * The app draws under the status bar, but Android picks its icon colour from
   * the *phone's* theme, not the app's: a phone in dark mode with the app in
   * light mode left white icons on a white header, and the clock and battery
   * became invisible.
   *
   * A JavascriptInterface rather than JNI from Rust. One boolean travels in one
   * direction, and this way it needs no `jni` crate, no Tauri command, and
   * nothing that can only be compiled for a target the CI alone can build.
   */
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(SystemBars(), "AndroidSystemBars")
  }

  inner class SystemBars {
    /** @param light the app's background is light — therefore dark icons. */
    @JavascriptInterface
    fun setLightBackground(light: Boolean) {
      prefs().edit().putBoolean(KEY_LIGHT, light).apply()

      // Called from the webview's JS thread; touching the window needs the UI
      // thread, and WindowInsetsControllerCompat throws from anywhere else.
      runOnUiThread {
        WindowInsetsControllerCompat(window, window.decorView).apply {
          isAppearanceLightStatusBars = light
          isAppearanceLightNavigationBars = light
        }
        paintBackground(light)
      }
    }
  }

  /**
   * What shows through before the page has painted, and behind it whenever the
   * webview is still laying out. Without it a dark app flashes white on every
   * cold start. Mirrors `THEME_COLORS` in `src/lib/theme.svelte.ts`.
   */
  private fun paintBackground(light: Boolean) {
    window.setBackgroundDrawable(ColorDrawable(if (light) LIGHT_BACKGROUND else DARK_BACKGROUND))
  }

  private fun prefs() = getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun barStyle(light: Boolean): SystemBarStyle =
    if (light) SystemBarStyle.light(Color.TRANSPARENT, DARK_SCRIM)
    else SystemBarStyle.dark(Color.TRANSPARENT)

  private companion object {
    const val PREFS = "guaita.appearance"
    const val KEY_LIGHT = "light"

    val LIGHT_BACKGROUND = 0xFFF4F6F8.toInt()
    val DARK_BACKGROUND = 0xFF0B0F12.toInt()

    // API 24 to 28 cannot draw dark icons on the navigation bar. androidx falls
    // back to this scrim there, so a light theme still gets a usable gesture
    // bar instead of white on white. Same value androidx uses.
    val DARK_SCRIM = Color.argb(0x80, 0x1b, 0x1b, 0x1b)
  }
}
