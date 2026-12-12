/**
 * Picks what the Canvas shows for a song, and which moment of it.
 *
 * What:
 *  1. Anime themes: the opening / ending footage itself (TV size, creditless
 *     preferred), not a lyric video or the band's clip.
 *  2. Otherwise the artist's own footage: the official music video or an
 *     official visualizer, from the artist's verified channel, its VEVO, or
 *     labelled official by YouTube Music. Collaborations count for every
 *     credited artist (FLOW×GRANRODEO).
 *  Lyric videos, translations, covers, edits, reactions, audio-only uploads
 *  and other versions never qualify.
 *
 * When (the 20 s window): YouTube's "Most Replayed" curve, the chorus found in
 * the synced lyrics (the lines that repeat most) and where hooks usually sit
 * in a song or an anime TV cut. The window starts on the build-up just before
 * the peak and snaps to the start of a lyric phrase.
 *
 * Cheap: one YouTube Music search and one YouTube search run together; an
 * extra anime search only when the first results already smell like anime.
 * The choice is kept on disk for a month, so a known song costs no searches.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Track } from '@/library/types';
import { useMedia } from '@/store/media';
import { loadLyrics } from '@/lyrics/loader';
import { YouTubeModule } from '../../modules/youtube';
import { CANVAS_WINDOW_SEC, canvasHeight, canvasStart, warmClip } from './canvasClips';
import { cleanArtistName, cleanSongTitle, search as ytMusicSearch } from '@/youtube/music';

/** Length of the Canvas loop, in seconds. */
export { CANVAS_WINDOW_SEC } from './canvasClips';

export type CanvasKind = 'anime' | 'official';
export type CanvasPick = {
  videoId: string;
  start?: number;
  kind: CanvasKind;
  /** Length of the video, in seconds (for the moment picker). */
  duration?: number;
  /** "Most replayed" curve, 0–1, in HEAT_BINS even slices (for the moment picker). */
  heat?: number[];
};
export const HEAT_BINS = 64;

function heatBins(heat: HeatMarker[], total: number): number[] | undefined {
  if (heat.length < 5 || !(total > 0)) return undefined;
  const bins = new Array<number>(HEAT_BINS).fill(0);
  for (const m of heat) {
    const i = Math.min(HEAT_BINS - 1, Math.floor((m.start / total) * HEAT_BINS));
    bins[i] = Math.max(bins[i], m.score);
  }
  const max = Math.max(...bins) || 1;
  return bins.map((b) => Math.round((b / max) * 100) / 100);
}

/* ───────────────────────── text helpers ───────────────────────── */

