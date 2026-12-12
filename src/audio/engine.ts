/**
 * Playback engine: one long-lived expo-audio player driven by the queue in
 * `usePlayer`. Native decoding (ExoPlayer / AVPlayer) handles FLAC, ALAC and
 * PCM at the file's native resolution; we never transcode.
 */
import { AppState, Platform } from 'react-native';
import { audioModeFor, prepareEngine, startEngineOptions } from './engineOptions';
import { requireOptionalNativeModule } from 'expo-modules-core';
import {
  createAudioPlayer,
  requestNotificationPermissionsAsync,
  setAudioModeAsync,
  type AudioMetadata,
  type AudioPlayer,
  type AudioStatus,
} from 'expo-audio';
import { makeMutable } from 'react-native-reanimated';
import { AudioRouteModule } from '../../modules/audio-route';
import { YouTubeModule } from '../../modules/youtube';
import { trackById, useLibrary } from '@/store/library';
import { useUI } from '@/store/ui';
import { isOffline } from '@/lib/net';
import { hiRes } from '@/youtube/music';
import { effectiveRate, NIGHTCORE_RATE, SLOWED_RATE, usePlayer, type RepeatMode } from '@/store/player';
import type { Track } from '@/library/types';
import { useSettings } from '@/store/settings';
import { cancelStems, loadStemsModel, onStemsCommitted, stemsTick } from './stems';
import { podcastResumeAt } from '@/catalog/podcasts';

/** Mirrors playback for UI-thread animations (cassette reels, visualizers). */
/** `at` is the Date.now() when `position` was sampled, so the UI thread can extrapolate exactly. */
export const transport = makeMutable({ playing: false, position: 0, duration: 0, rate: 1, at: 0 });
/** Tape-motion impulses: positive = fast-forward whirr, negative = rewind. */
export const spinKick = makeMutable(0);

let player: AudioPlayer | null = null;
let loadedId: string | null = null;
/** Where to start once the stream is loaded; a function is read at that moment (rooms: "where the host is now"). */
type StartAt = number | (() => number);
let pendingSeek: StartAt | null = null;
const startSec = (a: StartAt) => (typeof a === 'function' ? a() : a);
let notifAsked = false;
/** While a stream's URL resolves the native player still holds the last song: where the new one will start. */
let resolvingAt: number | null = null;
/**
 * Whether the song being resolved starts playing once it arrives. Play/pause
 * meanwhile change this, never the native player (it still holds the last
 * song, which would otherwise sound for a moment).
 */
let resolvingPlay = false;
let lastTime = 0;
let lastMoveAt = 0;
/** This phone is a room's guest (`setRoomPlayback`). */
let following = false;
let syncPlaying = false;
/**
 * Tras una transición inteligente, B suena desde un clip del reproductor: su
 * posición real es la del reproductor más este desplazamiento (s). Cualquier
 * carga lo pone a 0; un seek dentro de esa B recarga la canción.
 */
let stemOffset = 0;

/** Hook for modules that must re-attach to the player after a source change (EQ). */
let onLoaded: (() => void) | undefined;
export function setOnLoaded(fn: () => void) {
  onLoaded = fn;
}

export function getPlayer(): AudioPlayer | null {
  return player;
}

const state = () => usePlayer.getState();
const set = usePlayer.setState;
const trackOf = (id: string | undefined): Track | undefined => trackById(useLibrary.getState(), id);

function waitHydrated(): Promise<void> {
  return new Promise((resolve) => {
    if (usePlayer.persist.hasHydrated() && useLibrary.persist.hasHydrated()) return resolve();
    const check = () => usePlayer.persist.hasHydrated() && useLibrary.persist.hasHydrated() && resolve();
    usePlayer.persist.onFinishHydration(check);
    useLibrary.persist.onFinishHydration(check);
  });
}

export async function initEngine() {
  if (player) return;
  await prepareEngine();
  await setAudioModeAsync(audioModeFor(useSettings.getState().audioFocus));
  // Fast Refresh re-runs this module with `player` reset to null; release the
  // previous native player or it keeps playing and feeding stale status.
  const g = globalThis as { __quartzPlayer?: AudioPlayer };
  g.__quartzPlayer?.remove();
  player = createAudioPlayer(null, { updateInterval: 250 });
  g.__quartzPlayer = player;
  player.addListener('playbackStatusUpdate', onStatus);
  startEngineOptions(player);
  // Emitted by our expo-audio patch; not in its published event map.
  (player.addListener as (event: string, listener: typeof onRemoteCommand) => void)('remoteCommand', onRemoteCommand);
  lockScreenOn = false;
  onStemsCommitted(onStemsTransition);

  await waitHydrated();
  if (useSettings.getState().smartTransitions) void loadStemsModel();
  // Streamed songs saved before covers were fetched sharp: upgrade them once.
  const lib = useLibrary.getState();
  const blurry = Object.values(lib.remote).filter((t) => t.artwork && hiRes(t.artwork) !== t.artwork);
  if (blurry.length) lib.addRemote(blurry.map((t) => ({ ...t, artwork: hiRes(t.artwork) })));
  const s = state();
  set({ playing: false, buffering: false, sleepAt: null, sleepEndOfTrack: false, abA: null, abB: null });
  const id = s.queue[s.index];
  if (trackOf(id)) load(id, false, s.resumeAt);
  else set({ queue: [], baseQueue: [], index: 0, position: 0, resumeAt: 0 });
}

