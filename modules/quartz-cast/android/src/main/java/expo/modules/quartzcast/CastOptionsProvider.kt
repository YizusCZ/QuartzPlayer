package expo.modules.quartzcast

import android.content.Context
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.CastMediaOptions

/** Receptor multimedia por defecto de Google; Quartz mantiene sus propios controles y notificación. */
class CastOptionsProvider : OptionsProvider {
  override fun getCastOptions(context: Context): CastOptions =
    CastOptions.Builder()
      .setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)
      .setStopReceiverApplicationWhenEndingSession(true)
      .setCastMediaOptions(
        CastMediaOptions.Builder()
          .setNotificationOptions(null)
          .setMediaSessionEnabled(false)
          .build()
      )
      .build()

  override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}