/** Lowercase, no accents, letters and digits only (Latin, kana, kanji, hangul kept). */
export const normText = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    // "Vol. 53", "Volume 53", "#53" and "No. 53" are the same number.
    .replace(/(?:\bvol(?:ume)?\.?|\bno\.|#)\s*(\d)/g, ' $1')
    .replace(/[^a-z0-9À-ɏ぀-ヿ㐀-鿿가-힯]+/g, ' ')
    .trim();
/** No spaces, and romaji long vowels folded: "Zankyou Sanka" = "Zankyosanka". */
const tight = (s: string) =>
  s
    .replace(/\s+/g, '')
    .replace(/ou/g, 'o')
    .replace(/([aeiou])\1/g, '$1');
/** Strip "(feat. …)", "[Remastered]", a bare "ft. Daddy Yankee" tail and the like. */
const normTitle = (s: string) =>
  normText(s.replace(/\s*[([【].*?[)\]】]\s*/g, ' ').replace(/\s+(?:ft|feat|featuring)\.?\s+.*$/i, ' '));

/** Every credited artist: "FLOW×GRANRODEO", "A, B & C", "A feat. B". */
export function artistParts(raw: string): string[] {
  return [
    ...new Set(
      cleanArtistName(raw)
        .split(/\s*(?:,|&|×|\+|\/|;|\bfeat\.?|\bft\.?|\bwith\b|\bx\b|\by\b)\s*/i)
        .map((p) => normText(p))
        .filter((p) => p.length >= 2),
    ),
  ];
}

/** Words that mark a fan upload or a derivative. */
const UNOFFICIAL_RE = new RegExp(
  '\\b(' +
    [
      'lyrics?',
      'letras?',
      'con letra',
      'karaoke',
      'covers?',
      'reaction',
      'reacciona?',
      'reacciono',
      'react',
      'tutorial',
      'lesson',
      'tributo',
      'tribute',
      'fan\\s*made',
      'fanmade',
      'fan video',
      '8d',
      'parody',
      'parodia',
      'nightcore',
      'slowed',
      'sped\\s*up',
      'speed up',
      'reverb',
      'instrumental',
      'acapella',
      'a capella',
      '1 hour',
      '10 hours',
      '1 hora',
      'loop',
      'extended',
      'tiktok',
      'amv',
      'edit',
      'edits',
      'mashup',
      'traducida',
      'traduccion',
      'subtitulad[oa]',
      'sub',
      'subs',
      'subbed',
      'sub espanol',
      'legendado',
      'traducao',
      'translation',
      'romaji',
      'color coded',
      'kan rom',
      'rom eng',
      'official audio',
      'audio oficial',
      'audio',
      'unofficial',
      'no oficial',
      'bass boosted',
      'piano',
      'guitar',
      'drum',
      'bass cover',
      'dance practice',
      'choreography',
      'coreografia',
      'teaser',
      'trailer',
      'preview',
      'snippet',
      'shorts?',
      'compilation',
      'mix',
      'playlist',
      'full album',
      'version',
      'versions',
      'orchestral',
      'epic',
      'remake',
      'arrangement',
      'rearrange',
      'special clip',
      'fancam',
      'covered by',
      'tv size',
      'tv ver',
      'english',
      'espanol',
      'traduc\\w*',
      'tradu\\w*',
      'vietsub',
      'engsub',
      'fan',
      'fans',
      'aesthetic',
      'lofi',
      'remix',
      'hardstyle',
      'phonk',
      'chipmunk',
      'testo',
      'paroles',
      'lirik',
      'legenda',
      'tour',
      'arena',
      'dome',
      'festival',
      'first take',
      'but it',
      'but its',
      'what if',
      'choice',
      'reimagined',
      'concept',
    ].join('|') +
    ')\\b',
);
/** The same for Japanese titles (word boundaries don't exist there). */
const UNOFFICIAL_JA_RE =
  /(歌ってみた|弾いてみた|踊ってみた|叩いてみた|歌詞|カラオケ|カバー|メドレー|ニコカラ|字幕|翻訳|ライブ|ツアー|가사|커버)/;
/** Allowed only when the song itself is that version. */
const VERSION_RE = /\b(live|en vivo|en directo|concierto|concert|remix|acoustic|acustic[oa]|session|sessions|demo)\b/;
const VIDEO_RE =
  /\b(official\s*music\s*video|official\s*video|music\s*video|video\s*oficial|videoclip|video\s*clip|mv|music\s*clip|clip\s*oficial)\b/;
const VISUALIZER_RE = /\b(official\s*visuali[sz]er|visuali[sz]er|visualizador|lyric\s*visuali[sz]er)\b/;
/** Footage of an anime opening/ending (not just its audio). */
// Opening / ending words across languages: es "apertura/cierre", pt "abertura/encerramento",
// fr "générique", ja オープニング/エンディング, ko 오프닝/엔딩, zh 片头/片尾.
const OP_WORDS = 'opening|op|ncop|apertura|abertura|intro|generique de debut|オープニング|오프닝|片头曲?|片頭曲?|开场';
const ED_WORDS = 'ending|ed|nced|cierre|encerramento|outro|generique de fin|エンディング|엔딩|片尾曲?|结尾';
/** Footage of an anime opening/ending (not just its audio). */
const ANIME_FOOTAGE_RE = new RegExp(
  `((^|[^a-z])(${OP_WORDS}|${ED_WORDS})(\\s*\\d{1,2})?($|[^a-z])|creditless|non\\s*credit|textless|clean\\s*(opening|ending)|ノンクレジット|generique)`,
  'i',
);
/** A title that ties the song to an anime ("TV anime … opening theme", 主題歌, tema de apertura). */
const ANIME_THEME_RE =
  /(opening theme|ending theme|theme song|insert song|tv anime|anime|animation|tema de (apertura|cierre|abertura|encerramento)|主題歌|主题曲|オープニングテーマ|エンディングテーマ|アニメ|劇場版|动画|動畫|番剧|애니메이션|애니)/i;
const CREDITLESS_RE =
  /(creditless|non\s*credit|textless|ncop|nced|ノンクレジット|clean\s*(opening|ending)|sin creditos|sem creditos|무자막|无字幕|無字幕)/i;
/** Licensors and studios that post openings and endings. */
const ANIME_CHANNEL_RE =
  /(crunchyroll|bilibili|iqiyi|tencent|youku|laftel|anime-?onegai|aniverse|aniplex|toho animation|mappa|animelab|muse asia|ani-one|tms|funimation|netflix anime|kadokawa|bandai namco|pony canyon|sony music|lantis|king records|avex|toei animation|ufotable|kyoto animation|wit studio|cloverworks|a-1 pictures)/i;

/* ───────────────────────── YouTube web search ───────────────────────── */

type WebVideo = {
  videoId: string;
  title: string;
  channel: string;
  verified: boolean;
  /** The music-note badge: an artist's official channel. */
  verifiedArtist: boolean;
  duration?: number;
  views?: number;
};

const hms = (s: string | undefined) => {
  if (!s) return undefined;
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return undefined;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
};

async function ytWebSearch(query: string, signal: AbortSignal): Promise<WebVideo[] | null> {
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://www.youtube.com',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',
      },
      // params: videos only.
      body: JSON.stringify({
        query,
        params: 'EgIQAQ%3D%3D',
        context: { client: { clientName: 'WEB', clientVersion: '2.20260101.01.00', hl: 'es', gl: 'US' } },
      }),
      signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { contents?: unknown };
    const out: WebVideo[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object' || out.length >= 20) return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      const v = (node as any).videoRenderer;
      if (v?.videoId) {
        const badges: string[] = (v.ownerBadges ?? []).map(
          (b: { metadataBadgeRenderer?: { style?: string } }) => b.metadataBadgeRenderer?.style ?? '',
        );
        const viewsText: string = v.viewCountText?.simpleText ?? '';
        const views = Number(viewsText.replace(/[^\d]/g, ''));
        out.push({
          videoId: v.videoId,
          title: (v.title?.runs ?? []).map((r: { text: string }) => r.text).join(''),
          channel: v.ownerText?.runs?.[0]?.text ?? '',
          verified: badges.some((b) => b.includes('VERIFIED')),
          verifiedArtist: badges.includes('BADGE_STYLE_TYPE_VERIFIED_ARTIST'),
          duration: hms(v.lengthText?.simpleText),
          views: Number.isFinite(views) && views > 0 ? views : undefined,
        });
        return;
      }
      Object.values(node).forEach(walk);
    };
    walk(json.contents);
    return out;
  } catch {
    // Failed (offline, blocked): not the same as "nothing found".
    return null;
  }
}

/** A video's real title and uploader (fast, public). Null when it can't be read. */
async function oembed(videoId: string, signal: AbortSignal): Promise<{ title: string; author: string } | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
      { signal },
    );
    if (!res.ok) return null;
    const j = (await res.json()) as { title?: string; author_name?: string };
    return j.title ? { title: j.title, author: j.author_name ?? '' } : null;
  } catch {
    return null;
  }
}

/* ───────────────────────── candidate scoring ───────────────────────── */