/**
 * Applies speed and pitch. Android's native setPlaybackRate takes a single
 * argument (iOS also accepts a pitch-correction quality). Nightcore and Slowed
 * turn pitch correction off so pitch follows the speed, like a record.
 */
function applyRate() {
  if (!player) return;
  const s = state();
  const effective = effectiveRate(s) * syncRate;
  try {
    player.shouldCorrectPitch = !(s.nightcore || s.slowed);
    if (Platform.OS === 'android') (player.setPlaybackRate as (r: number) => void)(effective);
    else player.setPlaybackRate(effective, 'high');
  } catch {
    // player not ready yet; applied again on load
  }
  // Re-anchor at the current extrapolated position so the new rate applies
  // from now on instead of retroactively (which made lyrics jump).
  const t = transport.value;
  const now = Date.now();
  const position = t.playing ? t.position + Math.min(1, (now - t.at) / 1000) * t.rate : t.position;
  transport.value = { ...t, position, at: now, rate: effective };
}

export { NIGHTCORE_RATE, SLOWED_RATE };

/* ───────── sleep timer ─────────
 * JS timers can stall while the screen is off, so Android also schedules the
 * pause natively (a media-key PAUSE sent to our own session). */
let sleepTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSleep(at: number | null) {
  clearTimeout(sleepTimer);
  AudioRouteModule.cancelSleep();
  if (!at) return;
  const ms = Math.max(0, at - Date.now());
  AudioRouteModule.scheduleSleep(ms);
  sleepTimer = setTimeout(() => {
    player?.pause();
    set({ sleepAt: null });
  }, ms);
}

/**
 * Previous/next replace the ±10 s buttons in the notification. They come from
 * our expo-audio patch (patches/expo-audio+*.patch), which also routes headset,
 * lock screen and Android Auto track buttons back here as "remoteCommand".
 */
const LOCK_SCREEN_OPTIONS = {
  showSeekForward: false,
  showSeekBackward: false,
  showSkipPrevious: true,
  showSkipNext: true,
} as Parameters<AudioPlayer['setActiveForLockScreen']>[2];
let lockScreenOn = false;

function onRemoteCommand({ command }: { command: 'previous' | 'next' | 'favorite' }) {
  if (command === 'next') Player.next();
  else if (command === 'previous') Player.prev();
  else if (loadedId) useLibrary.getState().toggleFavorite(loadedId);
}

/** `isFavorite` drives the heart button our expo-audio patch adds to the notification. */
/** Length last sent to the notification (its seek bar needs one). */
let metaDuration = 0;

/**
 * `isFavorite` drives the heart button our expo-audio patch adds to the
 * notification; `durationMs` its seek bar.
 */
function lockScreenMeta(t: Track, duration = t.duration): AudioMetadata {
  const isFavorite = !!useLibrary.getState().favorites[t.id];
  metaDuration = duration;
  if (mask) return { ...mask, albumTitle: 'Quartz', isFavorite: false } as AudioMetadata;
  return {
    title: t.title,
    artist: t.artist,
    albumTitle: t.album,
    artworkUrl: t.artwork,
    isFavorite,
    durationMs: duration > 0 ? Math.round(duration * 1000) : undefined,
  } as AudioMetadata;
}

/** What the notification shows instead of the song (a room's guess-the-song game), or null. */
let mask: { title: string; artist: string } | null = null;

export function setLockScreenMask(m: { title: string; artist: string } | null) {
  mask = m;
  const t = trackOf(loadedId ?? undefined);
  if (!player || !lockScreenOn || !t) return;
  try {
    player.updateLockScreenMetadata(lockScreenMeta(t));
  } catch {
    // best-effort
  }
}

// Keep the notification's heart in step when favourites change anywhere.
useLibrary.subscribe((s, prev) => {
  if (!player || !lockScreenOn || !loadedId || s.favorites === prev.favorites) return;
  if (!!s.favorites[loadedId] === !!prev.favorites[loadedId]) return;
  const t = trackOf(loadedId);
  if (!t) return;
  try {
    player.updateLockScreenMetadata(lockScreenMeta(t));
  } catch {
    // best-effort
  }
});

/* ───────── streamed songs (YouTube) ─────────
 * The audio URL is resolved when the song loads. YouTube's URLs expire after
 * about six hours, so a resolved one is reused for four. */
const STREAM_TTL = 4 * 3600_000;
const streams = new Map<string, { url: string; at: number }>();
/** Bumped on every load, so a late stream answer never replaces a newer song. */
let loadToken = 0;

/** Nominal bitrate (kbps) per YouTube audio format; the reported one is often missing. */
const ITAG_KBPS: Record<number, number> = { 774: 256, 251: 160, 141: 256, 140: 128, 250: 70, 249: 50 };

function streamFormat(codec: string | undefined, bitrate: number, itag?: number): Track['format'] {
  const opus = /opus/i.test(codec ?? '') || itag === 251 || itag === 250 || itag === 249 || itag === 774;
  const kbps = (itag && ITAG_KBPS[itag]) || (bitrate > 0 ? Math.round(bitrate / 1000) : undefined);
  return {
    codec: opus ? 'OPUS' : 'AAC',
    bitrate: kbps,
    sampleRate: opus ? 48000 : 44100,
    channels: 2,
  };
}

