package expo.modules.audioroute

import android.Manifest
import android.bluetooth.BluetoothA2dp
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Reports where audio is currently playing: device kind and name, the mixer
 * output rate, the formats the device accepts and — for Bluetooth, when the
 * OS allows it — the negotiated codec, sample rate and bit depth.
 */
class AudioRouteModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No context")

  private val audioManager: AudioManager
    get() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  private val handler = Handler(Looper.getMainLooper())
  private var keepAliveTask: Int? = null
  private var cpuLock: android.os.PowerManager.WakeLock? = null
  private var wifiLock: android.net.wifi.WifiManager.WifiLock? = null

  /**
   * Between songs nothing is playing, so without these Android may sleep the
   * CPU or Wi-Fi with the screen off and the next song never loads. The time
   * limit is a safety net against a lock left behind.
   */
  private fun holdAwake(context: Context, on: Boolean) {
    try {
      if (on) {
        if (cpuLock == null) {
          val power = context.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
          cpuLock = power.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "quartz:room").apply {
            setReferenceCounted(false)
            acquire(6 * 3600_000L)
          }
        }
        if (wifiLock == null) {
          val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager
          @Suppress("DEPRECATION")
          wifiLock = wifi.createWifiLock(android.net.wifi.WifiManager.WIFI_MODE_FULL_HIGH_PERF, "quartz:room").apply {
            setReferenceCounted(false)
            acquire()
          }
        }
      } else {
        cpuLock?.let { if (it.isHeld) it.release() }
        wifiLock?.let { if (it.isHeld) it.release() }
        cpuLock = null
        wifiLock = null
      }
    } catch (_: Throwable) {
      // best-effort: the room still works with the screen on
    }
  }
  private var a2dp: BluetoothA2dp? = null

  private val deviceCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = emitSoon()
    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = emitSoon()
  }

  /** Sleep timer: a PAUSE media key reaches the app's own active media session. */
  private val sleepRunnable = Runnable {
    try {
      val now = android.os.SystemClock.uptimeMillis()
      audioManager.dispatchMediaKeyEvent(
        android.view.KeyEvent(now, now, android.view.KeyEvent.ACTION_DOWN, android.view.KeyEvent.KEYCODE_MEDIA_PAUSE, 0)
      )
      audioManager.dispatchMediaKeyEvent(
        android.view.KeyEvent(now, now, android.view.KeyEvent.ACTION_UP, android.view.KeyEvent.KEYCODE_MEDIA_PAUSE, 0)
      )
    } catch (_: Throwable) {
    }
  }

  private val emitNow = Runnable { sendEvent("onChange", current()) }
  private val emitLate = Runnable { sendEvent("onChange", current()) }

  private fun emitSoon() {
    // Routing settles a moment after the device list changes; a Bluetooth codec is
    // negotiated a little later still, so look again once it has.
    handler.removeCallbacks(emitNow)
    handler.removeCallbacks(emitLate)
    handler.postDelayed(emitNow, 400)
    handler.postDelayed(emitLate, 2500)
  }

  /** The codec (LDAC quality, aptX…) or the active headset changed. */
  private val btReceiver = object : BroadcastReceiver() {
    override fun onReceive(c: Context?, intent: Intent?) = emitSoon()
  }
  private var btReceiverOn = false

  private fun listenBluetooth(on: Boolean) {
    try {
      if (on && !btReceiverOn) {
        val filter = IntentFilter().apply {
          addAction("android.bluetooth.a2dp.profile.action.CODEC_CONFIG_CHANGED")
          addAction("android.bluetooth.a2dp.profile.action.ACTIVE_DEVICE_CHANGED")
          addAction(BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          context.registerReceiver(btReceiver, filter, Context.RECEIVER_EXPORTED)
        } else {
          @Suppress("UnspecifiedRegisterReceiverFlag")
          context.registerReceiver(btReceiver, filter)
        }
        btReceiverOn = true
      } else if (!on && btReceiverOn) {
        context.unregisterReceiver(btReceiver)
        btReceiverOn = false
      }
    } catch (_: Throwable) {
    }
  }

  override fun definition() = ModuleDefinition {
    Name("AudioRoute")
    Events("onChange")

    Function("getCurrent") { current() }

    /** Call after BLUETOOTH_CONNECT is granted so codec details become available. */
    Function("refresh") {
      connectA2dp()
      listenBluetooth(true)
      current()
    }

    Function("scheduleSleep") { ms: Double ->
      handler.removeCallbacks(sleepRunnable)
      handler.postDelayed(sleepRunnable, ms.toLong())
    }

    Function("cancelSleep") {
      handler.removeCallbacks(sleepRunnable)
    }

    /**
     * Opens the system output switcher (the same panel as the quick settings
     * media card). Android 14+; older versions fall back to Bluetooth settings.
     */
    /**
     * Keeps JS timers running with the app in the background (a listening room
     * needs its heartbeat and drift checks). React Native stops timers once the
     * activity pauses unless a headless task is active, so one is held open
     * for as long as the room lasts.
     */
    Function("setKeepAlive") { on: Boolean ->
      val rc = appContext.reactContext as? ReactContext ?: return@Function false
      holdAwake(rc, on)
      UiThreadUtil.runOnUiThread {
        val tasks = HeadlessJsTaskContext.getInstance(rc)
        val running = keepAliveTask
        if (on && (running == null || !tasks.isTaskRunning(running))) {
          keepAliveTask = try {
            tasks.startTask(HeadlessJsTaskConfig(KEEP_ALIVE_TASK, Arguments.createMap(), 0, true))
          } catch (_: Throwable) {
            null
          }
        } else if (!on && running != null) {
          if (tasks.isTaskRunning(running)) tasks.finishTask(running)
          keepAliveTask = null
        }
      }
      true
    }

    Function("showOutputSwitcher") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        try {
          if (android.media.MediaRouter2.getInstance(context).showSystemOutputSwitcher()) return@Function true
        } catch (_: Throwable) {
        }
      }
      try {
        val intent = android.content.Intent(android.provider.Settings.ACTION_BLUETOOTH_SETTINGS)
          .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        true
      } catch (_: Throwable) {
        false
      }
    }

    /**
     * Android 14+: formatos bit-perfect que acepta el DAC USB conectado
     * ("rate:encoding", p. ej. "96000:PCM 24-bit"). Vacío si no hay DAC o no lo admite.
     */
    Function("bitPerfectFormats") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return@Function emptyList<String>()
      val dev = usbOutput() ?: return@Function emptyList<String>()
      try {
        audioManager.getSupportedMixerAttributes(dev)
          .filter { it.mixerBehavior == android.media.AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT }
          .map { "${it.format.sampleRate}:${encodingName(it.format.encoding) ?: it.format.encoding}" }
          .distinct()
      } catch (_: Throwable) {
        emptyList<String>()
      }
    }

    /**
     * Android 14+: pide al sistema salida bit-perfect hacia el DAC USB con el formato más
     * parecido al de la canción (misma frecuencia; la mayor profundidad disponible).
     * `sampleRate` 0 desactiva. Devuelve el formato elegido ("rate:encoding") o null.
     */
    Function("setBitPerfect") { sampleRate: Int, bitDepth: Int ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return@Function null
      val dev = usbOutput() ?: return@Function null
      val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()
      try {
        if (sampleRate <= 0) {
          audioManager.clearPreferredMixerAttributes(attrs, dev)
          return@Function null
        }
        val options = audioManager.getSupportedMixerAttributes(dev)
          .filter { it.mixerBehavior == android.media.AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT }
        val depthOf = { e: Int ->
          when (e) {
            AudioFormat.ENCODING_PCM_16BIT -> 16
            AudioFormat.ENCODING_PCM_24BIT_PACKED -> 24
            AudioFormat.ENCODING_PCM_32BIT, AudioFormat.ENCODING_PCM_FLOAT -> 32
            else -> 0
          }
        }
        val sameRate = options.filter { it.format.sampleRate == sampleRate }
        val pick = (sameRate.ifEmpty { options })
          .sortedWith(compareBy({ kotlin.math.abs(it.format.sampleRate - sampleRate) }, { kotlin.math.abs(depthOf(it.format.encoding) - bitDepth.coerceAtLeast(16)) }))
          .firstOrNull() ?: return@Function null
        if (!audioManager.setPreferredMixerAttributes(attrs, dev, pick)) return@Function null
        emitSoon()
        "${pick.format.sampleRate}:${encodingName(pick.format.encoding) ?: pick.format.encoding}"
      } catch (_: Throwable) {
        null
      }
    }

    OnStartObserving {
      audioManager.registerAudioDeviceCallback(deviceCallback, handler)
      connectA2dp()
      listenBluetooth(true)
    }

    OnStopObserving {
      audioManager.unregisterAudioDeviceCallback(deviceCallback)
      listenBluetooth(false)
    }
  }

  private fun usbOutput(): AudioDeviceInfo? =
    audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull {
      it.type == AudioDeviceInfo.TYPE_USB_HEADSET || it.type == AudioDeviceInfo.TYPE_USB_DEVICE
    }

  private fun hasBtPermission(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

  private fun connectA2dp() {
    if (a2dp != null || !hasBtPermission()) return
    try {
      val adapter: BluetoothAdapter =
        (context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter ?: return
      adapter.getProfileProxy(context, object : BluetoothProfile.ServiceListener {
        override fun onServiceConnected(profile: Int, proxy: BluetoothProfile) {
          a2dp = proxy as BluetoothA2dp
          emitSoon()
        }
        override fun onServiceDisconnected(profile: Int) {
          a2dp = null
        }
      }, BluetoothProfile.A2DP)
    } catch (_: Throwable) {
    }
  }

  private fun activeOutput(): AudioDeviceInfo? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()
      audioManager.getAudioDevicesForAttributes(attrs).firstOrNull()?.let { return it }
    }
    val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val priority = listOf(
      AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE,
      AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER,
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET,
      AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
    )
    for (type in priority) outputs.firstOrNull { it.type == type }?.let { return it }
    return outputs.firstOrNull()
  }

  private fun kindOf(type: Int): String = when (type) {
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired"
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "bluetooth"
    AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER, AudioDeviceInfo.TYPE_BLE_BROADCAST -> "ble"
    AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY -> "usb"
    AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC, AudioDeviceInfo.TYPE_HDMI_EARC -> "hdmi"
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "speaker"
    AudioDeviceInfo.TYPE_HEARING_AID -> "hearing"
    else -> "other"
  }

  private fun encodingName(e: Int): String? = when (e) {
    AudioFormat.ENCODING_PCM_16BIT -> "PCM 16-bit"
    AudioFormat.ENCODING_PCM_24BIT_PACKED -> "PCM 24-bit"
    AudioFormat.ENCODING_PCM_32BIT -> "PCM 32-bit"
    AudioFormat.ENCODING_PCM_FLOAT -> "PCM float"
    else -> null
  }

  /** Negotiated A2DP codec via the (non-SDK) getCodecStatus; null when the OS blocks it. */
  private fun bluetoothCodec(address: String?): Map<String, Any?>? {
    val proxy = a2dp ?: return null
    if (!hasBtPermission()) return null
    return try {
      // The headset audio is actually going to: the active one, then the one at the route's address.
      val active = try {
        proxy.javaClass.getMethod("getActiveDevice").invoke(proxy) as? BluetoothDevice
      } catch (_: Throwable) {
        null
      }
      val device: BluetoothDevice = active
        ?: proxy.connectedDevices.firstOrNull { address != null && it.address == address }
        ?: proxy.connectedDevices.firstOrNull() ?: return null
      val status = proxy.javaClass.getMethod("getCodecStatus", BluetoothDevice::class.java).invoke(proxy, device)
        ?: return null
      val config = status.javaClass.getMethod("getCodecConfig").invoke(status) ?: return null
      val type = config.javaClass.getMethod("getCodecType").invoke(config) as Int
      val rateFlag = config.javaClass.getMethod("getSampleRate").invoke(config) as Int
      val bitsFlag = config.javaClass.getMethod("getBitsPerSample").invoke(config) as Int
      // Android 14+ names vendor codecs too (aptX Adaptive, LHDC…).
      val extended = try {
        val ext = config.javaClass.getMethod("getExtendedCodecType").invoke(config)
        ext?.javaClass?.getMethod("getCodecName")?.invoke(ext) as? String
      } catch (_: Throwable) {
        null
      }
      val codec = when (type) {
        0 -> "SBC"; 1 -> "AAC"; 2 -> "aptX"; 3 -> "aptX HD"; 4 -> "LDAC"; 5 -> "LC3"; 6 -> "Opus"
        else -> null
      } ?: extended?.let(::prettyCodec) ?: "Bluetooth"
      val rate = when (rateFlag) {
        1 -> 44100; 2 -> 48000; 4 -> 88200; 8 -> 96000; 16 -> 176400; 32 -> 192000
        else -> null
      }
      val bits = when (bitsFlag) { 1 -> 16; 2 -> 24; 4 -> 32; else -> null }
      mapOf("codec" to codec, "codecSampleRate" to rate, "codecBitDepth" to bits)
    } catch (_: Throwable) {
      null
    }
  }

  private fun prettyCodec(raw: String): String {
    val n = raw.trim()
    return when {
      n.contains("adaptive", true) -> "aptX Adaptive"
      n.contains("lossless", true) -> "aptX Lossless"
      n.contains("lhdc", true) -> "LHDC"
      n.contains("ldac", true) -> "LDAC"
      n.contains("hd", true) && n.contains("aptx", true) -> "aptX HD"
      n.contains("aptx", true) -> "aptX"
      else -> n
    }
  }

  private fun current(): Map<String, Any?> {
    val dev = activeOutput()
    val kind = dev?.let { kindOf(it.type) } ?: "speaker"
    val mixerRate = audioManager.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull()
    val rates = dev?.sampleRates?.toList() ?: emptyList()
    val encodings = dev?.encodings?.toList()?.mapNotNull { encodingName(it) }?.distinct() ?: emptyList()
    val address = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) dev?.address else null
    val bt = if (kind == "bluetooth") bluetoothCodec(address) else null
    val name = dev?.productName?.toString()?.takeIf { it.isNotBlank() && it != Build.MODEL }
    return mapOf(
      "kind" to kind,
      "name" to (name ?: if (kind == "speaker") "Altavoz del teléfono" else null),
      "sampleRate" to mixerRate,
      "supportedRates" to rates,
      "encodings" to encodings,
      "channels" to (dev?.channelCounts?.maxOrNull()),
      "codec" to bt?.get("codec"),
      "codecSampleRate" to bt?.get("codecSampleRate"),
      "codecBitDepth" to bt?.get("codecBitDepth"),
      "needsPermission" to (kind == "bluetooth" && !hasBtPermission()),
    )
  }
}

/** Registered in JS (src/jam/keepAlive.ts) as a task that never finishes on its own. */
private const val KEEP_ALIVE_TASK = "QuartzKeepAlive"