type Candidate = {
  videoId: string;
  /** Seen in the YouTube web results: title and channel are the uploader's own. */
  web?: boolean;
  /** Title and channel confirmed with YouTube (oEmbed). */
  checked?: boolean;
  title: string;
  channel: string;
  duration?: number;
  views?: number;
  /** YouTube Music's label: _OMV official video, _UGC upload, _ATV album art. */
  videoType?: string;
  /** YouTube Music credits a verified artist page. */
  byArtist?: boolean;
  /** The artist line YouTube Music shows (the uploader's channel may go by another name: "MILEY"). */
  ytmArtist?: string;
  verified?: boolean;
  verifiedArtist?: boolean;
};

type SongKey = {
  title: string;
  titleTight: string;
  artists: string[];
  /** Title + album, to tell whether the song itself is a live/remix/… version. */
  orig: string;
  duration: number;
  /** The title in its own script ("踊り子" for "Odoriko"), learnt from YouTube Music. */
  aliases: string[];
  /** A Japanese / Korean / Chinese song (by its title, artist or own-script alias). */
  native: boolean;
};

function songKey(track: Track): SongKey {
  const title = normTitle(cleanSongTitle(track.title) || track.title);
  return {
    title,
    titleTight: tight(title),
    artists: artistParts(track.artist),
    orig: normText(`${track.title} ${track.album ?? ''}`),
    duration: track.duration,
    aliases: [],
    native: CJK_RE.test(`${track.title} ${track.artist} ${track.album ?? ''}`),
  };
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const hasTitle = (key: SongKey, rawTitle: string) => {
  const t = normText(rawTitle);
  if (` ${t} `.includes(` ${key.title} `)) return true;
  // Squeezed together only when long or in its own script: "iris" must not match "irisout".
  const tt = tight(t);
  const squeezed = (x: string) => (x.length >= 6 || CJK_RE.test(x)) && tt.includes(x);
  return squeezed(key.titleTight) || key.aliases.some(squeezed);
};

/**
 * The video is about this very song: it credits the artist, or one piece of its
 * title (between |, quotes, dashes, brackets…) is exactly the song's title.
 * "IRIS OUT" is not "Iris", "I'm a Believer" is not "Believer".
 */
const namesSong = (key: SongKey, c: { title: string; channel: string }) =>
  credits(key, `${c.channel} ${c.title}`) || titlePiece(key, c.title);

/** One piece of the title is exactly the song's ("Artist - Song", "Song | Artist"). */
const titlePiece = (key: SongKey, title: string) => {
  const pieces = title.split(/[|｜「」『』【】"“”«»/\-–—:()[\]{}・•~]+/);
  return pieces.some((p) => {
    const n = normTitle(p);
    if (!n) return false;
    const nt = tight(normText(p));
    return n === key.title || nt === key.titleTight || key.aliases.includes(nt);
  });
};

/** On the artist's own channel these are official visuals (lyric video, performance), not fan uploads. */
const OFFICIAL_VISUAL_RE =
  /\b(official\s*lyrics?\s*video|lyrics?\s*video|video\s*lyrics?|lyrics?|letra\s*oficial|letra|performance|visuali[sz]er|visualizador)\b/g;

const LIVE_RE = /\b(live|en vivo|en directo|concierto|concert|session|sessions)\b/g;

const allowedWords = (key: SongKey, rawTitle: string, officialSource = false, live = false) => {
  let t = normText(rawTitle);
  if (officialSource) t = t.replace(OFFICIAL_VISUAL_RE, ' ');
  if (officialSource && live) t = t.replace(LIVE_RE, ' ');
  // A word is fine only when the song itself carries it ("… (Remix)", "… en español").
  const bad = t.match(UNOFFICIAL_RE)?.[1];
  if (bad && !key.orig.includes(bad)) return false;
  if (UNOFFICIAL_JA_RE.test(rawTitle) && !UNOFFICIAL_JA_RE.test(key.orig)) return false;
  const version = t.match(VERSION_RE)?.[1];
  return !version || key.orig.includes(version);
};

/** The channel is the artist's own (or its VEVO / "Official" channel). */
function ownChannel(key: SongKey, channel: string) {
  const c = normText(channel);
  const ct = tight(c);
  return key.artists.some((a) => {
    const at = tight(a);
    return (
      c === a ||
      ct === at ||
      ct === `${at}vevo` ||
      ct === `${at}official` ||
      ct.startsWith(`${at}official`) ||
      (ct.startsWith(at) && /vevo$/.test(ct)) ||
      // "AnuelVEVO" for "Anuel AA": VEVO channels use the artist's first name.
      (/vevo$/.test(ct) &&
        ct.length >= 8 &&
        at.startsWith(ct.slice(0, -4)) &&
        a.startsWith(`${c.slice(0, -4).trim()} `)) ||
      c.startsWith(`${a} `)
    );
  });
}

const credits = (key: SongKey, text: string) => {
  const t = tight(normText(text));
  return key.artists.some((a) => t.includes(tight(a)));
};

const viewsBonus = (views: number | undefined, per: number) => (views ? Math.min(6, Math.log10(views)) * per : 0);

/**
 * How good `c` is as this song's official video (0 = not at all). With `live`, the
 * artist's own live or session footage counts too, a notch below everything else:
 * only used when there is nothing better.
 */
function scoreOfficial(key: SongKey, c: Candidate, live = false): number {
  if (c.videoType === 'MUSIC_VIDEO_TYPE_ATV' || c.videoType === 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE') return 0;
  // "Artist - Topic" channels only hold the cover as a still picture.
  if (/(^|\s)-?\s*topic$/i.test(c.channel.trim())) return 0;
  if (!hasTitle(key, c.title)) return 0;
  const durOff = key.duration > 30 && c.duration ? Math.abs(c.duration - key.duration) : undefined;
  // A whole session, concert or album upload is not this song.
  if (key.duration > 30 && c.duration && c.duration > key.duration * 2 + 30) return 0;
  // Credited by channel / YouTube Music's artist line. A title that merely names
  // the artist is how covers and "epic versions" by other channels slipped in.
  // A verified artist channel that YouTube Music credits to this artist is theirs, whatever
  // it is called ("MILEY" for Miley Cyrus). Never on its own: fan uploads carry the credit too.
  // Same for a verified label (DEL Records, HYBE LABELS) whose title names the artist and
  // says it is the video: YouTube Music lists it as the artist's official one.
  const ytmCredit = !!c.byArtist && !!c.ytmArtist && credits(key, c.ytmArtist);
  const credited =
    credits(key, c.channel) ||
    (ytmCredit && !!c.verifiedArtist) ||
    (ytmCredit && !!c.verified && credits(key, c.title) && VIDEO_RE.test(normText(c.title)));
  const own = ownChannel(key, c.channel);
  // Uploaded by the artist: seen on their verified channel, or YouTube Music's official
  // label confirmed by the real uploader (web results or oEmbed).
  const officialSource =
    (!!c.verifiedArtist && (own || credited)) ||
    (c.videoType === 'MUSIC_VIDEO_TYPE_OMV' && (credited || own) && (!!c.web || !!c.checked));
  if (!allowedWords(key, c.title, officialSource, live)) return 0;
  const liveOnly =
    live && new RegExp(LIVE_RE.source).test(normText(c.title)) && !new RegExp(LIVE_RE.source).test(key.orig);
  if (liveOnly) {
    // "Beggin' Live From the AMAs", "Artist - Song (En Vivo)": led by the song, not another one's live.
    let n = normTitle(c.title);
    for (const a of key.artists) if (n.startsWith(`${a} `)) n = n.slice(a.length + 1).trim();
    const led = titlePiece(key, c.title) || n === key.title || n.startsWith(`${key.title} `);
    return led && (durOff == null || durOff <= 90) ? 61 : 0;
  }
  const t = normText(c.title);
  const isVideo = VIDEO_RE.test(t);
  const isVisualizer = VISUALIZER_RE.test(t);
  const words = isVideo ? 8 : isVisualizer ? 6 : 0;
  // An official lyric video or performance: real footage, a notch below the music video.
  const officialVisual = officialSource && !words && new RegExp(OFFICIAL_VISUAL_RE.source).test(t);

  let score = 0;
  // YouTube Music labels some fan uploads (lyric videos) as the artist's official video:
  // once the real uploader is known, the label counts only on the artist's own channel.
  if (c.videoType === 'MUSIC_VIDEO_TYPE_OMV' && (!c.checked || own || credited || c.verifiedArtist)) {
    // Seen with its real title: it has to be just the song, or say it's the video
    // (not "HADES tracklist", a teaser named after the album).
    const plain = !(c.checked || c.web) || titlePiece(key, c.title) || words > 0 || officialVisual;
    if (!plain) score = 0;
    else if (credited || own) score = 100 + (c.byArtist ? 6 : 0) + words;
    // Credited to only one artist of a collaboration: trust an exact title of the same length.
    else if (plain && normTitle(c.title) === key.title && durOff != null && durOff <= 8) score = 85;
  } else if (c.verifiedArtist && (own || credited)) {
    // The artist's official channel: a video or visualizer, or a plain "Artist - Song" upload of the same length.
    // A real video beats a visualizer (a loop over the cover) from the same channel.
    if (isVideo) score = 100;
    else if (isVisualizer) score = 86;
    // A lyric video only when it is this very recording (not a later duet or re-recording).
    else if (officialVisual && durOff != null && durOff <= 10) score = 78;
    // A teaser or tracklist named after the album is not the song: the title must be just it.
    else if (durOff != null && durOff <= 20 && titlePiece(key, c.title)) score = 64;
  } else if (own || (c.byArtist && credited)) {
    if (words) score = 80 + words;
  } else if (c.verified && isVideo && durOff != null && durOff <= 25) {
    // A verified label channel (Lantis, Sony…) posting "Artist / Song [Music Video]",
    // often with the artist in its own script: same song, same length.
    score = 74;
  }
  if (!score) return 0;

  if (durOff != null) {
    // Music videos often run longer than the song (intro, outro, a skit).
    if (durOff <= 30) score += 12;
    else if (durOff <= 75) score += 6;
    else if (durOff > 150) score -= 25;
  }
  return score + viewsBonus(c.views, 1);
}

/**
 * Footage that is really the anime's opening/ending: posted by a licensor or
 * studio, creditless, captioned in Japanese, or numbered the way fans and
 * licensors label them ("Opening 2", "ED1"). A bare "… Ending" is not enough
 * (TV-channel credits, fan edits).
 */
/** A licensor or studio, or an anime's own official channel. */
function officialAnimeChannel(channel: string): boolean {
  return (
    ANIME_CHANNEL_RE.test(channel) ||
    (/(公式|official|oficial)/i.test(channel) && /アニメ|anime|动画|애니/i.test(channel)) ||
    /(テレ東アニメ|フジテレビ|アニプレックス|tvアニメ|アニメ公式)/i.test(channel)
  );
}

function strongFootage(c: { title: string; channel: string }): boolean {
  if (officialAnimeChannel(c.channel)) return true;
  if (CREDITLESS_RE.test(c.title)) return true;
  if (/(オープニング|エンディング|tvアニメ|오프닝|엔딩|片头|片尾|片頭)/i.test(c.title)) return true;
  // Numbered the way fans and licensors label them, in any language: "Opening 2", "ED1", "Abertura 3".
  return new RegExp(`(^|[^a-z])(${OP_WORDS}|${ED_WORDS})\\s*\\d{1,2}($|[^0-9])`, 'i').test(normText(c.title));
}

/** Which anime (and season, OP/ED) the song is a theme of, from an official title. */
type AnimeContext = { name: string; season?: string; type?: 'op' | 'ed' };

function animeContext(key: SongKey, list: { title: string }[]): AnimeContext | null {
  for (const c of list) {
    if (!hasTitle(key, c.title) || !ANIME_THEME_RE.test(c.title)) continue;
    // 『文豪ストレイドッグス』, 「鬼滅の刃」, “Demon Slayer: Kimetsu no Yaiba”
    const name =
      c.title.match(
        /(?:TVアニメ|tv anime|アニメ|anime|动画|動畫|애니메이션)\s*[『「“"《〈]([^』」”"》〉]{2,40})[』」”"》〉]/i,
      )?.[1] ?? c.title.match(/\(from\s+(?:the\s+)?(?:anime\s+)?["“]?([^"”)]{2,40})["”]?\)/i)?.[1];
    if (!name) continue;
    const season = c.title.match(/(第\s*\d+\s*(?:シーズン|期|季)|season\s*\d+|temporada\s*\d+)/i)?.[1];
    const type = new RegExp(`(^|[^a-z])(${ED_WORDS})`, 'i').test(c.title)
      ? 'ed'
      : new RegExp(`(^|[^a-z])(${OP_WORDS})`, 'i').test(c.title)
        ? 'op'
        : undefined;
    return { name: tight(normText(name)), season: season ? tight(normText(season)) : undefined, type };
  }
  return null;
}

/** Footage of that anime's opening/ending, even when it doesn't name the song. */
function matchesContext(ctx: AnimeContext | null, title: string): boolean {
  if (!ctx) return false;
  const t = tight(normText(title));
  if (!t.includes(ctx.name)) return false;
  if (ctx.season && !t.includes(ctx.season)) return false;
  if (ctx.type === 'ed' && !new RegExp(`(^|[^a-z])(${ED_WORDS})`, 'i').test(title)) return false;
  if (ctx.type === 'op' && !new RegExp(`(^|[^a-z])(${OP_WORDS})`, 'i').test(title)) return false;
  return true;
}

/**
 * Words that spoil the picture of an opening: burned-in subtitles or lyrics,
 * edits, other footage. A dub or fandub in another language ("Opening
 * Latino", "en español", "cover") keeps the same footage, so it's fine here.
 */
const ANIME_BAD_RE =
  /\b(lyrics?|letras?|karaoke|subs?|subbed|subtitulad[oa]|subtitles|legendado|vietsub|engsub|romaji|color coded|kan rom|amv|mad|edit|edits|mashup|react|reaction|reaccion|piano|guitar|drum|instrumental|8d|nightcore|slowed|sped up|1 hour|10 hours|loop|extended|tiktok|shorts?|trailer|preview|teaser|pv|compilation|mix|playlist|reimagined|concept|what if|had an anime|custom|genshin|honkai|lego|minecraft|roblox|gacha|mmd|remake|recreation|recreated|stop motion|animatic|choice|but it|parody|parodia|fanmade|fan made|remix|ver|version)\b/;
const ANIME_BAD_JA_RE = /(歌詞|カラオケ|弾いてみた|叩いてみた|字幕|翻訳|가사|中字|中文字幕|MAD|手書き)/;
const animeWordsOk = (key: SongKey, rawTitle: string) => {
  const bad = normText(rawTitle).match(ANIME_BAD_RE)?.[1];
  if (bad && !key.orig.includes(bad)) return false;
  return !ANIME_BAD_JA_RE.test(rawTitle);
};

function scoreAnime(key: SongKey, c: Candidate, ctx: AnimeContext | null = null): number {
  const named = hasTitle(key, c.title) && namesSong(key, c);
  if (!named && !matchesContext(ctx, c.title)) return 0;
  const t = normText(c.title);
  if (!ANIME_FOOTAGE_RE.test(c.title) && !ANIME_FOOTAGE_RE.test(t)) return 0;
  if (!strongFootage(c)) return 0;
  if (!animeWordsOk(key, c.title) || /\b(full|full version|full song)\b/.test(t)) return 0;
  // TV-size cuts run about 90 s.
  const d = c.duration;
  if (d == null || d < 60 || d > (CREDITLESS_RE.test(c.title) ? 180 : 140)) return 0;

  let score = 50;
  // Naming the song beats any other opening of the same show (Black Rover, not 消えない理由).
  if (named) score += 35;
  if (CREDITLESS_RE.test(c.title)) score += 25;
  // The licensor's or studio's own upload is the cleanest copy there is.
  if (officialAnimeChannel(c.channel)) score += 30;
  else if (c.verified) score += 10;
  if (d >= 84 && d <= 96) score += 8;
  if (/\b(4k|60fps|1080p?|hd)\b/.test(t)) score += 3;
  return score + viewsBonus(c.views, 4);
}

/**
 * Results tie this song to an anime: opening/ending mentions or anime theme
 * credits, at least one of them naming the artist or posted by a licensor
 * (a namesake song in a random AMV doesn't count).
 */
function looksLikeAnime(key: SongKey, list: { title: string; channel: string; verified?: boolean }[]): boolean {
  let hits = 0;
  let credited = 0;
  for (const c of list) {
    if (!hasTitle(key, c.title)) continue;
    if (!ANIME_FOOTAGE_RE.test(c.title) && !ANIME_THEME_RE.test(c.title)) continue;
    hits += 1;
    if (credits(key, `${c.channel} ${c.title}`) || ANIME_CHANNEL_RE.test(c.channel)) credited += 1;
  }
  const strong = list.filter((c) => hasTitle(key, c.title) && strongFootage(c)).length;
  // The anime's uploads must credit this artist: a same-named theme ("IRIS OUT"
  // for Goo Goo Dolls' "Iris") is someone else's song. Only a dub or cover
  // (whose singer is never credited there) gets by on plenty of footage.
  const dub = /\b(latino|espanol|castellano|cover|fandub|dub|doblaje|version|tv size)\b/.test(key.orig);
  if (!(strong >= 1 && hits >= 2 && (credited >= 1 || (dub && strong >= 3)))) return false;
  // Fans cut any song into "Opening" edits (Soda Stereo over Hunter x Hunter): the tie to
  // an anime must come from someone who would know.
  return list.some((c) => {
    if (!hasTitle(key, c.title) || !namesSong(key, c) || !animeWordsOk(key, c.title)) return false;
    // A licensor, studio or the anime's own official channel posted it.
    if (officialAnimeChannel(c.channel)) return true;
    // The artist (or their label) says so in their own upload.
    if (credits(key, c.channel) && (ANIME_THEME_RE.test(c.title) || ANIME_FOOTAGE_RE.test(c.title))) return true;
    // A Japanese / Korean / Chinese song credited on numbered or creditless footage.
    // Only from a verified channel or a creditless cut: fans label any song "Ending 1" over
    // footage of some show (Fujii Kaze's "Shinunoga E-Wa" is no anime's theme).
    return (
      key.native &&
      credits(key, `${c.channel} ${c.title}`) &&
      strongFootage(c) &&
      (!!c.verified || CREDITLESS_RE.test(c.title))
    );
  });
}

/* ───────────────────────── moment selection ───────────────────────── */

type HeatMarker = { start: number; dur: number; score: number };

/** YouTube's "Most Replayed" curve for a video (empty when it has none). */
async function fetchHeat(videoId: string, signal: AbortSignal): Promise<HeatMarker[]> {
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://www.youtube.com',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',
      },
      body: JSON.stringify({
        videoId,
        context: { client: { clientName: 'WEB', clientVersion: '2.20260101.01.00', hl: 'es', gl: 'US' } },
      }),
      signal,
    });
    if (!res.ok) return [];
    const raw = await res.text();
    // Current shape ("startMillis") and the older heatMarkerRenderer one.
    const shapes = [
      /"startMillis"\s*:\s*"?(\d+)"?\s*,\s*"durationMillis"\s*:\s*"?(\d+)"?\s*,\s*"intensityScoreNormalized"\s*:\s*([0-9.e-]+)/g,
      /"timeRangeStartMillis"\s*:\s*"?(\d+)"?\s*,\s*"markerDurationMillis"\s*:\s*"?(\d+)"?\s*,\s*"heatMarkerIntensityScoreNormalized"\s*:\s*([0-9.e-]+)/g,
    ];
    for (const re of shapes) {
      const out: HeatMarker[] = [];
      const seen = new Set<number>();
      let m: RegExpExecArray | null;
      while ((m = re.exec(raw)) !== null) {
        const start = Number(m[1]) / 1000;
        const score = Number(m[3]);
        if (Number.isFinite(start) && Number.isFinite(score) && !seen.has(start)) {
          seen.add(start);
          out.push({ start, dur: Math.max(0.5, Number(m[2]) / 1000), score });
        }
      }
      if (out.length >= 5) return out.sort((a, b) => a.start - b.start);
    }
    return [];
  } catch {
    return [];
  }
}

type Hook = { t: number; w: number };

/**
 * The chorus from synced lyrics: lines that come back are the hook. Times are
 * moved onto the video's clock when the video is the same cut as the song.
 */
async function lyricHooks(
  track: Track,
  videoDur: number,
  signal: AbortSignal,
): Promise<{ hooks: Hook[]; phrases: number[] }> {
  const empty = { hooks: [], phrases: [] };
  const diff = videoDur - track.duration;
  // Only a same-length video (or one with an intro of up to 40 s) shares the song's timeline.
  if (!(track.duration > 30) || diff < -4 || diff > 40) return empty;
  const offset = Math.abs(diff) <= 4 ? 0 : diff;
  try {
    const lyr = await loadLyrics(track, signal);
    if (lyr.kind !== 'synced' || lyr.lines.length < 6) return empty;
    const counts = new Map<string, number>();
    const keyOf = (s: string) => normText(s);
    for (const l of lyr.lines) {
      const k = keyOf(l.text);
      if (k.length >= 8) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const hooks: Hook[] = [];
    for (const l of lyr.lines) {
      const n = counts.get(keyOf(l.text)) ?? 0;
      if (n >= 2) hooks.push({ t: l.start + offset, w: n });
    }
    return { hooks, phrases: lyr.lines.map((l) => l.start + offset) };
  } catch {
    return empty;
  }
}

/**
 * Where the 20 s window starts. Each second gets an intensity: replay heat
 * (smoothed over 5 s), chorus density from the lyrics and a structural prior
 * (hooks near 35 % of a full song; the climax of an anime TV cut near 75 %).
 * The window is placed so the most intense second lands 60 % in: you see the
 * build-up, the climax and its release. Then it snaps to a lyric phrase.
 */
export function pickMoment(
  duration: number,
  kind: CanvasKind,
  heat: HeatMarker[],
  hooks: Hook[],
  phrases: number[],
): number | undefined {
  const W = CANVAS_WINDOW_SEC;
  if (!(duration > W + 6)) return undefined;
  const minStart = kind === 'anime' ? 3 : Math.min(8, duration * 0.08);
  const maxStart = duration - W - (kind === 'anime' ? 1 : 6);
  if (maxStart <= minStart) return undefined;

  const secs = Math.floor(duration);
  const raw = new Float32Array(secs + 1);
  for (const m of heat) {
    for (let t = Math.floor(m.start); t <= Math.min(secs, Math.ceil(m.start + m.dur)); t++) {
      raw[t] = Math.max(raw[t], m.score);
    }
  }
  const smooth = new Float32Array(secs + 1);
  for (let t = 0; t <= secs; t++) {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, t - 2); k <= Math.min(secs, t + 2); k++) {
      sum += raw[k];
      n++;
    }
    smooth[t] = n ? sum / n : 0;
  }
  // Everyone who scrubs replays the first seconds: they say nothing about the song.
  for (let t = 0; t < Math.min(8, secs); t++) smooth[t] = 0;
  const hook = new Float32Array(secs + 1);
  for (const h of hooks) {
    const from = Math.max(0, Math.floor(h.t));
    for (let t = from; t <= Math.min(secs, from + 4); t++) hook[t] += h.w;
  }
  let maxHeat = 0;
  let maxHook = 0;
  for (let t = 0; t <= secs; t++) {
    maxHeat = Math.max(maxHeat, smooth[t]);
    maxHook = Math.max(maxHook, hook[t]);
  }
  const hasHeat = heat.length >= 5 && maxHeat > 0;
  const hasHooks = maxHook > 0;
  const wHeat = hasHeat ? (hasHooks ? 0.6 : 0.82) : 0;
  const wHook = hasHooks ? (hasHeat ? 0.25 : 0.65) : 0;
  const wPrior = 1 - wHeat - wHook;
  const center = duration * (kind === 'anime' ? 0.75 : 0.35);
  const sigma = duration * (kind === 'anime' ? 0.16 : 0.22);

  const LEAD = W * 0.6;
  let peak = center;
  let best = -1;
  const last = Math.min(secs, Math.floor(maxStart + W - 2));
  for (let t = Math.ceil(minStart + LEAD * 0.5); t <= last; t++) {
    const prior = Math.exp(-((t - center) ** 2) / (2 * sigma * sigma));
    const v = wHeat * (hasHeat ? smooth[t] / maxHeat : 0) + wHook * (hasHooks ? hook[t] / maxHook : 0) + wPrior * prior;
    if (v > best) {
      best = v;
      peak = t;
    }
  }

  let start = Math.min(maxStart, Math.max(minStart, peak - LEAD));
  const phrase = phrases
    .filter((p) => p >= start - 2 && p <= start + 2)
    .sort((x, y) => Math.abs(x - start) - Math.abs(y - start))[0];
  if (phrase != null) start = Math.min(maxStart, Math.max(minStart, phrase - 0.3));
  return Math.round(start * 10) / 10;
}

