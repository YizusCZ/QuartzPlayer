package expo.modules.quartzstems

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.sharedobjects.SharedObject
import expo.modules.kotlin.sharedobjects.SharedRef
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** La biblioteca Rust (native/quartz-stems), compilada por scripts/build-stems.sh. */
object StemsNative {
  val available: Boolean = try {
    System.loadLibrary("onnxruntime")
    System.loadLibrary("quartz_stems")
    true
  } catch (_: Throwable) {
    false
  }

  @JvmStatic external fun loadModel(dir: String, threads: Int): String?
  @JvmStatic external fun isModelLoaded(): Boolean
  @JvmStatic external fun render(
    aTail: FloatArray, bHead: FloatArray, sr: Int,
    battery: Float, charging: Boolean, thermal: Int, meta: LongArray,
  ): FloatArray?
  @JvmStatic external fun arm(
    rendered: FloatArray, aTail: FloatArray, bHead: FloatArray,
    bResume: Long, bClipStart: Long, sr: Int,
  ): Boolean
  @JvmStatic external fun phase(): Int
  @JvmStatic external fun disarm()
}

private const val WINDOW_S = 15
private const val B_SECONDS = 19
private const val TAG = "QuartzStems"
/** B se encola recortado este margen antes del punto de reanudación. */
private const val CLIP_MARGIN_MS = 300L

/** Fases del empalme (splice.rs). */
private const val PH_IDLE = 0
private const val PH_PLAY = 2
private const val PH_DONE = 4
private const val PH_FAILED = 5

/** Lo que sigue haciendo falta una vez armado (sin los buffers de audio). */
private class Armed(val bUri: String, val sr: Int, val bResume: Long, val clipMs: Long)

private class Prepared(
  val aUri: String,
  val bUri: String,
  val sr: Int,
  val rendered: FloatArray,
  val aTail: FloatArray,
  val bHead: FloatArray,
  val bResume: Long,
  val clipMs: Long,
)

