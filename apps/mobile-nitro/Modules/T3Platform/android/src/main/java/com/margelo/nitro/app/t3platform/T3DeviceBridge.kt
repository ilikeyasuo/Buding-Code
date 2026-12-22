package com.margelo.nitro.app.t3platform

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import android.location.Geocoder
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.margelo.nitro.renderer.AndroidHost
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject

/**
 * Native Android bridge for LocationManager, Health Connect checks, BiometricPrompt,
 * FLAG_SECURE privacy curtain, and FLAG_KEEP_SCREEN_ON keep-awake.
 */
object T3AndroidDeviceBridge {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val requestSeq = AtomicInteger(0)
  @Volatile private var privacyCurtainEnabled = false
  @Volatile private var keepAwakeEnabled = false

  fun applyWindowFlags(activity: Activity) {
    mainHandler.post {
      val window = activity.window ?: return@post
      if (privacyCurtainEnabled) {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      } else {
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
      if (keepAwakeEnabled) {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }
  }

  fun setPrivacyCurtainEnabled(enabled: Boolean) {
    privacyCurtainEnabled = enabled
    runCatching { AndroidHost.activity }.getOrNull()?.let { applyWindowFlags(it) }
  }

  fun setKeepAwake(enabled: Boolean) {
    keepAwakeEnabled = enabled
    runCatching { AndroidHost.activity }.getOrNull()?.let { applyWindowFlags(it) }
  }

  fun getBiometricType(context: Context): String {
    val manager = BiometricManager.from(context)
    val biometricStatus = manager.canAuthenticate(
      BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.BIOMETRIC_WEAK,
    )
    if (biometricStatus == BiometricManager.BIOMETRIC_SUCCESS) return "biometric"
    val credentialStatus = manager.canAuthenticate(
      BiometricManager.Authenticators.DEVICE_CREDENTIAL,
    )
    if (credentialStatus == BiometricManager.BIOMETRIC_SUCCESS) return "passcode"
    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    if (keyguard?.isDeviceSecure == true) return "passcode"
    return "none"
  }

  suspend fun authenticateBiometric(reason: String): String {
    val context = AndroidHost.context
    val type = getBiometricType(context)
    if (type == "none") return "unavailable"
    val activity = runCatching { AndroidHost.activity }.getOrNull() as? FragmentActivity
      ?: return "unavailable"

    val authenticators =
      BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.BIOMETRIC_WEAK or
        BiometricManager.Authenticators.DEVICE_CREDENTIAL
    val promptTitle = reason.trim().ifEmpty { "Authenticate to continue" }

    return suspendCancellableCoroutine { cont ->
      val settled = AtomicBoolean(false)
      fun resolve(value: String) {
        if (settled.compareAndSet(false, true) && cont.isActive) {
          cont.resume(value)
        }
      }
      mainHandler.post {
        try {
          val executor = ContextCompat.getMainExecutor(activity)
          val prompt = BiometricPrompt(
            activity,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
              override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                resolve("authenticated")
              }

              override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                val status = when (errorCode) {
                  BiometricPrompt.ERROR_USER_CANCELED,
                  BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                  BiometricPrompt.ERROR_CANCELED,
                  -> "cancelled"
                  BiometricPrompt.ERROR_HW_NOT_PRESENT,
                  BiometricPrompt.ERROR_HW_UNAVAILABLE,
                  BiometricPrompt.ERROR_NO_BIOMETRICS,
                  BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL,
                  -> "unavailable"
                  else -> "failed"
                }
                resolve(status)
              }

              override fun onAuthenticationFailed() {
                // Keep prompt open until system reports final error or user cancels.
              }
            },
          )
          val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(promptTitle)
            .setAllowedAuthenticators(authenticators)
            .build()
          prompt.authenticate(info)
          cont.invokeOnCancellation {
            mainHandler.post { runCatching { prompt.cancelAuthentication() } }
          }
        } catch (_: Throwable) {
          resolve("unavailable")
        }
      }
    }
  }

  suspend fun getCurrentLocation(mayAskPermission: Boolean): String {
    val context = AndroidHost.context
    if (!hasLocationPermission(context)) {
      if (!mayAskPermission) {
        return JSONObject()
          .put("ok", false)
          .put("permissionDenied", true)
          .put(
            "error",
            "Location permission has not been granted yet.",
          )
          .toString()
      }
      val granted = requestLocationPermission()
      if (!granted) {
        return JSONObject()
          .put("ok", false)
          .put("permissionDenied", true)
          .put(
            "error",
            "Location permission was denied. Enable Location access in Android Settings.",
          )
          .toString()
      }
    }
    val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      ?: return JSONObject()
        .put("ok", false)
        .put("error", "Location service is not available on this device.")
        .toString()

    val provider = pickProvider(manager)
      ?: return JSONObject()
        .put("ok", false)
        .put("error", "Location providers are disabled. Turn on Location in device settings.")
        .toString()

    val location = captureLocation(context, manager, provider)
      ?: return JSONObject()
        .put("ok", false)
        .put("error", "Could not determine current location.")
        .toString()

    val place = reverseGeocode(context, location)
    val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
      timeZone = TimeZone.getTimeZone("UTC")
    }.format(Date(if (location.time > 0L) location.time else System.currentTimeMillis()))

    return JSONObject().apply {
      put("ok", true)
      put("latitude", location.latitude)
      put("longitude", location.longitude)
      if (location.hasAccuracy()) put("accuracyMeters", location.accuracy.toDouble())
      put("capturedAt", iso)
      if (!place.isNullOrBlank()) put("place", place)
    }.toString()
  }

  fun readHealthData(
    @Suppress("UNUSED_PARAMETER") optionsJson: String,
    @Suppress("UNUSED_PARAMETER") mayAskPermission: Boolean,
  ): String {
    val available = isHealthConnectAvailable(AndroidHost.context)
    val error = if (available) {
      "Health Connect is installed on this device, but native Health Connect read permissions are not yet authorized in this build."
    } else {
      "Health Connect is not available on this Android device."
    }
    return JSONObject()
      .put("ok", false)
      .put("error", error)
      .toString()
  }

  fun writeHealthData(
    @Suppress("UNUSED_PARAMETER") samplesJson: String,
    @Suppress("UNUSED_PARAMETER") mayAskPermission: Boolean,
  ): String {
    val available = isHealthConnectAvailable(AndroidHost.context)
    val error = if (available) {
      "Health Connect is installed on this device, but native Health Connect write permissions are not yet authorized in this build."
    } else {
      "Health Connect is not available on this Android device; health samples were not saved."
    }
    return JSONObject()
      .put("ok", false)
      .put("savedCount", 0)
      .put("error", error)
      .toString()
  }

  private fun isHealthConnectAvailable(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      if (runCatching { context.getSystemService("healthconnect") != null }.getOrDefault(false)) {
        return true
      }
    }
    return runCatching {
      context.packageManager.getPackageInfo("com.google.android.apps.healthdata", 0)
      true
    }.getOrDefault(false)
  }

  private fun hasLocationPermission(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED

  private suspend fun requestLocationPermission(): Boolean =
    suspendCancellableCoroutine { cont ->
      mainHandler.post {
        val activity = runCatching { AndroidHost.activity }.getOrNull()
        if (activity == null) {
          if (cont.isActive) cont.resume(false)
          return@post
        }
        val key = "t3_platform_location_${requestSeq.incrementAndGet()}"
        val unregistered = AtomicBoolean(false)
        var launcher: ActivityResultLauncher<Array<String>>? = null
        fun cleanup() {
          if (unregistered.compareAndSet(false, true)) {
            runCatching { launcher?.unregister() }
          }
        }
        launcher = activity.activityResultRegistry.register(
          key,
          ActivityResultContracts.RequestMultiplePermissions(),
        ) { results ->
          cleanup()
          val granted = results[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            results[Manifest.permission.ACCESS_COARSE_LOCATION] == true
          if (cont.isActive) cont.resume(granted)
        }
        cont.invokeOnCancellation { mainHandler.post { cleanup() } }
        launcher.launch(
          arrayOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
          ),
        )
      }
    }

  private fun pickProvider(manager: LocationManager): String? {
    val preferred = buildList {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(LocationManager.FUSED_PROVIDER)
      add(LocationManager.GPS_PROVIDER)
      add(LocationManager.NETWORK_PROVIDER)
      add(LocationManager.PASSIVE_PROVIDER)
    }
    return preferred.firstOrNull { provider ->
      runCatching { manager.isProviderEnabled(provider) }.getOrDefault(false)
    }
  }

  @SuppressLint("MissingPermission")
  private suspend fun captureLocation(
    context: Context,
    manager: LocationManager,
    provider: String,
  ): Location? =
    suspendCancellableCoroutine { cont ->
      val settled = AtomicBoolean(false)
      fun finish(location: Location?) {
        if (settled.compareAndSet(false, true) && cont.isActive) {
          cont.resume(location)
        }
      }

      val lastKnown = listOf(
        provider,
        LocationManager.GPS_PROVIDER,
        LocationManager.NETWORK_PROVIDER,
      ).distinct().mapNotNull { candidate ->
        runCatching { manager.getLastKnownLocation(candidate) }.getOrNull()
      }.maxByOrNull { it.time }

      val timeout = Runnable { finish(lastKnown) }
      mainHandler.postDelayed(timeout, 12_000L)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val signal = CancellationSignal()
        cont.invokeOnCancellation {
          mainHandler.removeCallbacks(timeout)
          signal.cancel()
        }
        try {
          manager.getCurrentLocation(provider, signal, context.mainExecutor) { loc ->
            mainHandler.removeCallbacks(timeout)
            finish(loc ?: lastKnown)
          }
        } catch (_: Throwable) {
          mainHandler.removeCallbacks(timeout)
          finish(lastKnown)
        }
      } else {
        val listener = object : LocationListener {
          override fun onLocationChanged(location: Location) {
            mainHandler.removeCallbacks(timeout)
            runCatching { manager.removeUpdates(this) }
            finish(location)
          }

          @Deprecated("Deprecated in Android API")
          override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) {}
          override fun onProviderEnabled(provider: String) {}
          override fun onProviderDisabled(provider: String) {}
        }
        cont.invokeOnCancellation {
          mainHandler.removeCallbacks(timeout)
          mainHandler.post { runCatching { manager.removeUpdates(listener) } }
        }
        mainHandler.post {
          try {
            @Suppress("DEPRECATION")
            manager.requestSingleUpdate(provider, listener, Looper.getMainLooper())
          } catch (_: Throwable) {
            mainHandler.removeCallbacks(timeout)
            finish(lastKnown)
          }
        }
      }
    }

  private fun reverseGeocode(context: Context, location: Location): String? {
    if (!Geocoder.isPresent()) return null
    return runCatching {
      @Suppress("DEPRECATION")
      val address = Geocoder(context, Locale.getDefault())
        .getFromLocation(location.latitude, location.longitude, 1)
        ?.firstOrNull()
        ?: return null
      listOfNotNull(address.locality, address.adminArea, address.countryName)
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .takeIf { it.isNotEmpty() }
        ?.joinToString(", ")
    }.getOrNull()
  }
}
