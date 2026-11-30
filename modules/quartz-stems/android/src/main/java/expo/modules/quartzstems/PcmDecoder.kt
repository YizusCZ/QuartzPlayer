package expo.modules.quartzstems

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.nio.ByteOrder

/** PCM estéreo intercalado en float, a la frecuencia original del archivo. */
class Pcm(val data: FloatArray, val frames: Int, val sampleRate: Int)

/**
 * Decodificador propio (MediaExtractor + MediaCodec), independiente del de
 * ExoPlayer: leer la cola de A no toca la reproducción.
 */
object PcmDecoder {
  /**
   * Decodifica desde `startUs` hasta `maxFrames` frames (o el final si es
   * null). Devuelve null si el archivo no es estéreo o no se puede leer.
   */
  fun decode(context: Context, uri: Uri, startUs: Long, maxFrames: Int?): Pcm? {
    val ex = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      ex.setDataSource(context, uri, null)
      val track = (0 until ex.trackCount).firstOrNull {
        ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: return null
      ex.selectTrack(track)
      val fmt = ex.getTrackFormat(track)
      if (fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT) != 2) return null
      if (startUs > 0) ex.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      val c = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME)!!)
      codec = c
      c.configure(fmt, null, null, 0)
      c.start()

      var sr = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      var floatOut = false
      val cap = maxFrames ?: (sr * 30)
      var out = FloatArray(2 * cap)
      var n = 0 // frames escritos
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      while (true) {
        if (!inputDone) {
          val i = c.dequeueInputBuffer(10_000)
          if (i >= 0) {
            val buf = c.getInputBuffer(i)!!
            val size = ex.readSampleData(buf, 0)
            if (size < 0) {
              c.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              c.queueInputBuffer(i, 0, size, ex.sampleTime, 0)
              ex.advance()
            }
          }
        }
        val o = c.dequeueOutputBuffer(info, 10_000)
        if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          val of = c.outputFormat
          sr = of.getInteger(MediaFormat.KEY_SAMPLE_RATE)
          if (of.getInteger(MediaFormat.KEY_CHANNEL_COUNT) != 2) return null
          floatOut = of.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
            of.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
          continue
        }
        if (o < 0) continue
        val ob = c.getOutputBuffer(o)!!.order(ByteOrder.nativeOrder())
        ob.position(info.offset)
        ob.limit(info.offset + info.size)
        val samples = if (floatOut) info.size / 4 else info.size / 2
        if (maxFrames == null && 2 * n + samples > out.size) out = out.copyOf(maxOf(out.size * 2, 2 * n + samples))
        val room = out.size - 2 * n
        val take = minOf(samples, room)
        if (floatOut) {
          val fb = ob.asFloatBuffer()
          fb.get(out, 2 * n, take)
        } else {
          val sb = ob.asShortBuffer()
          for (k in 0 until take) out[2 * n + k] = sb.get() / 32768f
        }
        n += take / 2
        c.releaseOutputBuffer(o, false)
        val eos = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
        if (eos || (maxFrames != null && n >= maxFrames)) break
      }
      return Pcm(out, n, sr)
    } catch (_: Throwable) {
      return null
    } finally {
      try {
        codec?.stop()
      } catch (_: Throwable) {
      }
      codec?.release()
      ex.release()
    }
  }

  /** Duración en µs según el contenedor. */
  fun durationUs(context: Context, uri: Uri): Long? {
    val ex = MediaExtractor()
    return try {
      ex.setDataSource(context, uri, null)
      (0 until ex.trackCount)
        .map { ex.getTrackFormat(it) }
        .firstOrNull { it.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
        ?.takeIf { it.containsKey(MediaFormat.KEY_DURATION) }
        ?.getLong(MediaFormat.KEY_DURATION)
    } catch (_: Throwable) {
      null
    } finally {
      ex.release()
    }
  }
}