/* ───────────────────────── persistence ───────────────────────── */

// v4: stricter anime detection and verified official videos; older picks are looked up again.
const STORE_KEY = 'quartz.canvas-picks.v6';
const HIT_TTL = 30 * 24 * 3600_000;
const MISS_TTL = 24 * 3600_000;
const STORE_MAX = 600;
type Stored = { pick: CanvasPick | null; at: number };
let store: Map<string, Stored> | null = null;
let storeLoad: Promise<Map<string, Stored>> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function loadStore(): Promise<Map<string, Stored>> {
  if (store) return Promise.resolve(store);
  storeLoad ??= AsyncStorage.getItem(STORE_KEY)
    .then((raw) => {
      store = new Map(raw ? (Object.entries(JSON.parse(raw)) as [string, Stored][]) : []);
      return store;
    })
    .catch(() => {
      store = new Map();
      return store;
    });
  return storeLoad;
}

function saveStore() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!store) return;
    while (store.size > STORE_MAX) {
      const oldest = store.keys().next().value;
      if (oldest == null) break;
      store.delete(oldest);
    }
    void AsyncStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(store)));
  }, 1500);
}

const inflight = new Map<string, Promise<CanvasPick | null>>();

/** Playable stream URLs, shared with the player so a pick's stream is resolved once. */
const streams = new Map<string, { at: number; p: Promise<string | null> }>();
const STREAM_TTL = 3 * 3600_000;
export function streamFor(videoId: string, height = canvasHeight()): Promise<string | null> {
  const key = `${videoId}@${height}`;
  const hit = streams.get(key);
  if (hit && Date.now() - hit.at < STREAM_TTL) return hit.p;
  // The quality chosen in Ajustes: 1080p crops sharpest, 480p arrives fastest.
  const p = YouTubeModule.resolveVideo(videoId, height)
    .then((v) => v.url)
    .catch(() => {
      streams.delete(key);
      return null;
    });
  streams.set(key, { at: Date.now(), p });
  return p;
}
const prefetchStream = (videoId: string) => void streamFor(videoId);

