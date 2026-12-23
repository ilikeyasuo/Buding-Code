package com.margelo.nitro.app.t3platform

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import com.margelo.nitro.core.Callback
import com.margelo.nitro.renderer.AndroidHost

object T3AndroidNotificationSounds {
  private const val STORE = "t3-agent-notifications"
  private const val KEY_ALERT_SOUND = "alertSound"

  private val SOUND_RESOURCES = mapOf(
    "openbot" to ("openbot_task" to "OpenBot"),
    "warm" to ("openbot_warm" to "Warm"),
    "mech" to ("openbot_mech" to "Mechanical"),
    "bubble" to ("openbot_bubble" to "Bubbly"),
    "press" to ("openbot_press" to "Clicky"),
  )

  private val lock = Any()
  private var activePreview: Ringtone? = null

  fun setSound(context: Context, sound: String) {
    val normalized = when {
      sound == "none" || sound == "default" || SOUND_RESOURCES.containsKey(sound) -> sound
      else -> "openbot"
    }
    context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
      .edit().putString(KEY_ALERT_SOUND, normalized).apply()
    ensureChannels(context)
  }

  fun activeChannelId(context: Context, fallback: String): String {
    val sound = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
      .getString(KEY_ALERT_SOUND, null)
      ?: return fallback
    return when {
      sound == "none" -> "openbot.sound.none"
      sound == "default" -> "openbot.sound.default"
      SOUND_RESOURCES.containsKey(sound) -> "openbot.sound.$sound.v2"
      else -> fallback
    }
  }

  fun isAlertSoundChannel(channelId: String): Boolean =
    channelId.startsWith("openbot.sound.")

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val audioAttributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val channels = buildList {
      for ((sound, spec) in SOUND_RESOURCES) {
        val (rawName, label) = spec
        manager.deleteNotificationChannel("openbot.sound.$sound")
        val channel = NotificationChannel(
          "openbot.sound.$sound.v2",
          "Agent notifications ($label)",
          NotificationManager.IMPORTANCE_HIGH,
        )
        val resId = context.resources.getIdentifier(rawName, "raw", context.packageName)
        if (resId != 0) {
          channel.setSound(
            Uri.parse("android.resource://${context.packageName}/$resId"),
            audioAttributes,
          )
        }
        add(channel)
      }
      add(
        NotificationChannel(
          "openbot.sound.default",
          "Agent notifications (Android default)",
          NotificationManager.IMPORTANCE_HIGH,
        ),
      )
      add(
        NotificationChannel(
          "openbot.sound.none",
          "Agent notifications (no sound)",
          NotificationManager.IMPORTANCE_HIGH,
        ).apply {
          setSound(null, null)
          enableVibration(false)
        },
      )
    }
    manager.createNotificationChannels(channels)
  }

  fun preview(context: Context, sound: String) {
    if (sound == "none") return
    ensureChannels(context)
    val uri: Uri = if (sound == "default") {
      RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    } else {
      val rawName = SOUND_RESOURCES[sound]?.first
      val resId = rawName?.let { context.resources.getIdentifier(it, "raw", context.packageName) } ?: 0
      if (resId != 0) {
        Uri.parse("android.resource://${context.packageName}/$resId")
      } else {
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      }
    }
    synchronized(lock) {
      runCatching { activePreview?.stop() }
      val ringtone = runCatching { RingtoneManager.getRingtone(context, uri) }.getOrNull()
      activePreview = ringtone
      runCatching { ringtone?.play() }
    }
  }
}

object T3AndroidBrowserKeys {
  private val NAMED_KEYS = mapOf(
    KeyEvent.KEYCODE_DEL to "Backspace",
    KeyEvent.KEYCODE_FORWARD_DEL to "Delete",
    KeyEvent.KEYCODE_ENTER to "Enter",
    KeyEvent.KEYCODE_NUMPAD_ENTER to "Enter",
    KeyEvent.KEYCODE_TAB to "Tab",
    KeyEvent.KEYCODE_ESCAPE to "Escape",
    KeyEvent.KEYCODE_DPAD_LEFT to "ArrowLeft",
    KeyEvent.KEYCODE_DPAD_RIGHT to "ArrowRight",
    KeyEvent.KEYCODE_DPAD_UP to "ArrowUp",
    KeyEvent.KEYCODE_DPAD_DOWN to "ArrowDown",
    KeyEvent.KEYCODE_MOVE_HOME to "Home",
    KeyEvent.KEYCODE_MOVE_END to "End",
    KeyEvent.KEYCODE_PAGE_UP to "PageUp",
    KeyEvent.KEYCODE_PAGE_DOWN to "PageDown",
  )

  private val mainHandler = Handler(Looper.getMainLooper())
  private var listener: Callback<(key: String, text: String, modifiers: Double) -> Unit>? = null
  private var keyView: View? = null

  fun setListener(
    next: Callback<(key: String, text: String, modifiers: Double) -> Unit>?,
  ) {
    mainHandler.post {
      listener = next
      if (next == null) {
        detach()
      } else {
        attach(next)
      }
    }
  }

  private fun attach(
    callback: Callback<(key: String, text: String, modifiers: Double) -> Unit>,
  ) {
    val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return
    val root = activity.window?.decorView as? ViewGroup ?: return
    detach()
    val view = object : View(activity) {
      override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val payload = payload(keyCode, event) ?: return super.onKeyDown(keyCode, event)
        callback.invoke(payload.first, payload.second, payload.third.toDouble())
        return true
      }

      override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (payload(keyCode, event) != null) return true
        return super.onKeyUp(keyCode, event)
      }
    }.apply {
      isFocusable = true
      isFocusableInTouchMode = true
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      alpha = 0f
      layoutParams = ViewGroup.LayoutParams(1, 1)
    }
    root.addView(view)
    keyView = view
    view.requestFocus()
  }

  private fun detach() {
    val current = keyView ?: return
    if (current.hasFocus()) current.clearFocus()
    (current.parent as? ViewGroup)?.removeView(current)
    keyView = null
  }

  private fun payload(keyCode: Int, event: KeyEvent): Triple<String, String, Int>? {
    if ((event.flags and KeyEvent.FLAG_SOFT_KEYBOARD) != 0) return null
    val modifiers = modifierBits(event)
    NAMED_KEYS[keyCode]?.let { return Triple(it, "", modifiers) }
    val shortcut = event.isCtrlPressed || event.isMetaPressed
    if (shortcut && keyCode in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z) {
      return Triple("", ('a' + (keyCode - KeyEvent.KEYCODE_A)).toString(), modifiers)
    }
    val character = if (shortcut) event.getUnicodeChar(0) else event.unicodeChar
    if (
      character == 0 ||
      (character and KeyCharacterMap.COMBINING_ACCENT) != 0 ||
      Character.isISOControl(character)
    ) {
      return null
    }
    return Triple("", String(Character.toChars(character)), modifiers)
  }

  private fun modifierBits(event: KeyEvent): Int {
    var bits = 0
    if (event.isAltPressed) bits = bits or 1
    if (event.isCtrlPressed) bits = bits or 2
    if (event.isMetaPressed) bits = bits or 4
    if (event.isShiftPressed) bits = bits or 8
    return bits
  }
}