/**
 * Saves what the stream told us about a song, only when it changed: every
 * library write re-serialises thousands of tracks, which stalls the JS thread
 * right when the song is starting.
 */
function noteStream(id: string, info: { codec?: string; bitrate: number; itag?: number; duration?: number }) {
  const t = trackOf(id);
  if (!t) return;
  const format = streamFormat(info.codec, info.bitrate, info.itag);
  const f = t.format;
  const patch: Partial<Track> = {};
  if (f.codec !== format.codec || f.bitrate !== format.bitrate || f.sampleRate !== format.sampleRate)
    patch.format = format;
  if (!t.duration && info.duration) patch.duration = info.duration;
  if (Object.keys(patch).length) useLibrary.getState().patchTrack(id, patch);
}

// Our expo-audio patch adds `precacheStream` (QuartzCache.kt); absent, nothing is warmed.
const nativeAudio = requireOptionalNativeModule<{ precacheStream?(url: string): void }>('ExpoAudio');

/** The next song is got ready this long before the current one ends: skipped songs cost nothing. */
const WARM_BEFORE_END_S = 40;
/** Song ids whose follower already has its URL / its first seconds ready. */
let urlWarmedAfter: string | null = null;
let bytesWarmedAfter: string | null = null;
/** Room games: clips start mid-song, so only the next stream's URL is worth having early. */
let clipMode = false;
/** In a room the next song must start on time on every phone, even in the background: its URL is resolved early. */
let roomMode = false;

export function setClipMode(on: boolean) {
  clipMode = on;
  urlWarmedAfter = null;
}

/**
 * Gets the next song ready so it starts without a wait: its stream URL, and
 * its first seconds in the disk cache.
 */
export function prefetchStream(t: Track | undefined, bytes = true) {
  if (!t || t.source !== 'youtube') return;
  const id = t.uri.slice(3);
  const warm = (url: string) => {
    if (bytes && !clipMode) nativeAudio?.precacheStream?.(url);
  };
  const hit = streams.get(id);
  if (hit && Date.now() - hit.at < STREAM_TTL) return warm(hit.url);
  YouTubeModule.resolve(id)
    .then((info) => {
      streams.set(id, { url: info.url, at: Date.now() });
      warm(info.url);
      noteStream(t.id, info);
    })
    .catch(() => {});
}

function warmNext(id: string, left: number) {
  const s = state();
  const next = () => trackOf(s.queue[s.index + 1]);
  // The next song's URL a few seconds in (a skip right away costs nothing); its first bytes near the end.
  if (urlWarmedAfter !== id && (clipMode || roomMode || state().position > 6)) {
    urlWarmedAfter = id;
    prefetchStream(next(), false);
  }
  if (bytesWarmedAfter !== id && left < WARM_BEFORE_END_S) {
    bytesWarmedAfter = id;
    prefetchStream(next());
  }
}

/**
 * The saved copy of a YouTube song, if it was downloaded. Playlists and the queue keep the
 * `yt:` id; once the song is on the phone it plays from the file, without internet.
 * Registered by ytDownloads (which imports the engine) to avoid an import cycle.
 */
let offlineCopy: (videoId: string) => Track | undefined = () => undefined;
export function setOfflineResolver(fn: (videoId: string) => Track | undefined) {
  offlineCopy = fn;
}

function load(id: string, autoplay: boolean, startAt: StartAt = 0): boolean {
  const t = trackOf(id);
  if (!player || !t) return false;
  const token = ++loadToken;
  // Un episodio de podcast retoma donde lo dejaste.
  if (startAt === 0 && t.source === 'stream') startAt = podcastResumeAt(id);
  if (t.source !== 'youtube') return (start(t, t.uri, autoplay, startAt), true);

  const videoId = t.uri.slice(3);
  const saved = offlineCopy(videoId);
  if (saved?.uri) return (start(t, saved.uri, autoplay, startAt), true);
  const hit = streams.get(videoId);
  if (hit && Date.now() - hit.at < STREAM_TTL) return (start(t, hit.url, autoplay, startAt), true);

  // Show the song right away; it starts as soon as its stream is resolved.
  player.pause();
  loadedId = id;
  const at0 = startSec(startAt);
  resolvingAt = at0;
  set((s) => ({
    duration: t.duration,
    position: at0,
    resumeAt: at0,
    playing: false,
    buffering: true,
    loadSeq: s.loadSeq + 1,
  }));
  transport.value = { playing: false, position: at0, duration: t.duration, rate: 1, at: Date.now() };
  resolvingPlay = autoplay;
  YouTubeModule.resolve(videoId)
    .then((info) => {
      streams.set(videoId, { url: info.url, at: Date.now() });
      // Start first, write to the library after: the sound should not wait for it.
      if (token === loadToken) start(trackOf(id) ?? t, info.url, resolvingPlay, startAt);
      noteStream(id, info);
    })
    .catch((e: Error) => {
      if (token !== loadToken) return;
      set({ buffering: false });
      // A room's guest keeps trying: it must not leave the song on its own.
      if (following) {
        setTimeout(() => token === loadToken && load(id, autoplay, startAt), 3000);
        return;
      }
      if (isOffline(e)) {
        // No internet: one notice, no chain of failures through the queue.
        streamFailures = 0;
        notifyOnce('offline', 'Sin conexión: las canciones de YouTube necesitan internet');
        return;
      }
      streamFailures += 1;
      notifyOnce(`fail:${t.id}`, `“${t.title}” no está disponible`);
      // Skip on, but stop after a few in a row (something is broken, not just one song).
      if (autoplay && streamFailures < 3) setTimeout(() => token === loadToken && Player.next(), 800);
    });
  return true;
}