/** Look a song's Canvas up ahead of time (current and next in the queue), so it starts at once. */
export function prefetchCanvas(track: Track | undefined, { cut = false }: { cut?: boolean } = {}) {
  if (!track) return;
  pickCanvas(track, { anime: true })
    .then((p) => {
      if (!p) return;
      if (!cut) return void streamFor(p.videoId);
      // Cut its window to disk too: when the song comes, the Canvas plays from a local file.
      const chosen = useMedia.getState().canvasMoments?.[track.id];
      warmClip(p.videoId, canvasStart(chosen ?? p.start, p.duration));
    })
    .catch(() => {});
}

/* ───────────────────────── entry point ───────────────────────── */

/**
 * The footage and moment for a song's Canvas. `anime: false` keeps to the
 * artist's own video (the synced "Vídeo" mode needs the full song's cut).
 */
export function pickCanvas(track: Track, opts: { anime: boolean }): Promise<CanvasPick | null> {
  const key = songKey(track);
  if (!key.title || !key.artists.length) return Promise.resolve(null);
  const id = `${opts.anime ? 'a' : 'o'}:${key.artists.join(',')}\u0000${key.title}`;
  const running = inflight.get(id);
  if (running) return running;

  const job = (async () => {
    const saved = (await loadStore()).get(id);
    if (saved && Date.now() - saved.at < (saved.pick ? HIT_TTL : MISS_TTL)) return saved.pick;
    const pick = await search(track, key, opts.anime);
    // A failed lookup (no network) is not remembered as "this song has none".
    if (pick !== undefined) {
      store?.delete(id);
      store?.set(id, { pick, at: Date.now() });
      saveStore();
    }
    return pick ?? null;
  })().finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}

