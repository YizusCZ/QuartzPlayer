/**
 * Ajustes del manifiesto que Quartz necesita para radio, podcasts y enlaces compartidos:
 *  - usesCleartextTraffic: muchas emisoras y feeds de podcasts solo sirven por http.
 *  - Recibir texto compartido (ACTION_SEND text/plain) desde Spotify, Deezer, Apple Music,
 *    SoundCloud o YouTube para abrir la canción o la lista en Quartz.
 */
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withNetworkExtras(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    if (!app) return cfg;
    app.$['android:usesCleartextTraffic'] = 'true';
    const main = (app.activity ?? []).find((a) => a.$['android:name'] === '.MainActivity');
    if (main) {
      main['intent-filter'] = main['intent-filter'] ?? [];
      const has = main['intent-filter'].some((f) =>
        (f.action ?? []).some((a) => a.$['android:name'] === 'android.intent.action.SEND'),
      );
      if (!has) {
        main['intent-filter'].push({
          action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
          category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
          data: [{ $: { 'android:mimeType': 'text/plain' } }],
        });
      }
    }
    return cfg;
  });
};
