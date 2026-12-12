package expo.modules.quartzcast

import android.content.Context
import android.net.Uri
import java.io.BufferedInputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Servidor HTTP mínimo en la red local para que un televisor o Chromecast pueda leer
 * lo que suena: archivos del teléfono (file:// o content://, con rangos para adelantar)
 * o streams de internet reenviados tal cual (así el dispositivo no necesita cabeceras
 * ni acceso a direcciones que solo el teléfono puede abrir).
 */
class MediaServer(private val context: Context) {
  private data class Source(val uri: String, val mime: String)

  private var socket: ServerSocket? = null
  private val sources = ConcurrentHashMap<String, Source>()
  private val pool = Executors.newCachedThreadPool()

  @Synchronized
  private fun ensureStarted(): ServerSocket {
    socket?.let { if (!it.isClosed) return it }
    val s = ServerSocket(0, 16)
    socket = s
    pool.execute {
      while (!s.isClosed) {
        val client = try { s.accept() } catch (_: Throwable) { break }
        pool.execute { handle(client) }
      }
    }
    return s
  }

  /** URL de la red local para `uri`; null sin Wi-Fi. */
  fun serve(uri: String, mime: String): String? {
    val ip = localIp() ?: return null
    val port = ensureStarted().localPort
    // Pocas entradas a la vez: con las últimas basta (canción actual y siguiente).
    if (sources.size > 16) sources.clear()
    val token = UUID.randomUUID().toString().replace("-", "")
    sources[token] = Source(uri, mime)
    return "http://${ip.hostAddress}:$port/m/$token.${extFor(mime)}"
  }

  fun stop() {
    try { socket?.close() } catch (_: Throwable) {}
    socket = null
    sources.clear()
  }

  private fun extFor(mime: String) = when {
    mime.contains("flac") -> "flac"
    mime.contains("mpeg") -> "mp3"
    mime.contains("ogg") || mime.contains("opus") -> "ogg"
    mime.contains("webm") -> "webm"
    mime.contains("wav") -> "wav"
    mime.contains("mp4") || mime.contains("aac") || mime.contains("m4a") -> "m4a"
    else -> "bin"
  }

  private fun handle(client: Socket) {
    client.use { sock ->
      try {
        sock.soTimeout = 30_000
        val input = BufferedInputStream(sock.getInputStream())
        val requestLine = readLine(input) ?: return
        val headers = HashMap<String, String>()
        while (true) {
          val line = readLine(input) ?: break
          if (line.isEmpty()) break
          val i = line.indexOf(':')
          if (i > 0) headers[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
        }
        val parts = requestLine.split(" ")
        val method = parts.getOrNull(0) ?: "GET"
        val path = parts.getOrNull(1) ?: "/"
        val token = Regex("^/m/([0-9a-f]+)").find(path)?.groupValues?.get(1)
        val src = token?.let { sources[it] }
        val out = sock.getOutputStream()
        if (src == null) {
          out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
          return
        }
        if (src.uri.startsWith("http://") || src.uri.startsWith("https://")) proxy(src, method, headers, out)
        else local(src, method, headers, out)
      } catch (_: Throwable) {
        // el dispositivo cortó la conexión (adelantar, cambiar de canción)
      }
    }
  }

  private fun readLine(input: InputStream): String? {
    val sb = StringBuilder()
    while (true) {
      val b = input.read()
      if (b == -1) return if (sb.isEmpty()) null else sb.toString()
      if (b == '\n'.code) return sb.toString().trimEnd('\r')
      sb.append(b.toChar())
      if (sb.length > 8192) return sb.toString()
    }
  }

  private fun dlnaHeaders(mime: String) =
    "Content-Type: $mime\r\n" +
      "Accept-Ranges: bytes\r\n" +
      "transferMode.dlna.org: Streaming\r\n" +
      "contentFeatures.dlna.org: DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000\r\n" +
      "Access-Control-Allow-Origin: *\r\n" +
      "Connection: close\r\n"

  private fun openLocal(uri: String): Pair<InputStream, Long> {
    return if (uri.startsWith("content://")) {
      val u = Uri.parse(uri)
      val len = try {
        context.contentResolver.openAssetFileDescriptor(u, "r")?.use { it.length } ?: -1L
      } catch (_: Throwable) { -1L }
      val stream = context.contentResolver.openInputStream(u) ?: throw IllegalStateException("No se pudo abrir")
      stream to len
    } else {
      val f = File(Uri.parse(uri).path ?: uri.removePrefix("file://"))
      f.inputStream() to f.length()
    }
  }

  private fun local(src: Source, method: String, headers: Map<String, String>, out: OutputStream) {
    val (stream, length) = openLocal(src.uri)
    stream.use { input ->
      val range = headers["range"]?.let { Regex("bytes=(\\d*)-(\\d*)").find(it) }
      if (range != null && length > 0) {
        val startStr = range.groupValues[1]
        val endStr = range.groupValues[2]
        val start = if (startStr.isEmpty()) (length - (endStr.toLongOrNull() ?: 0)).coerceAtLeast(0) else startStr.toLong()
        val end = if (startStr.isNotEmpty() && endStr.isNotEmpty()) endStr.toLong().coerceAtMost(length - 1) else length - 1
        if (start >= length) {
          out.write("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */$length\r\nConnection: close\r\n\r\n".toByteArray())
          return
        }
        val count = end - start + 1
        out.write(
          ("HTTP/1.1 206 Partial Content\r\n" + dlnaHeaders(src.mime) +
            "Content-Length: $count\r\nContent-Range: bytes $start-$end/$length\r\n\r\n").toByteArray()
        )
        if (method == "HEAD") return
        skipFully(input, start)
        copy(input, out, count)
      } else {
        out.write(
          ("HTTP/1.1 200 OK\r\n" + dlnaHeaders(src.mime) +
            (if (length > 0) "Content-Length: $length\r\n" else "") + "\r\n").toByteArray()
        )
        if (method == "HEAD") return
        copy(input, out, if (length > 0) length else Long.MAX_VALUE)
      }
    }
  }

  private fun proxy(src: Source, method: String, headers: Map<String, String>, out: OutputStream) {
    val conn = URL(src.uri).openConnection() as HttpURLConnection
    conn.instanceFollowRedirects = true
    conn.connectTimeout = 15_000
    conn.readTimeout = 30_000
    conn.requestMethod = if (method == "HEAD") "HEAD" else "GET"
    conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) QuartzPlayer/1.0")
    headers["range"]?.let { conn.setRequestProperty("Range", it) }
    try {
      val code = conn.responseCode
      val status = when (code) {
        206 -> "206 Partial Content"
        200 -> "200 OK"
        416 -> "416 Range Not Satisfiable"
        else -> "$code Error"
      }
      val sb = StringBuilder("HTTP/1.1 $status\r\n")
      sb.append(dlnaHeaders(conn.contentType?.takeIf { !it.startsWith("text/") } ?: src.mime))
      conn.getHeaderField("Content-Length")?.let { sb.append("Content-Length: $it\r\n") }
      conn.getHeaderField("Content-Range")?.let { sb.append("Content-Range: $it\r\n") }
      sb.append("\r\n")
      out.write(sb.toString().toByteArray())
      if (method == "HEAD" || code >= 400) return
      conn.inputStream.use { copy(it, out, Long.MAX_VALUE) }
    } finally {
      conn.disconnect()
    }
  }

  private fun skipFully(input: InputStream, n: Long) {
    var left = n
    val buf = ByteArray(64 * 1024)
    while (left > 0) {
      val skipped = input.skip(left)
      if (skipped > 0) { left -= skipped; continue }
      val r = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
      if (r < 0) return
      left -= r
    }
  }

  private fun copy(input: InputStream, out: OutputStream, max: Long) {
    val buf = ByteArray(64 * 1024)
    var left = max
    while (left > 0) {
      val r = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
      if (r < 0) break
      out.write(buf, 0, r)
      left -= r
    }
    out.flush()
  }

  companion object {
    /** IPv4 de la red local (Wi-Fi o punto de acceso). */
    fun localIp(): InetAddress? {
      try {
        val candidates = NetworkInterface.getNetworkInterfaces().toList()
          .filter { it.isUp && !it.isLoopback && !it.isVirtual }
          .sortedBy { if (it.name.startsWith("wlan")) 0 else if (it.name.startsWith("ap") || it.name.startsWith("swlan")) 1 else 2 }
        for (nif in candidates) {
          for (addr in nif.inetAddresses) {
            if (addr is Inet4Address && addr.isSiteLocalAddress) return addr
          }
        }
      } catch (_: Throwable) {}
      return null
    }
  }
}
