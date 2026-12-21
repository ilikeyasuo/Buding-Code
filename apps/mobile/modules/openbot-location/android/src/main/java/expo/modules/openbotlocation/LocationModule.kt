package expo.modules.openbotlocation

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.CancellationSignal
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class NativeLocationFix : Record {
  @Field var latitude: Double = 0.0
  @Field var longitude: Double = 0.0
  @Field var accuracyMeters: Double? = null
  @Field var timestampMs: Double = 0.0
}

class LocationModule : Module() {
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

    AsyncFunction("getCurrentLocation") { maxAgeMs: Double, _timeoutMs: Double, promise: Promise ->
      if (permissionStatus() != "granted") {
        promise.resolve(null)
        return@AsyncFunction
      }
      readCurrentFix(maxAgeMs, promise)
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
  private fun readCurrentFix(maxAgeMs: Double, promise: Promise) {
    val context = appContext.reactContext
    val manager = context?.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    if (context == null || manager == null) {
      promise.resolve(null)
      return
    }
    val now = System.currentTimeMillis()
    val providers = listOf(
      LocationManager.GPS_PROVIDER,
      LocationManager.NETWORK_PROVIDER,
      LocationManager.PASSIVE_PROVIDER
    )
    var best: Location? = null
    for (provider in providers) {
      val candidate = runCatching { manager.getLastKnownLocation(provider) }.getOrNull() ?: continue
      val age = now - candidate.time
      if (age in 0..maxAgeMs.toLong()) {
        if (best == null || candidate.accuracy < best.accuracy) {
          best = candidate
        }
      }
    }
    if (best != null) {
      promise.resolve(toFix(best))
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val provider = when {
        manager.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
        manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
        else -> null
      }
      if (provider != null) {
        val signal = CancellationSignal()
        runCatching {
          manager.getCurrentLocation(provider, signal, context.mainExecutor) { location ->
            promise.resolve(location?.let { toFix(it) })
          }
        }.onFailure {
          promise.resolve(null)
        }
        return
      }
    }
    promise.resolve(null)
  }

  private fun toFix(location: Location): NativeLocationFix {
    val fix = NativeLocationFix()
    fix.latitude = location.latitude
    fix.longitude = location.longitude
    fix.accuracyMeters = if (location.hasAccuracy()) location.accuracy.toDouble() else null
    fix.timestampMs = location.time.toDouble()
    return fix
  }
}