/** Consecutive streamed songs that failed; reset by any song that starts. */
let streamFailures = 0;
const lastNotice = new Map<string, number>();
/** A toast at most every 20 s per kind, so failures never pile up on screen. */
function notifyOnce(kind: string, message: string) {
  const now = Date.now();
  if (now - (lastNotice.get(kind) ?? 0) < 20_000) return;
  lastNotice.set(kind, now);
  useUI.getState().showToast(message);
}

/* ───────────── fades (Ajustes → Fundido entre canciones) ───────────── */

let fadeTimer: ReturnType<typeof setInterval> | null = null;
let volume = 1;
/** The song whose ending is already fading out. */
let fadingOut: string | null = null;

function setVolume(v: number) {
  volume = Math.max(0, Math.min(1, v));
  try {
    if (player) player.volume = volume * volume; // perceptual curve
  } catch {
    // best-effort
  }
}

/** Glide the volume to `to` over `ms`, then run `done`. */
function ramp(to: number, ms: number, done?: () => void) {
  if (fadeTimer) clearInterval(fadeTimer);
  fadeTimer = null;
  if (ms <= 0) {
    setVolume(to);
    done?.();
    return;
  }
  const from = volume;
  const t0 = Date.now();
  fadeTimer = setInterval(() => {
    const k = Math.min(1, (Date.now() - t0) / ms);
    setVolume(from + (to - from) * k);
    if (k >= 1) {
      if (fadeTimer) clearInterval(fadeTimer);
      fadeTimer = null;
      done?.();
    }
  }, 40);
}

/** Seconds of fade between songs, 0 when off (and in rooms or with smart transitions, which mix on their own). */
/** Baja la música mientras habla el locutor (y la devuelve). No hace nada en una sala ni enviando. */
export function duck(on: boolean) {
  if (!player || cast || roomMode || following) return;
  ramp(on ? 0.35 : 1, on ? 450 : 900);
}

/** En una sala, en un juego o enviando a otro dispositivo el locutor no habla. */
export const hostBlocked = () => roomMode || following || !!mask || clipMode || cast != null;

function fadeSec(): number {
  const st = useSettings.getState();
  if (following || roomMode || st.smartTransitions) return 0;
  return st.fadeSeconds ?? 0;
}

function fadeTick(pos: number, duration: number, playing: boolean) {
  const f = fadeSec();
  if (!f || !playing || duration <= f * 2 || state().repeat === 'one') return;
  const left = duration - pos;
  if (left <= f && left > 0.2 && fadingOut !== loadedId && !fadeTimer) {
    fadingOut = loadedId;
    ramp(0, left * 1000);
  }
}

function start(t: Track, uri: string, autoplay: boolean, startAt: StartAt) {
  if (!player) return;
  if (cast) return startOnCast(t, uri, autoplay, startAt);
  // A new song: fade in (or straight to full volume when fades are off).
  fadingOut = null;
  const f = fadeSec();
  if (f && autoplay) {
    setVolume(0);
    ramp(1, f * 1000);
  } else ramp(1, 0);
  cancelStems();
  stemOffset = 0;
  streamFailures = 0;
  resolvingAt = null;
  lastMoveAt = Date.now();
  const id = t.id;
  player.replace({ uri });
  loadedId = id;
  pendingSeek = typeof startAt === 'function' ? startAt : startAt > 1 ? startAt : null;
  const at0 = startSec(startAt);
  applyRate();
  const rate = effectiveRate(state()) * syncRate;
  if (autoplay) {
    player.play();
    // A hidden song (guess the song) would show up in "recently played".
    if (!mask) useLibrary.getState().recordPlay(id);
  }
  try {
    // Activating rebuilds the whole native media session, so it happens once;
    // later tracks only swap the metadata.
    if (lockScreenOn) player.updateLockScreenMetadata(lockScreenMeta(t));
    else {
      player.setActiveForLockScreen(true, lockScreenMeta(t), LOCK_SCREEN_OPTIONS);
      lockScreenOn = true;
    }
  } catch {
    // lock screen controls are best-effort
  }
  onLoaded?.();
  set((s) => ({
    duration: t.duration,
    position: at0,
    resumeAt: at0,
    playing: autoplay,
    abA: null,
    abB: null,
    loadSeq: s.loadSeq + 1,
  }));
  transport.value = { playing: autoplay, position: at0, duration: t.duration, rate, at: Date.now() };
}