/** Resolves to `fallback` when `p` fails or takes longer than `ms`. */
function within<T>(p: Promise<T>, fallback: T, ms = 4500): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(fallback);
      },
    );
  });
}

/** undefined: the lookup could not run (offline); null: nothing qualifies. */
async function search(track: Track, key: SongKey, allowAnime: boolean): Promise<CanvasPick | null | undefined> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25_000);
  // YouTube reads "-seven-" as "exclude seven": search words only.
  const words = (s: string) =>
    s
      .replace(/[^a-zA-Z0-9\u00c0-\u024f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const artist = words(cleanArtistName(track.artist) || track.artist);
  const title = words(cleanSongTitle(track.title) || track.title);
  try {
    // All three at once: the anime query costs a request but saves a round trip.
    // All at once, each with its own deadline: a slow one is dropped, not waited for.
    // Generous deadlines: a search dropped for being slow would read as "no Canvas".
    const T = 9000;
    const [ytm, webRaw, animeWeb, animeOnly, songs] = await Promise.all([
      within(ytMusicSearch(`${artist} ${title}`, 'videos', ctrl.signal), null, T),
      within(ytWebSearch(`${artist} ${title}`, ctrl.signal), null, T),
      allowAnime
        ? within(ytWebSearch(`${title} ${artist} opening ending`, ctrl.signal), [], T).then((r) => r ?? [])
        : Promise.resolve([]),
      // Without the singer: dubbed / fandub versions never carry the anime's credits.
      allowAnime
        ? within(ytWebSearch(`${title} anime opening`, ctrl.signal), [], T).then((r) => r ?? [])
        : Promise.resolve([]),
      within(ytMusicSearch(`${artist} ${title}`, 'songs', ctrl.signal), null, T),
    ]);
    // Either main search missing: not enough to say this song has no Canvas (try again later).
    const searchesOk = !!ytm && !!webRaw;
    const web = webRaw ?? [];
    if (!ytm && !web.length) return undefined;

    // The same song under its own-script title (a Japanese / Korean release
    // searched in romaji): same artist, same length, different name.
    for (const s of songs ?? []) {
      if (s.kind !== 'song' || !credits(key, s.artist) || !s.duration || key.duration <= 30) continue;
      if (Math.abs(s.duration - key.duration) > 4) continue;
      // "アイドル - Idol" → "アイドル": keep the own-script part when there is one.
      const script = (s.title.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]{2,}/g) ?? []).sort(
        (x, y) => y.length - x.length,
      )[0];
      // Only a title in its own script is the same song: another Latin title of the same
      // length is just another song by the artist ("morena" is not "borondo").
      if (!script) continue;
      const alias = tight(normText(script));
      if (alias && alias !== key.titleTight && !key.aliases.includes(alias)) key.aliases.push(alias);
      key.native = true;
    }

    const byId = new Map<string, Candidate>();
    const add = (c: Candidate) => {
      const prev = byId.get(c.videoId);
      byId.set(
        c.videoId,
        prev ? { ...prev, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v != null)) } : c,
      );
    };
    for (const item of ytm ?? []) {
      if (item.kind === 'song') {
        add({
          videoId: item.videoId,
          title: item.title,
          channel: item.artist,
          ytmArtist: item.artist,
          duration: item.duration,
          videoType: item.videoType,
          byArtist: item.byArtist,
        });
      }
    }
    for (const v of web) add({ ...v, web: true });

    const everything = [...byId.values(), ...animeWeb, ...animeOnly];
    const animeHits = allowAnime && looksLikeAnime(key, everything) ? everything : [];
    const ctx = animeHits.length ? animeContext(key, everything) : null;

    let pick: { c: Candidate; kind: CanvasKind } | null = null;
    let bestAnime = 0;
    for (const c of animeHits) {
      const s = scoreAnime(key, c, ctx);
      if (s > bestAnime) {
        bestAnime = s;
        pick = { c, kind: 'anime' };
      }
    }
    if (!pick || bestAnime < 60) {
      pick = null;
      // Best first; a winner known only from YouTube Music is checked against its real
      // title and uploader before it counts (up to three tries).
      // Every finalist is checked against its real title and uploader: search results
      // dress up "Artist - Topic" stills and fan uploads as the artist's own.
      let unchecked = 0;
      const confirm = async (live: boolean) => {
        const ranked = [...byId.values()]
          .map((c) => ({ c, s: scoreOfficial(key, c, live) }))
          .filter((x) => x.s >= 60)
          .sort((a, b) => b.s - a.s)
          .slice(0, 6);
        const real = await Promise.all(
          ranked.map(({ c }) =>
            within(oembed(c.videoId, ctrl.signal), null, 6000).then(
              (r) => r ?? within(oembed(c.videoId, ctrl.signal), null, 6000),
            ),
          ),
        );
        for (let i = 0; i < ranked.length; i++) {
          const r = real[i];
          if (!r) {
            // Unreachable for now. A web result titled as an official video or visualizer
            // already shows its uploader, and "Topic" stills never carry those words.
            const t = normText(ranked[i].c.title);
            if (ranked[i].c.web && (VIDEO_RE.test(t) || VISUALIZER_RE.test(t))) return ranked[i].c;
            unchecked += 1;
            continue;
          }
          // The uploader is the truth; the title may come back translated ("Zankyosanka"):
          // then the one shown in search, with the real channel, has to stand.
          const c = ranked[i].c;
          const seen: Candidate = {
            ...c,
            title: hasTitle(key, r.title) ? r.title : c.title,
            channel: r.author,
            checked: true,
          };
          if (scoreOfficial(key, seen, live) >= 60) return c;
        }
        return null;
      };
      const studio = await confirm(false);
      const found = studio ?? (await confirm(true));
      if (found) pick = { c: found, kind: 'official' };
      // Couldn't confirm some finalists (network): ask again later instead of "no Canvas".
      else if (unchecked) return undefined;
    }
    if (!pick) return searchesOk ? null : undefined;

    // Start resolving the stream now; the moment is worked out meanwhile.
    prefetchStream(pick.c.videoId);
    const dur = pick.c.duration;
    const [heat, lyr] = await Promise.all([
      within(fetchHeat(pick.c.videoId, ctrl.signal), [] as HeatMarker[], 3500),
      pick.kind === 'official' && dur
        ? within(lyricHooks(track, dur, ctrl.signal), { hooks: [] as Hook[], phrases: [] as number[] }, 3500)
        : Promise.resolve({ hooks: [], phrases: [] }),
    ]);
    const total = dur ?? (heat.length ? heat[heat.length - 1].start + heat[heat.length - 1].dur : 0);
    return {
      videoId: pick.c.videoId,
      kind: pick.kind,
      start: total ? pickMoment(total, pick.kind, heat, lyr.hooks, lyr.phrases) : undefined,
      duration: total || undefined,
      heat: heatBins(heat, total),
    };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
