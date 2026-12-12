package expo.modules.quartzcast

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.wifi.WifiManager
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.common.images.WebImage
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.util.concurrent.Executors

/**
 * Lo que Quartz necesita para sonar fuera del teléfono y recibir enlaces:
 *  - Texto compartido desde otras apps (enlaces de Spotify, Deezer, Apple Music…).
 *  - Descubrimiento DLNA/UPnP por SSDP (el control SOAP se hace desde JS con fetch).
 *  - Un servidor HTTP local que sirve archivos del teléfono o reenvía streams.
 *  - Chromecast con el receptor multimedia por defecto.
 */
class QuartzCastModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No context")

  private val server by lazy { MediaServer(context.applicationContext) }
  private val io = Executors.newCachedThreadPool()
  private var lastSharedIntent: Intent? = null

  /* ───────── Chromecast ───────── */

  private var castContext: CastContext? = null
  private var router: MediaRouter? = null
  private val selector by lazy {
    MediaRouteSelector.Builder()
      .addControlCategory(CastMediaControlIntent.categoryForCast(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID))
      .build()
  }

  private val routerCallback = object : MediaRouter.Callback() {
    override fun onRouteAdded(router: MediaRouter, route: MediaRouter.RouteInfo) = emitDevices()
    override fun onRouteRemoved(router: MediaRouter, route: MediaRouter.RouteInfo) = emitDevices()
    override fun onRouteChanged(router: MediaRouter, route: MediaRouter.RouteInfo) = emitDevices()
  }

  private val mediaCallback = object : RemoteMediaClient.Callback() {
    override fun onStatusUpdated() = emitStatus()
  }
  private val progressListener = RemoteMediaClient.ProgressListener { _, _ -> emitStatus() }

  private val sessionListener = object : SessionManagerListener<CastSession> {
    override fun onSessionStarted(session: CastSession, sessionId: String) = attach(session)
    override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) = attach(session)
    override fun onSessionStartFailed(session: CastSession, error: Int) =
      sendEvent("onCastState", mapOf("state" to "failed", "error" to error))
    override fun onSessionEnded(session: CastSession, error: Int) {
      session.remoteMediaClient?.unregisterCallback(mediaCallback)
      session.remoteMediaClient?.removeProgressListener(progressListener)
      sendEvent("onCastState", mapOf("state" to "disconnected"))
    }
    override fun onSessionSuspended(session: CastSession, reason: Int) =
      sendEvent("onCastState", mapOf("state" to "suspended"))
    override fun onSessionStarting(session: CastSession) =
      sendEvent("onCastState", mapOf("state" to "connecting"))
    override fun onSessionEnding(session: CastSession) {}
    override fun onSessionResuming(session: CastSession, sessionId: String) {}
    override fun onSessionResumeFailed(session: CastSession, error: Int) {}
  }

  private fun attach(session: CastSession) {
    session.remoteMediaClient?.let {
      it.registerCallback(mediaCallback)
      it.addProgressListener(progressListener, 1000)
    }
    sendEvent(
      "onCastState",
      mapOf("state" to "connected", "name" to (session.castDevice?.friendlyName ?: "Chromecast"))
    )
  }

  private fun client(): RemoteMediaClient? = castContext?.sessionManager?.currentCastSession?.remoteMediaClient

  private fun devices(): List<Map<String, String>> {
    val r = router ?: return emptyList()
    return r.routes
      .filter { !it.isDefault && it.isEnabled && it.matchesSelector(selector) }
      .map { mapOf("id" to it.id, "name" to it.name, "description" to (it.description ?: "")) }
  }

  private fun emitDevices() = sendEvent("onCastDevices", mapOf("devices" to devices()))

  private fun emitStatus() {
    val c = client() ?: return
    val st = c.mediaStatus ?: return
    val state = st.playerState
    sendEvent(
      "onCastStatus",
      mapOf(
        "position" to c.approximateStreamPosition / 1000.0,
        "duration" to (if (c.streamDuration > 0) c.streamDuration / 1000.0 else 0.0),
        "playing" to (state == MediaStatus.PLAYER_STATE_PLAYING),
        "buffering" to (state == MediaStatus.PLAYER_STATE_BUFFERING || state == MediaStatus.PLAYER_STATE_LOADING),
        "ended" to (state == MediaStatus.PLAYER_STATE_IDLE && st.idleReason == MediaStatus.IDLE_REASON_FINISHED),
        "error" to (state == MediaStatus.PLAYER_STATE_IDLE && st.idleReason == MediaStatus.IDLE_REASON_ERROR),
      )
    )
  }

  private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
  private fun main(block: () -> Unit) {
    if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) block() else mainHandler.post(block)
  }

  /* ───────── texto compartido ───────── */

  private fun sharedText(intent: Intent?): String? {
    if (intent == null || intent.action != Intent.ACTION_SEND) return null
    if (intent === lastSharedIntent) return null
    val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return null
    lastSharedIntent = intent
    return text
  }

  override fun definition() = ModuleDefinition {
    Name("QuartzCast")

    Events("onSharedText", "onCastDevices", "onCastState", "onCastStatus")

    OnNewIntent { intent ->
      sharedText(intent)?.let { sendEvent("onSharedText", mapOf("text" to it)) }
    }

    /** El texto con el que se abrió Quartz desde "Compartir" de otra app (una sola vez). */
    Function("takeSharedText") {
      sharedText(appContext.currentActivity?.intent)
    }

    /* ── DLNA / UPnP ── */

    /** Busca renderizadores UPnP (televisores, altavoces) y devuelve sus URL de descripción. */
    AsyncFunction("discoverUpnp") { timeoutMs: Int, promise: Promise ->
      io.execute {
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val lock = wifi.createMulticastLock("quartz-ssdp").apply { setReferenceCounted(false) }
        val found = LinkedHashMap<String, Map<String, String>>()
        try {
          lock.acquire()
          DatagramSocket().use { sock ->
            sock.soTimeout = 400
            val group = InetAddress.getByName("239.255.255.250")
            for (st in listOf("urn:schemas-upnp-org:device:MediaRenderer:1", "urn:schemas-upnp-org:service:AVTransport:1")) {
              val msg = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: $st\r\n\r\n".toByteArray()
              repeat(2) { sock.send(DatagramPacket(msg, msg.size, group, 1900)) }
            }
            val deadline = System.currentTimeMillis() + timeoutMs.coerceIn(800, 8000)
            val buf = ByteArray(4096)
            while (System.currentTimeMillis() < deadline) {
              val p = DatagramPacket(buf, buf.size)
              try { sock.receive(p) } catch (_: SocketTimeoutException) { continue }
              val text = String(p.data, 0, p.length)
              val headers = text.split("\r\n").mapNotNull {
                val i = it.indexOf(':')
                if (i > 0) it.substring(0, i).trim().lowercase() to it.substring(i + 1).trim() else null
              }.toMap()
              val location = headers["location"] ?: continue
              if (!found.containsKey(location)) {
                found[location] = mapOf(
                  "location" to location,
                  "server" to (headers["server"] ?: ""),
                  "usn" to (headers["usn"] ?: ""),
                )
              }
            }
          }
          promise.resolve(found.values.toList())
        } catch (e: Throwable) {
          promise.reject("SSDP", e.message ?: "No se pudo buscar en la red", e)
        } finally {
          try { lock.release() } catch (_: Throwable) {}
        }
      }
    }

    /** URL de la red local que sirve `uri` (archivo o stream); null sin Wi-Fi. */
    Function("serve") { uri: String, mime: String -> server.serve(uri, mime) }

    Function("stopServer") { server.stop() }

    Function("localIp") { MediaServer.localIp()?.hostAddress }

    /* ── Chromecast ── */

    AsyncFunction("castStart") { promise: Promise ->
      main {
        try {
          CastContext.getSharedInstance(context.applicationContext, Executors.newSingleThreadExecutor())
            .addOnSuccessListener { cc ->
              main {
                castContext = cc
                cc.sessionManager.removeSessionManagerListener(sessionListener, CastSession::class.java)
                cc.sessionManager.addSessionManagerListener(sessionListener, CastSession::class.java)
                val r = MediaRouter.getInstance(context.applicationContext)
                router = r
                r.addCallback(selector, routerCallback, MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN)
                cc.sessionManager.currentCastSession?.let { attach(it) }
                emitDevices()
                promise.resolve(true)
              }
            }
            .addOnFailureListener { promise.resolve(false) }
        } catch (_: Throwable) {
          // Sin Google Play Services: no hay Chromecast, DLNA sigue funcionando.
          promise.resolve(false)
        }
      }
    }

    AsyncFunction("castStopDiscovery") { promise: Promise ->
      main {
        try {
          router?.removeCallback(routerCallback)
          // Mantiene la sesión si hay una: solo deja de buscar activamente.
          router?.addCallback(selector, routerCallback, 0)
        } catch (_: Throwable) {}
        promise.resolve(null)
      }
    }

    AsyncFunction("castDevices") { promise: Promise -> main { promise.resolve(devices()) } }

    AsyncFunction("castConnect") { id: String, promise: Promise ->
      main {
        val r = router
        val route = r?.routes?.firstOrNull { it.id == id }
        if (r == null || route == null) {
          promise.resolve(false)
        } else {
          r.selectRoute(route)
          promise.resolve(true)
        }
      }
    }

    AsyncFunction("castDisconnect") { promise: Promise ->
      main {
        try {
          castContext?.sessionManager?.endCurrentSession(true)
          router?.let { it.selectRoute(it.defaultRoute) }
        } catch (_: Throwable) {}
        promise.resolve(null)
      }
    }

    /** opts: url, mime, title, artist, album, artwork?, position (s), autoplay, live. */
    AsyncFunction("castLoad") { opts: Map<String, Any?>, promise: Promise ->
      main {
        val c = client()
        val url = opts["url"] as? String
        if (c == null || url == null) {
          promise.resolve(false)
          return@main
        }
        val md = MediaMetadata(MediaMetadata.MEDIA_TYPE_MUSIC_TRACK).apply {
          putString(MediaMetadata.KEY_TITLE, opts["title"] as? String ?: "")
          putString(MediaMetadata.KEY_ARTIST, opts["artist"] as? String ?: "")
          putString(MediaMetadata.KEY_ALBUM_TITLE, opts["album"] as? String ?: "")
          (opts["artwork"] as? String)?.takeIf { it.isNotBlank() }?.let { addImage(WebImage(Uri.parse(it))) }
        }
        val live = opts["live"] as? Boolean ?: false
        val info = MediaInfo.Builder(url)
          .setStreamType(if (live) MediaInfo.STREAM_TYPE_LIVE else MediaInfo.STREAM_TYPE_BUFFERED)
          .setContentType(opts["mime"] as? String ?: "audio/mpeg")
          .setMetadata(md)
          .build()
        val position = (opts["position"] as? Number)?.toDouble() ?: 0.0
        c.load(
          MediaLoadRequestData.Builder()
            .setMediaInfo(info)
            .setAutoplay(opts["autoplay"] as? Boolean ?: true)
            .setCurrentTime((position * 1000).toLong())
            .build()
        )
        promise.resolve(true)
      }
    }

    AsyncFunction("castPlay") { promise: Promise -> main { client()?.play(); promise.resolve(null) } }
    AsyncFunction("castPause") { promise: Promise -> main { client()?.pause(); promise.resolve(null) } }
    AsyncFunction("castSeek") { sec: Double, promise: Promise ->
      main {
        client()?.seek(MediaSeekOptions.Builder().setPosition((sec * 1000).toLong()).build())
        promise.resolve(null)
      }
    }
    AsyncFunction("castSetVolume") { v: Double, promise: Promise ->
      main {
        try { castContext?.sessionManager?.currentCastSession?.volume = v.coerceIn(0.0, 1.0) } catch (_: Throwable) {}
        promise.resolve(null)
      }
    }

    OnDestroy {
      try { router?.removeCallback(routerCallback) } catch (_: Throwable) {}
      server.stop()
    }
  }
}
