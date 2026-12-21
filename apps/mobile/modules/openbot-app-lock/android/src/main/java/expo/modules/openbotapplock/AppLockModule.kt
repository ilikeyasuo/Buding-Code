package expo.modules.openbotapplock

import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.SystemClock
import android.view.WindowManager
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

class AwayState : Record {
  @Field var awayMs: Double? = null
  @Field var phoneLocked: Boolean = false
}

class BiometricStatus : Record {
  @Field var available: Boolean = false
  @Field var kind: String = "none"
}

class BiometricAuthOutcome : Record {
  @Field var success: Boolean = false
  @Field var reason: String? = null
}

private const val REQUEST_CODE_CONFIRM_CREDENTIAL = 7941

class AppLockModule : Module() {
  private var enabled = false
  private var secureScreen = false
  private var watchPhoneLock = false
  private var awaySince: Long? = null
  private var phoneLocked = false
  private val started = mutableSetOf<Int>()
  private var callbacks: Application.ActivityLifecycleCallbacks? = null
  private var screenReceiver: BroadcastReceiver? = null
  private var pendingCredentialPromise: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("OpenBotAppLock")

    AsyncFunction("configure") { enabled: Boolean, watchPhoneLock: Boolean ->
      configure(enabled, watchPhoneLock)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setSecureScreen") { secure: Boolean ->
      secureScreen = secure
      appContext.currentActivity?.let { applySecureFlag(it) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("takeAway") {
      val state = AwayState()
      state.awayMs = awaySince?.let { (SystemClock.elapsedRealtime() - it).toDouble() }
      state.phoneLocked = phoneLocked
      awaySince = null
      phoneLocked = false
      state
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("derivePin") { pin: String, saltHex: String, iterations: Int ->
      derivePin(pin, saltHex, iterations)
    }

    AsyncFunction("getBiometricStatus") {
      readBiometricStatus()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("authenticate") { promptMessage: String, cancelLabel: String, promise: Promise ->
      authenticateDevice(promptMessage, cancelLabel, promise)
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, (requestCode, resultCode, _) ->
      if (requestCode == REQUEST_CODE_CONFIRM_CREDENTIAL) {
        val promise = pendingCredentialPromise
        pendingCredentialPromise = null
        val outcome = BiometricAuthOutcome()
        outcome.success = resultCode == Activity.RESULT_OK
        outcome.reason = if (outcome.success) null else "cancel"
        promise?.resolve(outcome)
      }
    }

    OnDestroy {
      val application = appContext.reactContext?.applicationContext as? Application
      callbacks?.let { application?.unregisterActivityLifecycleCallbacks(it) }
      callbacks = null
      setScreenReceiver(false)
    }
  }

  private fun configure(enabled: Boolean, watchPhoneLock: Boolean) {
    this.enabled = enabled
    this.watchPhoneLock = enabled && watchPhoneLock
    if (!enabled) {
      awaySince = null
      phoneLocked = false
    }
    if ((enabled || secureScreen) && callbacks == null) listen()
    setScreenReceiver(this.watchPhoneLock)
    appContext.currentActivity?.let { applySecureFlag(it) }
  }

  private fun listen() {
    val application = appContext.reactContext?.applicationContext as? Application ?: return
    appContext.currentActivity?.let { started.add(System.identityHashCode(it)) }
    val next = object : Application.ActivityLifecycleCallbacks {
      override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = applySecureFlag(activity)
      override fun onActivityStarted(activity: Activity) {
        started.add(System.identityHashCode(activity))
        applySecureFlag(activity)
      }
      override fun onActivityResumed(activity: Activity) = applySecureFlag(activity)
      override fun onActivityPaused(activity: Activity) = Unit
      override fun onActivityStopped(activity: Activity) {
        started.remove(System.identityHashCode(activity))
        if (enabled && started.isEmpty() && !activity.isChangingConfigurations && awaySince == null) {
          awaySince = SystemClock.elapsedRealtime()
        }
      }
      override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
      override fun onActivityDestroyed(activity: Activity) {
        started.remove(System.identityHashCode(activity))
      }
    }
    application.registerActivityLifecycleCallbacks(next)
    callbacks = next
  }

  private fun setScreenReceiver(on: Boolean) {
    val context = appContext.reactContext?.applicationContext ?: return
    if (on && screenReceiver == null) {
      val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
          if (intent.action == Intent.ACTION_SCREEN_OFF && enabled) phoneLocked = true
        }
      }
      ContextCompat.registerReceiver(
        context,
        receiver,
        IntentFilter(Intent.ACTION_SCREEN_OFF),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      screenReceiver = receiver
    } else if (!on && screenReceiver != null) {
      runCatching { context.unregisterReceiver(screenReceiver) }
      screenReceiver = null
    }
  }

  private fun applySecureFlag(activity: Activity) {
    val protect = enabled || secureScreen
    if (protect) {
      activity.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      activity.setRecentsScreenshotEnabled(!protect)
    }
  }

  private fun readBiometricStatus(): BiometricStatus {
    val context = appContext.reactContext
    val status = BiometricStatus()
    if (context == null) return status
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val manager = context.getSystemService(Context.BIOMETRIC_SERVICE) as? BiometricManager
      val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.BIOMETRIC_WEAK or
        BiometricManager.Authenticators.DEVICE_CREDENTIAL
      if (manager?.canAuthenticate(authenticators) == BiometricManager.BIOMETRIC_SUCCESS) {
        status.available = true
        status.kind = "phone"
        return status
      }
    }
    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    if (keyguard?.isDeviceSecure == true) {
      status.available = true
      status.kind = "phone"
    }
    return status
  }

  private fun authenticateDevice(promptMessage: String, cancelLabel: String, promise: Promise) {
    val activity = appContext.currentActivity
    if (activity == null) {
      val outcome = BiometricAuthOutcome()
      outcome.success = false
      outcome.reason = "unavailable"
      promise.resolve(outcome)
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.BIOMETRIC_WEAK or
        BiometricManager.Authenticators.DEVICE_CREDENTIAL
      val prompt = BiometricPrompt.Builder(activity)
        .setTitle(promptMessage)
        .setAllowedAuthenticators(authenticators)
        .build()
      val signal = CancellationSignal()
      prompt.authenticate(
        signal,
        activity.mainExecutor,
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            val outcome = BiometricAuthOutcome()
            outcome.success = true
            promise.resolve(outcome)
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            val outcome = BiometricAuthOutcome()
            outcome.success = false
            outcome.reason = if (errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED ||
              errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED
            ) "cancel" else "failed"
            promise.resolve(outcome)
          }
        }
      )
      return
    }
    val keyguard = activity.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    @Suppress("DEPRECATION")
    val intent = keyguard?.createConfirmDeviceCredentialIntent(promptMessage, cancelLabel)
    if (intent == null) {
      val outcome = BiometricAuthOutcome()
      outcome.success = false
      outcome.reason = "unavailable"
      promise.resolve(outcome)
      return
    }
    pendingCredentialPromise = promise
    activity.startActivityForResult(intent, REQUEST_CODE_CONFIRM_CREDENTIAL)
  }
}

private fun derivePin(pin: String, saltHex: String, iterations: Int): String {
  require(pin.isNotEmpty() && iterations > 0 && saltHex.isNotEmpty() && saltHex.length % 2 == 0)
  val salt = ByteArray(saltHex.length / 2) { saltHex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
  val mac = Mac.getInstance("HmacSHA256")
  mac.init(SecretKeySpec(pin.toByteArray(Charsets.UTF_8), "HmacSHA256"))
  mac.update(salt)
  var block = mac.doFinal(byteArrayOf(0, 0, 0, 1))
  val key = block.copyOf()
  repeat(iterations - 1) {
    block = mac.doFinal(block)
    for (index in key.indices) key[index] = (key[index].toInt() xor block[index].toInt()).toByte()
  }
  return key.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
}