function onStatus(raw: AudioStatus) {
  if (!player) return;
  // Enviando a otro dispositivo: el estado llega de él (castStatus), no del reproductor local.
  if (cast) return;
  // Posición y duración reales de la canción (ver `stemOffset`).
  const st =
    stemOffset > 0
      ? {
          ...raw,
          currentTime: raw.currentTime + stemOffset,
          duration: raw.duration > 0 ? raw.duration + stemOffset : raw.duration,
        }
      : raw;
  // Fetching the next song's stream: the native player still reports the last one.
  if (resolvingAt != null) return;
  const s = state();
  fadeTick(st.currentTime, st.duration > 0 ? st.duration : s.duration, st.playing);
  if (pendingSeek != null && st.isLoaded) {
    // Read now, not when loading began: a room's target moved on meanwhile.
    const at = startSec(pendingSeek);
    if (at > 0.3) void player.seekTo(at);
    pendingSeek = null;
  }
  if (s.abA != null && s.abB != null && st.currentTime >= s.abB) seekTo(s.abA);
  if (s.sleepAt && Date.now() >= s.sleepAt) {
    player.pause();
    scheduleSleep(null);
    set({ sleepAt: null });
  }

  if (Math.abs(st.currentTime - lastTime) > 0.01) {
    lastTime = st.currentTime;
    lastMoveAt = Date.now();
  }
  const duration = st.duration > 0 ? st.duration : s.duration;
  // Persist the resume point sparingly (every ~5 s of play, and on pause).
  const resumeAt =
    Math.abs(st.currentTime - s.resumeAt) > 5 || (!st.playing && s.playing) ? st.currentTime : s.resumeAt;
  if (AppState.currentState === 'background') {
    // Nobody is looking: skip the 4×/s UI churn (store + UI-thread transport)
    // and only keep what outlives the screen. The next status after
    // returning to the app repaints everything.
    // `playing` and `buffering` stay true to the player: a room's clock is made from them.
    if (resumeAt !== s.resumeAt || st.playing !== s.playing || st.isBuffering !== s.buffering)
      set({ playing: st.playing, buffering: st.isBuffering, resumeAt });
  } else {
    // Only the seek bar reads the position, and only in whole seconds: skip
    // status ticks that would change nothing on screen.
    if (
      st.playing !== s.playing ||
      st.isBuffering !== s.buffering ||
      Math.floor(st.currentTime) !== Math.floor(s.position) ||
      duration !== s.duration ||
      resumeAt !== s.resumeAt
    ) {
      set({ playing: st.playing, buffering: st.isBuffering, position: st.currentTime, duration, resumeAt });
    }
    // Trust the rate the player reports; fall back to the requested one.
    const rate = st.playbackRate > 0 ? st.playbackRate : effectiveRate(s);
    transport.value = { playing: st.playing, position: st.currentTime, duration, rate, at: Date.now() };
  }

  const id = s.queue[s.index];
  if (id && st.playing && st.duration > 0 && id === loadedId) warmNext(id, st.duration - st.currentTime);
  const t = trackOf(id);
  if (t && !t.duration && st.duration > 0) useLibrary.getState().patchTrack(t.id, { duration: st.duration });
  // The player now knows the real length: give it to the notification's seek bar.
  if (t && lockScreenOn && st.duration > 0 && Math.abs(st.duration - metaDuration) > 1) {
    try {
      player.updateLockScreenMetadata(lockScreenMeta(t, st.duration));
    } catch {
      // best-effort
    }
  }

  if (id === loadedId)
    stemsTick({
      player,
      current: t,
      next: trackOf(s.queue[s.index + 1]),
      position: st.currentTime,
      duration: st.duration,
      playing: st.playing,
      blocked:
        roomMode ||
        following ||
        clipMode ||
        !!mask ||
        s.repeat === 'one' ||
        s.sleepEndOfTrack ||
        s.abA != null ||
        controller != null,
    });

  if (st.didJustFinish) onTrackEnd();
}

/** Seek dentro de la canción cargada; una B tras transición se recarga en ese punto. */
function seekTo(sec: number) {
  if (cast) {
    cast.seek(sec);
    return;
  }
  if (!player) return;
  if (stemOffset > 0 && loadedId) {
    load(loadedId, player.playing, sec);
    return;
  }
  cancelStems();
  void player.seekTo(sec);
}

/** La transición inteligente terminó: B ya suena (sin recargar el reproductor). */
function onStemsTransition(offset: number) {
  const s = state();
  const index = s.index + 1;
  const id = s.queue[index];
  const t = trackOf(id);
  if (!player || !t) return;
  stemOffset = offset;
  loadedId = id;
  lastMoveAt = Date.now();
  set((x) => ({
    index,
    duration: t.duration,
    position: offset,
    resumeAt: offset,
    abA: null,
    abB: null,
    loadSeq: x.loadSeq + 1,
  }));
  transport.value = { ...transport.value, playing: true, position: offset, duration: t.duration, at: Date.now() };
  if (!mask) useLibrary.getState().recordPlay(id);
  try {
    if (lockScreenOn) player.updateLockScreenMetadata(lockScreenMeta(t));
  } catch {
    // best-effort
  }
  onLoaded?.();
}

function onTrackEnd() {
  const s = state();
  if (!player) return;
  // A room's guest changes song when the host does, not when its own copy ends.
  if (following) return;
  if (s.sleepEndOfTrack) {
    set({ sleepEndOfTrack: false });
    if (s.index < s.queue.length - 1) go(s.index + 1, false);
    return;
  }
  if (s.repeat === 'one') {
    seekTo(0);
    if (cast) cast.play();
    else player.play();
    useLibrary.getState().recordPlay(s.queue[s.index]);
  } else if (s.index < s.queue.length - 1) {
    go(s.index + 1, true);
  } else if (s.repeat === 'all' && s.queue.length) {
    go(0, true);
  } else {
    if (cast) cast.pause();
    else player.pause();
    seekTo(0);
    set({ playing: false, position: 0, resumeAt: 0 });
  }
}

/* ───────── envío a otro dispositivo (Chromecast / DLNA) ───────── */

