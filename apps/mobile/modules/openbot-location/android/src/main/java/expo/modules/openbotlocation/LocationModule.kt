package expo.modules.openbotlocation

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Geocoder
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class NativeLocationFix : Record {
  @Field var latitude: Double = 0.0
  @Field var longitude: Double = 0.0
  @Field var accuracyMeters: Double? = null
  @Field var timestampMs: Double = 0.0
  @Field var place: String? = null
}

class LocationModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val geocodeExecutor = Executors.newSingleThreadExecutor()

  override fun definition() = ModuleDefinition {
    Name("OpenBotLocation")

    Function("isAvailable") {
      val context = appContext.reactContext ?: return@Function false
      context.getSystemService(Context.LOCATION_SERVICE) is LocationManager
    }

    AsyncFunction("getForegroundPermissionStatus") {
      permissionStatus()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("requestForegroundPermission") { promise: Promise ->
      val current = permissionStatus()
      if (current == "granted") {
        promise.resolve("granted")
        return@AsyncFunction
      }
      val permissions = appContext.permissions
      if (permissions == null) {
        promise.resolve("blocked")
        return@AsyncFunction
      }
      permissions.askForPermissions(
        {
          promise.resolve(permissionStatus())
        },
        Manifest.permission.ACCESS_FINE_LOCATION,
        Manifest.permission.ACCESS_COARSE_LOCATION
      )
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getCurrentLocation") { maxAgeMs: Double, timeoutMs: Double, promise: Promise ->
      if (permissionStatus() != "granted") {
        promise.resolve(null)
        return@AsyncFunction
      }
      readCurrentFix(maxAgeMs, timeoutMs, promise)
    }.runOnQueue(Queues.MAIN)
  }

  private fun permissionStatus(): String {
    val context = appContext.reactContext ?: return "blocked"
    val fine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
    val coarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
    if (fine == PackageManager.PERMISSION_GRANTED || coarse == PackageManager.PERMISSION_GRANTED) {
      return "granted"
    }
    return "undetermined"
  }

  @SuppressLint("MissingPermission")
  private fun readCurrentFix(maxAgeMs: Double, timeoutMs: Double, promise: Promise) {
    val context = appContext.reactContext
    val manager = context?.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    if (context == null || manager == null) {
      promise.resolve(null)
      return
    }
    val now = System.currentTimeMillis()
    val providers = buildList {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(LocationManager.FUSED_PROVIDER)
      add(LocationManager.GPS_PROVIDER)
      add(LocationManager.NETWORK_PROVIDER)
      add(LocationManager.PASSIVE_PROVIDER)
    }
    var bestFresh: Location? = null
    var bestStale: Location? = null
    for (provider in providers) {
      val candidate = runCatching { manager.getLastKnownLocation(provider) }.getOrNull() ?: continue
      if (bestStale == null || candidate.time > bestStale.time) {
        bestStale = candidate
      }
      val age = now - candidate.time
      if (age in 0..maxAgeMs.toLong()) {
        if (bestFresh == null || candidate.accuracy < bestFresh.accuracy) {
          bestFresh = candidate
        }
      }
    }
    if (bestFresh != null) {
      resolveLocation(context, bestFresh, promise)
      return
    }

    val provider = providers.firstOrNull { candidate ->
      candidate != LocationManager.PASSIVE_PROVIDER &&
        runCatching { manager.isProviderEnabled(candidate) }.getOrDefault(false)
    }
    if (provider == null) {
      resolveLocation(context, bestStale, promise)
      return
    }

    val effectiveTimeoutMs = timeoutMs.toLong().coerceIn(1_000L, 60_000L)
    val settled = AtomicBoolean(false)
    fun finish(location: Location?) {
      if (settled.compareAndSet(false, true)) {
        resolveLocation(context, location, promise)
      }
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val signal = CancellationSignal()
      val timeoutRunnable = Runnable {
        signal.cancel()
        finish(bestStale)
      }
      mainHandler.postDelayed(timeoutRunnable, effectiveTimeoutMs)
      runCatching {
        manager.getCurrentLocation(provider, signal, context.mainExecutor) { location ->
          mainHandler.removeCallbacks(timeoutRunnable)
          finish(location ?: bestStale)
        }
      }.onFailure {
        mainHandler.removeCallbacks(timeoutRunnable)
        finish(bestStale)
      }
      return
    }

    var activeListener: LocationListener? = null
    val timeoutRunnable = Runnable {
      activeListener?.let { runCatching { manager.removeUpdates(it) } }
      finish(bestStale)
    }
    val listener = object : LocationListener {
      override fun onLocationChanged(location: Location) {
        mainHandler.removeCallbacks(timeoutRunnable)
        runCatching { manager.removeUpdates(this) }
        finish(location)
      }

      @Deprecated("Deprecated in Android API")
      override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
      override fun onProviderEnabled(provider: String) {}
      override fun onProviderDisabled(provider: String) {}
    }
    activeListener = listener
    mainHandler.postDelayed(timeoutRunnable, effectiveTimeoutMs)
    runCatching {
      @Suppress("DEPRECATION")
      manager.requestSingleUpdate(provider, listener, Looper.getMainLooper())
    }.onFailure {
      mainHandler.removeCallbacks(timeoutRunnable)
      runCatching { manager.removeUpdates(listener) }
      finish(bestStale)
    }
  }

  private fun resolveLocation(context: Context, location: Location?, promise: Promise) {
    if (location == null) {
      promise.resolve(null)
      return
    }
    geocodeExecutor.execute {
      val place = reverseGeocode(context, location)
      val fix = toFix(location, place)
      mainHandler.post { promise.resolve(fix) }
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

  private fun toFix(location: Location, place: String?): NativeLocationFix {
    val fix = NativeLocationFix()
    fix.latitude = location.latitude
    fix.longitude = location.longitude
    fix.accuracyMeters = if (location.hasAccuracy()) location.accuracy.toDouble() else null
    fix.timestampMs = location.time.toDouble()
    fix.place = place
    return fix
  }
}