@OptIn(UnstableApi::class)
class QuartzStemsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("sin contexto")

  @Volatile private var prepared: Prepared? = null
  @Volatile private var armed: Armed? = null
  private var exo: ExoPlayer? = null
  private var queued = false
  private var lastPhase = PH_IDLE
  private val main = Handler(Looper.getMainLooper())

  private val listener = object : Player.Listener {
    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      val p = exo ?: return
      if (!queued || reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO || p.currentMediaItemIndex != 1) return
      val prep = armed
      queued = false
      armed = null
      Log.i(TAG, "transición completada; B continúa en ${prep?.bResume} frames")
      // A ya no hace falta en la lista: la cola vuelve a ser de un elemento.
      main.post {
        try {
          if (p.mediaItemCount > 1 && p.currentMediaItemIndex == 1) p.removeMediaItem(0)
        } catch (_: Throwable) {
        }
      }
      sendEvent(
        "onCommitted",
        mapOf(
          "bUri" to (prep?.bUri ?: ""),
          // Posición real de B = posición del reproductor + offset: el ítem
          // empieza en el clip y el empalme descarta hasta `bResume`, así
          // que su tiempo 0 suena con el contenido de `bResume`.
          "offset" to (if (prep != null) prep.bResume.toDouble() / prep.sr else 0.0),
        ),
      )
    }
  }

  private val poll = object : Runnable {
    override fun run() {
      val ph = StemsNative.phase()
      if (ph != lastPhase) {
        lastPhase = ph
        onPhase(ph)
      }
      if (ph != PH_IDLE && ph != PH_DONE && ph != PH_FAILED) main.postDelayed(this, 50)
    }
  }

  private fun onPhase(ph: Int) {
    Log.i(TAG, "fase del empalme: $ph")
    sendEvent("onStemsState", mapOf("phase" to ph))
    val p = exo ?: return
    val prep = armed ?: return
    when (ph) {
      PH_PLAY -> if (!queued && p.mediaItemCount == 1) {
        // La transición ya suena: B entra en la lista sin cortes, recortado.
        val item = MediaItem.Builder()
          .setUri(Uri.parse(prep.bUri))
          .setClippingConfiguration(
            MediaItem.ClippingConfiguration.Builder().setStartPositionMs(prep.clipMs).build()
          )
          .build()
        p.addMediaItem(item)
        queued = true
      }
      PH_FAILED -> dropQueued()
    }
  }

  private fun dropQueued() {
    val p = exo ?: return
    if (queued && p.currentMediaItemIndex == 0 && p.mediaItemCount > 1) p.removeMediaItem(1)
    queued = false
  }

  private fun fail(reason: String): Map<String, Any> {
    Log.i(TAG, "transición descartada: $reason")
    return mapOf("ok" to false, "reason" to reason)
  }

  private fun exoOf(player: SharedObject): ExoPlayer? = (player as? SharedRef<*>)?.ref as? ExoPlayer

  private fun device(): Triple<Float, Boolean, Int> {
    val bat = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val level = bat?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = bat?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
    val status = bat?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
    val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
    val pct = if (level >= 0 && scale > 0) level.toFloat() / scale else -1f
    val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val thermal = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) pm.currentThermalStatus else 0
    val saver = pm.isPowerSaveMode
    // Ahorro de energía: se trata como batería baja.
    return Triple(if (saver && !charging) 0f else pct, charging, thermal)
  }

  override fun definition() = ModuleDefinition {
    Name("QuartzStems")

    Events("onCommitted", "onStemsState")

    Constant("available") { StemsNative.available }

    Function("isModelLoaded") { StemsNative.available && StemsNative.isModelLoaded() }

    /** Carga Spleeter (4 archivos .fp16.onnx en `dir`). Null si fue bien. */
    AsyncFunction("loadModel") Coroutine { dir: String ->
      withContext(Dispatchers.Default) {
        if (!StemsNative.available) return@withContext "biblioteca nativa no disponible"
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
        val path = Uri.parse(dir).path ?: dir
        StemsNative.loadModel(path, 4)
      }
    }

    /**
     * Decodifica la cola de A y el inicio de B, separa y renderiza la
     * transición. No toca la reproducción; `arm` la activa después.
     */
    AsyncFunction("prepare") Coroutine { aUri: String, bUri: String ->
      withContext(Dispatchers.Default) {
        if (!StemsNative.available) return@withContext fail("native")
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
        val t0 = System.currentTimeMillis()
        val a = Uri.parse(aUri)
        val b = Uri.parse(bUri)
        val durUs = PcmDecoder.durationUs(context, a) ?: return@withContext fail("duration")
        val aPcm = PcmDecoder.decode(context, a, durUs - (WINDOW_S + 2) * 1_000_000L, null)
          ?: return@withContext fail("decodeA")
        val sr = aPcm.sampleRate
        val w = WINDOW_S * sr
        if (aPcm.frames < w) return@withContext fail("shortA")
        val bPcm = PcmDecoder.decode(context, b, 0, B_SECONDS * sr)
          ?: return@withContext fail("decodeB")
        // Frecuencias distintas obligarían a recrear el AudioTrack en el
        // cambio de pista (un corte en medio de B): no se intenta.
        if (bPcm.sampleRate != sr) return@withContext fail("rate")
        if (bPcm.frames < B_SECONDS * sr * 9 / 10) return@withContext fail("shortB")
        val aTail = aPcm.data.copyOfRange(2 * (aPcm.frames - w), 2 * aPcm.frames)
        val bHead = bPcm.data.copyOf(2 * bPcm.frames)
        val decodeMs = System.currentTimeMillis() - t0

        val (battery, charging, thermal) = device()
        val meta = LongArray(9)
        val rendered = try {
          StemsNative.render(aTail, bHead, sr, battery, charging, thermal, meta)
        } catch (e: Throwable) {
          Log.w(TAG, "render falló", e)
          return@withContext fail((e.message ?: "render"))
        } ?: return@withContext fail("render")
        val bResume = meta[1]
        val clipMs = (bResume * 1000L / sr - CLIP_MARGIN_MS).coerceAtLeast(0L)
        prepared = Prepared(aUri, bUri, sr, rendered, aTail, bHead, bResume, clipMs)
        val totalMs = System.currentTimeMillis() - t0
        Log.i(
          TAG,
          "preparada en $totalMs ms (decodificar $decodeMs, cargar modelo ${meta[8]}, separar ${meta[7]}, " +
            "render ${meta[5]}) stems=${meta[2] == 1L} bpm ${meta[3] / 100.0}→${meta[4] / 100.0} " +
            "beatmatch=${meta[6] == 1L} sr=$sr",
        )
        mapOf(
          "ok" to true,
          "stemAware" to (meta[2] == 1L),
          "bpmA" to meta[3] / 100.0,
          "bpmB" to meta[4] / 100.0,
          "beatmatched" to (meta[6] == 1L),
          "renderMs" to meta[5],
          "separateMs" to meta[7],
          "decodeMs" to decodeMs,
          "loadMs" to meta[8],
          "totalMs" to totalMs,
          "bResume" to bResume.toDouble() / sr,
          "sampleRate" to sr,
        )
      }
    }

    /**
     * Activa el empalme sobre el stream que está sonando. Llamar cuando a A le
     * quedan ~17 s: el empalme busca por contenido el inicio de la cola.
     */
    AsyncFunction("arm") { player: SharedObject, aUri: String ->
      val prep = prepared ?: return@AsyncFunction false
      if (prep.aUri != aUri) return@AsyncFunction false
      val p = exoOf(player) ?: return@AsyncFunction false
      if (p.mediaItemCount != 1) return@AsyncFunction false
      if (exo !== p) {
        exo?.removeListener(listener)
        p.addListener(listener)
        exo = p
      }
      queued = false
      val clipFrame = prep.clipMs * prep.sr / 1000L
      val ok = StemsNative.arm(prep.rendered, prep.aTail, prep.bHead, prep.bResume, clipFrame, prep.sr)
      // Rust ya tiene su copia: se sueltan ~20 MB de buffers de Kotlin.
      armed = Armed(prep.bUri, prep.sr, prep.bResume, prep.clipMs)
      prepared = null
      Log.i(TAG, "armado: $ok")
      lastPhase = -1
      main.removeCallbacks(poll)
      main.post(poll)
      ok
    }.runOnQueue(Queues.MAIN)

    /** Cancela todo (seek, salto, cambio de cola). Seguro llamarlo siempre. */
    AsyncFunction("cancel") { ->
      StemsNative.takeIf { it.available }?.disarm()
      main.removeCallbacks(poll)
      dropQueued()
      prepared = null
      armed = null
      lastPhase = PH_IDLE
      true
    }.runOnQueue(Queues.MAIN)

    Function("phase") { if (StemsNative.available) StemsNative.phase() else PH_IDLE }

    OnDestroy {
      main.removeCallbacks(poll)
      exo?.removeListener(listener)
      exo = null
    }
  }
}