/** Un dispositivo que reproduce en lugar del teléfono (src/cast). */
export type CastSink = {
  load(t: Track, uri: string, autoplay: boolean, at: number): void;
  play(): void;
  pause(): void;
  seek(sec: number): void;
};
let cast: CastSink | null = null;

export const isCasting = () => cast != null;

/**
 * Empieza o deja de enviar. Al empezar, el teléfono se calla y la canción actual sigue
 * en el dispositivo desde el mismo punto; al terminar, vuelve al teléfono igual.
 */
export function setCastSink(sink: CastSink | null) {
  if (sink === cast) return;
  const s = state();
  if (sink) player?.pause();
  cast = sink;
  const id = s.queue[s.index];
  if (id && trackOf(id)) {
    loadedId = null;
    load(id, s.playing, s.position);
  } else if (!sink) set({ playing: false, buffering: false });
}

function startOnCast(t: Track, uri: string, autoplay: boolean, startAt: StartAt) {
  if (!cast) return;
  resolvingAt = null;
  streamFailures = 0;
  fadingOut = null;
  cancelStems();
  stemOffset = 0;
  lastMoveAt = Date.now();
  player?.pause();
  loadedId = t.id;
  pendingSeek = null;
  const at0 = startSec(startAt);
  set((s) => ({
    duration: t.duration,
    position: at0,
    resumeAt: at0,
    playing: autoplay,
    buffering: autoplay,
    abA: null,
    abB: null,
    loadSeq: s.loadSeq + 1,
  }));
  transport.value = { playing: false, position: at0, duration: t.duration, rate: 1, at: Date.now() };
  if (autoplay && !mask) useLibrary.getState().recordPlay(t.id);
  onLoaded?.();
  cast.load(t, uri, autoplay, at0);
}

/** Lo que informa el dispositivo remoto: posición, duración, si suena y si terminó. */
export function castStatus(st: {
  position: number;
  duration: number;
  playing: boolean;
  buffering?: boolean;
  ended?: boolean;
}) {
  if (!cast) return;
  const s = state();
  const duration = st.duration > 0 ? st.duration : s.duration;
  const resumeAt = Math.abs(st.position - s.resumeAt) > 5 || (!st.playing && s.playing) ? st.position : s.resumeAt;
  set({ playing: st.playing, buffering: !!st.buffering, position: st.position, duration, resumeAt });
  transport.value = { playing: st.playing, position: st.position, duration, rate: 1, at: Date.now() };
  if (s.sleepAt && Date.now() >= s.sleepAt) {
    cast.pause();
    set({ sleepAt: null });
  }
  if (st.ended) onTrackEnd();
}

function go(index: number, autoplay: boolean) {
  const s = state();
  if (index < 0 || index >= s.queue.length) return;
  set({ index });
  if (!load(s.queue[index], autoplay)) {
    // File vanished: drop it and try the next one.
    removeAt(index);
  }
}

function shuffled<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function askNotifications() {
  if (notifAsked || Platform.OS !== 'android') return;
  notifAsked = true;
  try {
    await requestNotificationPermissionsAsync();
  } catch {
    // older Android: not needed
  }
}

/* ───────── shared rooms ───────── */

/**
 * A room nudges the speed a few percent (pitch kept) to close small gaps
 * with the host, instead of seeking: a seek on a stream rebuffers, a speed
 * change is seamless.
 */
let syncRate = 1;
export function setSyncRate(r: number) {
  if (Math.abs(r - syncRate) < 0.001) return;
  syncRate = r;
  applyRate();
}

/**
 * While you are in a room (src/jam) its session sees every command first: a
 * guest's taps go to the host, and nothing that would split the room (your
 * own files, speed changes) gets through. Returns true when it handled it.
 */
type Controller = (command: string, args: unknown[]) => boolean;
let controller: Controller | null = null;

export function setController(fn: Controller | null) {
  controller = fn;
}

/** Runs player commands without the room seeing them (the room applying its own state). */
export function direct<T>(fn: () => T): T {
  const c = controller;
  controller = null;
  try {
    return fn();
  } finally {
    controller = c;
  }
}

const intercept = (command: string, ...args: unknown[]) => !!controller && controller(command, args);

/**
 * In a room. `follow`: this phone is a guest. Both keep the next stream's URL
 * ready; a guest also never advances on its own and retries a failed stream.
 */
export function setRoomPlayback(room: boolean, follow: boolean) {
  roomMode = room;
  following = follow;
  urlWarmedAfter = null;
}

/** Where the player really is, straight from the native side (s). While a stream resolves, where it will start. */
export function playerTime(): number {
  if (resolvingAt != null) return resolvingAt;
  return player ? player.currentTime + stemOffset : state().position;
}

/** Milliseconds since the position last moved (a stalled or failed stream keeps growing this). */
export function playerStalledFor(): number {
  return Date.now() - lastMoveAt;
}

/** True once the current song is loaded and not waiting on the network. */
export function playerSettled(id: string | undefined): boolean {
  return !!player && !!id && loadedId === id && player.isLoaded && !player.isBuffering;
}

/* ───────── public API ───────── */

export const Player = {
  playTracks(ids: string[], start = 0, opts: { shuffle?: boolean } = {}) {
    if (intercept('playTracks', ids, start, opts)) return;
    if (!ids.length) return;
    void askNotifications();
    const shuffle = opts.shuffle ?? state().shuffle;
    const first = ids[Math.min(start, ids.length - 1)];
    const queue = shuffle ? [first, ...shuffled(ids.filter((_, i) => i !== start))] : ids;
    set({ queue, baseQueue: ids, shuffle, index: shuffle ? 0 : start });
    load(queue[shuffle ? 0 : start], true);
  },

  toggle() {
    if (intercept('toggle')) return;
    if (!player) return;
    const s = state();
    const id = s.queue[s.index];
    if (!id) return;
    if (loadedId !== id) {
      load(id, true, s.position);
      return;
    }
    if (resolvingAt != null) {
      // Still fetching this song: only decide whether it starts playing.
      resolvingPlay = !resolvingPlay;
      set({ playing: resolvingPlay, buffering: resolvingPlay });
      return;
    }
    if (cast) {
      if (s.playing) cast.pause();
      else cast.play();
      set({ playing: !s.playing });
      return;
    }
    const soft = useSettings.getState().fadeOnPause && !following;
    if (player.playing) {
      if (soft) ramp(0, 220, () => player?.pause());
      else player.pause();
    } else {
      if (s.duration > 0 && s.position >= s.duration - 0.3) seekTo(0);
      if (soft) {
        setVolume(0);
        player.play();
        ramp(1, 260);
      } else {
        ramp(1, 0);
        player.play();
      }
    }
  },

  pause() {
    if (resolvingAt != null) {
      resolvingPlay = false;
      set({ playing: false, buffering: false });
      return;
    }
    if (cast) {
      cast.pause();
      set({ playing: false });
      return;
    }
    player?.pause();
  },

  /** Plays what is loaded, nothing else (a room following its host). */
  resume() {
    lastMoveAt = Date.now();
    if (resolvingAt != null) {
      resolvingPlay = true;
      return;
    }
    if (cast) {
      cast.play();
      return;
    }
    player?.play();
  },

  /** Loads the current song again from a fresh stream (the old one stalled or expired). */
  reload(startAt: StartAt, playing: boolean) {
    const id = state().queue[state().index];
    const t = trackOf(id);
    if (!id || !t || !player) return;
    if (t.source === 'youtube') streams.delete(t.uri.slice(3));
    lastMoveAt = Date.now();
    load(id, playing, startAt);
  },

  next() {
    if (intercept('next')) return;
    const s = state();
    spinKick.value += 1;
    if (s.index < s.queue.length - 1) go(s.index + 1, true);
    else if (s.repeat === 'all' && s.queue.length) go(0, true);
  },

  prev() {
    if (intercept('prev')) return;
    const s = state();
    spinKick.value -= 1;
    if (s.position > 3 || s.index === 0) Player.seek(0);
    else go(s.index - 1, true);
  },

  seek(sec: number) {
    if (intercept('seek', sec)) return;
    if (!player) return;
    // Leaving a fading ending: back to full volume.
    if (fadingOut) {
      fadingOut = null;
      ramp(1, 0);
    }
    const s = state();
    const to = Math.max(0, Math.min(sec, s.duration || sec));
    spinKick.value += Math.sign(to - s.position) * Math.min(1, Math.abs(to - s.position) / 60);
    seekTo(to);
    set({ position: to, resumeAt: to });
    transport.value = { ...transport.value, position: to, at: Date.now() };
  },

  seekBy(delta: number) {
    Player.seek(state().position + delta);
  },

  jumpTo(index: number) {
    if (intercept('jumpTo', index)) return;
    go(index, true);
  },

  toggleShuffle() {
    if (intercept('toggleShuffle')) return;
    const s = state();
    const current = s.queue[s.index];
    if (s.shuffle) {
      const index = Math.max(0, s.baseQueue.indexOf(current));
      set({ shuffle: false, queue: s.baseQueue, index });
    } else {
      const rest = shuffled(s.queue.filter((_, i) => i !== s.index));
      set({ shuffle: true, queue: current ? [current, ...rest] : rest, index: 0 });
    }
  },

  setRepeat(repeat: RepeatMode) {
    if (intercept('setRepeat', repeat)) return;
    set({ repeat });
  },

  cycleRepeat() {
    if (intercept('cycleRepeat')) return;
    const order: RepeatMode[] = ['off', 'all', 'one'];
    set((s) => ({ repeat: order[(order.indexOf(s.repeat) + 1) % order.length] }));
  },

  setRate(rate: number) {
    if (intercept('setRate', rate)) return;
    set({ rate, nightcore: false, slowed: false });
    applyRate();
  },

  /** Nightcore and Slowed are opposite ends of the same knob: turning one on turns the other off. */
  setNightcore(on: boolean) {
    if (intercept('setNightcore', on)) return;
    set(on ? { nightcore: true, slowed: false } : { nightcore: false });
    applyRate();
  },

  setSlowed(on: boolean) {
    if (intercept('setSlowed', on)) return;
    set(on ? { slowed: true, nightcore: false } : { slowed: false });
    applyRate();
  },

  setSleepTimer(minutes: number | null) {
    const sleepAt = minutes ? Date.now() + minutes * 60_000 : null;
    set({ sleepAt, sleepEndOfTrack: false });
    scheduleSleep(sleepAt);
  },

  setSleepEndOfTrack(on: boolean) {
    set({ sleepEndOfTrack: on, sleepAt: null });
    scheduleSleep(null);
  },

  /** Moves a queue entry (drag to reorder); the playing track keeps playing. */
  move(from: number, to: number) {
    if (intercept('move', from, to)) return;
    const s = state();
    if (from === to || from < 0 || to < 0 || from >= s.queue.length || to >= s.queue.length) return;
    const queue = [...s.queue];
    const [item] = queue.splice(from, 1);
    queue.splice(to, 0, item);
    let index = s.index;
    if (from === s.index) index = to;
    else if (from < s.index && to >= s.index) index -= 1;
    else if (from > s.index && to <= s.index) index += 1;
    // Keep the un-shuffled order in step when shuffle is off.
    set(s.shuffle ? { queue, index } : { queue, baseQueue: queue, index });
  },

  /** Cycles A → B → off. */
  markAB() {
    const s = state();
    if (s.abA == null) set({ abA: s.position });
    else if (s.abB == null && s.position > s.abA + 0.5) set({ abB: s.position });
    else set({ abA: null, abB: null });
  },

  playNext(id: string) {
    if (intercept('playNext', id)) return;
    const s = state();
    if (!s.queue.length) return Player.playTracks([id]);
    const current = s.queue[s.index];
    const queue = [...s.queue];
    queue.splice(s.index + 1, 0, id);
    const baseQueue = [...s.baseQueue];
    baseQueue.splice(baseQueue.indexOf(current) + 1, 0, id);
    set({ queue, baseQueue });
  },

  enqueue(ids: string[]) {
    if (intercept('enqueue', ids)) return;
    const s = state();
    if (!s.queue.length) return Player.playTracks(ids);
    set({ queue: [...s.queue, ...ids], baseQueue: [...s.baseQueue, ...ids] });
  },

  removeAt,

  /**
   * Puts the player on a room's queue: same songs, same one playing. Only
   * reloads when the song changed; the room's drift check does the rest.
   */
  syncTo(ids: string[], index: number, startAt: StartAt, playing: boolean) {
    // Going from paused to playing is not a stall, however long the pause was.
    if (playing && !syncPlaying) lastMoveAt = Date.now();
    syncPlaying = playing;
    const s = state();
    const same = s.queue.length === ids.length && s.queue.every((x, i) => x === ids[i]);
    if (!same || s.index !== index) set({ queue: ids, baseQueue: ids, index, shuffle: false, repeat: 'off' });
    const id = ids[index];
    if (!player) return;
    if (!id) {
      player.pause();
      loadedId = null;
      set({ playing: false, position: 0, resumeAt: 0, duration: 0 });
      return;
    }
    if (loadedId !== id) {
      load(id, playing, startAt);
      return;
    }
    if (playing && !player.playing) player.play();
    else if (!playing && player.playing) player.pause();
  },

  /**
   * A song left the library. With `withId` (its YouTube version) the queue keeps it
   * under that id and, if it is the one playing, carries on from the same second
   * once the stream is ready (the deleted file keeps sounding until then). Without,
   * it leaves the queue: the next one plays, or the player stops if it was the last.
   */
  replaceTrack(id: string, withId: string | null) {
    const s = state();
    if (!s.queue.includes(id)) return;
    if (!withId) {
      for (let i = state().queue.lastIndexOf(id); i !== -1; i = state().queue.lastIndexOf(id)) removeAt(i);
      return;
    }
    const current = s.queue[s.index] === id;
    set({
      queue: s.queue.map((x) => (x === id ? withId : x)),
      baseQueue: s.baseQueue.map((x) => (x === id ? withId : x)),
    });
    if (!current || loadedId !== id) return;
    const t = trackOf(withId);
    const swap = () => {
      const now = state();
      if (now.queue[now.index] !== withId || loadedId !== id) return;
      // Read before the swap: once the new source loads, the player is back at 0.
      const at = playerTime();
      load(withId, !!player?.playing, at);
    };
    if (!t || t.source !== 'youtube') return swap();
    const videoId = t.uri.slice(3);
    const hit = streams.get(videoId);
    if (hit && Date.now() - hit.at < STREAM_TTL) return swap();
    YouTubeModule.resolve(videoId)
      .then((info) => {
        streams.set(videoId, { url: info.url, at: Date.now() });
        swap();
      })
      .catch(swap);
  },

  /** Replaces what comes after the current song (a room re-ordering by votes). */
  setUpcoming(ids: string[]) {
    const s = state();
    const queue = [...s.queue.slice(0, s.index + 1), ...ids];
    set({ queue, baseQueue: queue });
  },
};

function removeAt(i: number) {
  if (intercept('removeAt', i)) return;
  const s = state();
  const id = s.queue[i];
  if (id === undefined) return;
  const queue = s.queue.filter((_, k) => k !== i);
  const bi = s.baseQueue.indexOf(id);
  const baseQueue = s.baseQueue.filter((_, k) => k !== bi);
  if (!queue.length) {
    player?.pause();
    player?.clearLockScreenControls();
    loadedId = null;
    set({ queue, baseQueue, index: 0, playing: false, position: 0, resumeAt: 0, duration: 0 });
    return;
  }
  if (i < s.index) set({ queue, baseQueue, index: s.index - 1 });
  else if (i > s.index) set({ queue, baseQueue });
  else {
    const index = Math.min(i, queue.length - 1);
    set({ queue, baseQueue, index });
    load(queue[index], s.playing);
  }
}
