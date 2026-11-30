/**
 * Editorial & trivia insights for the Now Playing screen:
 *  - "Sobre el artista": biography & musical context (Wikipedia ES/EN + local stats)
 *  - "Sobre la canción": release date, album, genre, label & audio mastering facts
 *  - "Datos curiosos de esta canción": curated trivia & milestones
 *
 * Results are cached in memory per normalized (artist, title) pair and fetched
 * asynchronously after the player transition completes so UI frame rate stays 60/120fps.
 */
import { useEffect, useMemo, useState } from 'react';
import { formatLabel, type Track } from '@/library/types';
import { useLibrary } from '@/store/library';
import { cleanArtistName, cleanSongTitle } from '@/youtube/music';

export type TrackFact = {
  icon: 'sparkles' | 'album' | 'history' | 'waveform';
  text: string;
};

export type RemoteTrackInsights = {
  artistBio?: string;
  artistDescription?: string;
  songSummary?: string;
  releaseDateLabel?: string;
  releaseYear?: number;
  genre?: string;
  trackNumber?: number;
  trackCount?: number;
  discNumber?: number;
  copyright?: string;
  /** Short facts about the artist: origin, awards, members, genres, label. */
  artistHighlights?: string[];
  /** Song trivia: chart peaks, certifications, awards, credits. */
  songFacts?: TrackFact[];
};

const CACHE_MAX = 80;
/** Wikimedia refuses requests that don't say who they are. */
const WIKI_HEADERS = { Accept: 'application/json', 'Api-User-Agent': 'QuartzPlayer/1.0', 'User-Agent': 'QuartzPlayer/1.0' };
const cache = new Map<string, RemoteTrackInsights>();
const inflight = new Map<string, Promise<RemoteTrackInsights>>();

function primaryArtist(raw: string): string {
  const cleaned = cleanArtistName(raw);
  const split = cleaned.split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\/|;)\s*/i)[0]?.trim();
  return split || cleaned || raw;
}

function cleanWikiExtract(extract: string | undefined, maxSentences = 3): string | undefined {
  if (!extract) return undefined;
  const trimmed = extract.replace(/\s+/g, ' ').trim();
  if (trimmed.length < 35) return undefined;
  const sentences = trimmed.match(/[^.!?]+[.!?]+/g);
  if (!sentences) return trimmed.slice(0, 340);
  return sentences.slice(0, maxSentences).join(' ').trim();
}

type WikiHit = { extract: string; description?: string; title: string; qid?: string; lang: 'es' | 'en' };

async function fetchWikiSummary(
  titles: string[],
  lang: 'es' | 'en',
  signal: AbortSignal,
  validator?: (extract: string, description: string) => boolean,
): Promise<WikiHit | null> {
  for (const rawTitle of titles) {
    const slug = encodeURIComponent(rawTitle.trim().replace(/\s+/g, '_'));
    if (!slug) continue;
    try {
      const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${slug}`, {
        headers: WIKI_HEADERS,
        signal,
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        type?: string;
        title?: string;
        extract?: string;
        description?: string;
        wikibase_item?: string;
      };
      if (json.type === 'disambiguation' || !json.extract) continue;
      const desc = json.description ?? '';
      if (validator && !validator(json.extract, desc)) continue;
      const clean = cleanWikiExtract(json.extract, 3);
      if (clean) {
        return {
          extract: clean,
          description: desc || undefined,
          title: json.title ?? rawTitle,
          qid: json.wikibase_item,
          lang,
        };
      }
    } catch {
      if (signal.aborted) return null;
    }
  }
  return null;
}

type ItunesSongHit = {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  releaseDate?: string;
  primaryGenreName?: string;
  trackNumber?: number;
  trackCount?: number;
  discNumber?: number;
  copyright?: string;
};

async function fetchItunesMetadata(artist: string, title: string, signal: AbortSignal): Promise<ItunesSongHit | null> {
  try {
    const term = encodeURIComponent(`${artist} ${title}`);
    const res = await fetch(
      `https://itunes.apple.com/search?term=${term}&entity=song&limit=5&country=es&lang=es_es`,
      { signal },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { results?: ItunesSongHit[] };
    const list = json.results ?? [];
    const norm = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const wantTitle = norm(title);
    const wantArtist = norm(artist);
    return (
      list.find(
        (r) =>
          r.trackName &&
          r.artistName &&
          norm(r.trackName).includes(wantTitle) &&
          (norm(r.artistName).includes(wantArtist) || wantArtist.includes(norm(r.artistName))),
      ) ?? null
    );
  } catch {
    return null;
  }
}

function formatReleaseDateEs(iso: string | undefined): { label?: string; year?: number } {
  if (!iso) return {};
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return {};
  const year = d.getUTCFullYear();
  try {
    const label = d.toLocaleDateString('es-ES', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return { label, year };
  } catch {
    return { label: String(year), year };
  }
}

/* ─────────────── Wikidata: credits, awards, origin ─────────────── */

type WikidataRow = { p: string; v: string; label: string };

/** Selected properties of one Wikidata item, labels in Spanish (English as fallback). */
async function fetchWikidata(qid: string, props: string[], signal: AbortSignal): Promise<WikidataRow[]> {
  if (!/^Q\d+$/.test(qid)) return [];
  const query = `SELECT ?p ?v ?vLabel WHERE {
    VALUES ?p { ${props.map((x) => `wdt:${x}`).join(' ')} }
    wd:${qid} ?p ?v .
    SERVICE wikibase:label { bd:serviceParam wikibase:language "es,en". }
  } LIMIT 200`;
  try {
    const res = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
      { headers: { ...WIKI_HEADERS, Accept: 'application/sparql-results+json' }, signal },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      results?: { bindings?: { p?: { value: string }; v?: { value: string }; vLabel?: { value: string } }[] };
    };
    const out: WikidataRow[] = [];
    const seen = new Set<string>();
    for (const b of json.results?.bindings ?? []) {
      const p = b.p?.value.split('/').pop() ?? '';
      const v = b.v?.value ?? '';
      const label = b.vLabel?.value ?? v;
      // Items without a Spanish or English label come back as their bare id.
      if (!p || !label || /^Q\d+$/.test(label) || seen.has(`${p}|${v}`)) continue;
      seen.add(`${p}|${v}`);
      out.push({ p, v, label });
    }
    return out;
  } catch {
    return [];
  }
}

/** The Spanish Wikipedia article for a Wikidata item, when there is one. */
async function fetchEsTitle(qid: string, signal: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks&sitefilter=eswiki&format=json&origin=*`,
      { headers: WIKI_HEADERS, signal },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { entities?: Record<string, { sitelinks?: { eswiki?: { title?: string } } }> };
    return json.entities?.[qid]?.sitelinks?.eswiki?.title ?? null;
  } catch {
    return null;
  }
}

/** Plain text of a whole Spanish Wikipedia article (for chart and award trivia). */
async function fetchEsArticle(title: string, signal: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(
      `https://es.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&format=json&origin=*&titles=${encodeURIComponent(title)}`,
      { headers: WIKI_HEADERS, signal },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { query?: { pages?: Record<string, { extract?: string }> } };
    const page = Object.values(json.query?.pages ?? {})[0];
    return page?.extract ?? null;
  } catch {
    return null;
  }
}

const labels = (rows: WikidataRow[], prop: string, max = 99) =>
  [...new Set(rows.filter((r) => r.p === prop).map((r) => r.label))].slice(0, max);

const listEs = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;

const yearOf = (rows: WikidataRow[], prop: string) => {
  const v = rows.find((r) => r.p === prop)?.v;
  const y = v ? Number(v.slice(0, 4)) : NaN;
  return Number.isFinite(y) && y > 1000 ? y : undefined;
};

/**
 * Sentences from the article worth telling as trivia: chart peaks,
 * certifications, awards, records, how it was written or recorded.
 * The intro (already shown in "Sobre la canción") is skipped.
 */
const TRIVIA: { re: RegExp; icon: TrackFact['icon']; weight: number }[] = [
  { re: /(número uno|numero uno|primer lugar|primera posición|primer puesto|n\.º 1|top 10|top diez|encabezó|lideró)/i, icon: 'sparkles', weight: 5 },
  { re: /(certificad|disco de (oro|platino|diamante)|platino|diamante)/i, icon: 'sparkles', weight: 4 },
  { re: /(grammy|premio|galard|nominad)/i, icon: 'sparkles', weight: 4 },
  { re: /(récord|más reproducid|más escuchad|más vist|millones de (reproducciones|visualizaciones|vistas|copias|streams))/i, icon: 'history', weight: 4 },
  { re: /(inspir|dedicad|basad[ao] en|samplea|interpola|muestra de|homenaje)/i, icon: 'album', weight: 3 },
  { re: /(escrit[ao] por|compuest[ao] por|coescrit|producid[ao] por|grabad[ao] en)/i, icon: 'waveform', weight: 2 },
  { re: /(video musical|videoclip).{0,80}(dirigid|grabad|filmad|rodad)/i, icon: 'album', weight: 2 },
  { re: /(debutó|alcanzó|posición|lista|billboard|hot 100)/i, icon: 'sparkles', weight: 2 },
];

function triviaFromArticle(text: string | null, intro: string | undefined): TrackFact[] {
  if (!text) return [];
  const body = text
    .replace(/\[\d+\]/g, '')
    .replace(/[\u200b\u200e\u200f\ufeff]/g, '')
    .split(/\n+/)
    .filter((line) => !/^=+.*=+$/.test(line.trim()))
    .join(' ');
  // Split only where a new sentence starts, so "270.000" or "n.º 1" stay whole.
  const sentences = body.split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ«"¿¡])/);
  const scored: { fact: TrackFact; score: number; at: number }[] = [];
  sentences.slice(3).forEach((raw, at) => {
    const sentence = raw.replace(/\s+/g, ' ').trim();
    if (sentence.length < 45 || sentence.length > 280 || !/[.!?]$/.test(sentence)) return;
    if (intro?.includes(sentence.slice(0, 40))) return;
    // The first (strongest) matching kind picks the icon; every match adds weight.
    const hits = TRIVIA.filter((t) => t.re.test(sentence));
    // Sentences that lean on the one before ("Allí…", "De esta forma…") read badly alone.
    // (\b doesn't see accented letters as word characters, so spell the boundary out.)
    const dependent =
      /^(de esta (forma|manera)|así|además|allí|ahí|esto|este|esta|dicho|dicha|por ello|sin embargo|también|luego|posteriormente|después de esto)(?=[\s,])/i.test(sentence) ||
      /(^|\s)allí(?=[\s,.;])/i.test(sentence);
    const score = hits.reduce((sum, t) => sum + t.weight, 0) - (dependent ? 3 : 0);
    if (hits.length && score >= 4) scored.push({ fact: { icon: hits[0].icon, text: sentence }, score, at });
  });
  return scored
    .sort((x, y) => y.score - x.score || x.at - y.at)
    .slice(0, 3)
    .map((x) => x.fact);
}

const SONG_PROPS = ['P86', 'P676', 'P162', 'P166', 'P1411', 'P577'];
const ARTIST_PROPS = ['P19', 'P569', 'P740', 'P571', 'P2031', 'P264', 'P136', 'P166', 'P1411', 'P527'];

function songFactsFromWikidata(rows: WikidataRow[]): TrackFact[] {
  const facts: TrackFact[] = [];
  const wins = labels(rows, 'P166');
  const noms = labels(rows, 'P1411');
  if (wins.length) {
    facts.push({ icon: 'sparkles', text: `Ganó ${listEs(wins.slice(0, 2))}${wins.length > 2 ? `, entre ${wins.length} premios` : ''}.` });
  } else if (noms.length) {
    facts.push({ icon: 'sparkles', text: `Estuvo nominada a ${listEs(noms.slice(0, 2))}${noms.length > 2 ? ` y ${noms.length - 2} premios más` : ''}.` });
  }
  const writers = [...new Set([...labels(rows, 'P86'), ...labels(rows, 'P676')])];
  const producers = labels(rows, 'P162');
  if (writers.length || producers.length) {
    const parts = [
      writers.length ? `escrita por ${listEs(writers.slice(0, 4))}${writers.length > 4 ? ' y otros' : ''}` : '',
      producers.length ? `producida por ${listEs(producers.slice(0, 3))}` : '',
    ].filter(Boolean);
    const line = parts.join(' y ');
    facts.push({ icon: 'waveform', text: `${line.charAt(0).toUpperCase()}${line.slice(1)}.` });
  }
  return facts;
}

function artistHighlights(rows: WikidataRow[]): string[] {
  const out: string[] = [];
  const born = labels(rows, 'P19', 1)[0];
  const bornYear = yearOf(rows, 'P569');
  const formedIn = labels(rows, 'P740', 1)[0];
  const formedYear = yearOf(rows, 'P571');
  const activeSince = yearOf(rows, 'P2031');
  if (born) out.push(`Nació en ${born}${bornYear ? ` en ${bornYear}` : ''}.`);
  else if (formedIn || formedYear) {
    out.push(`Se formó${formedIn ? ` en ${formedIn}` : ''}${formedYear ? ` en ${formedYear}` : ''}.`);
  }
  if (activeSince && !formedYear) out.push(`En activo desde ${activeSince}.`);

  const members = labels(rows, 'P527');
  if (members.length >= 2) out.push(`Integrantes: ${listEs(members.slice(0, 5))}.`);

  const wins = labels(rows, 'P166');
  const latin = wins.filter((w) => /grammy latino|latin grammy/i.test(w)).length;
  const grammy = wins.filter((w) => /grammy/i.test(w) && !/latino|latin/i.test(w)).length;
  if (grammy || latin) {
    const parts = [
      grammy ? `${grammy} ${grammy === 1 ? 'premio Grammy' : 'premios Grammy'}` : '',
      latin ? `${latin} ${latin === 1 ? 'Grammy Latino' : 'Grammy Latinos'}` : '',
    ].filter(Boolean);
    out.push(`Ha ganado ${listEs(parts)}.`);
  } else if (wins.length >= 2) {
    out.push(`Suma ${wins.length} premios, entre ellos ${listEs(wins.slice(0, 2))}.`);
  } else {
    const noms = labels(rows, 'P1411');
    if (noms.length >= 2) out.push(`Acumula ${noms.length} nominaciones, como ${noms[0]}.`);
  }

  const genres = labels(rows, 'P136', 3);
  if (genres.length) out.push(`Su música: ${listEs(genres)}.`);
  const labelsRec = labels(rows, 'P264', 2);
  if (labelsRec.length) out.push(`Sello: ${listEs(labelsRec)}.`);
  return out;
}

async function resolveRemoteInsights(track: Track): Promise<RemoteTrackInsights> {
  const artist = primaryArtist(track.artist);
  const title = cleanSongTitle(track.title) || track.title;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);

  const isMusicArticle = (extract: string, desc: string) =>
    /\b(cantante|músic|music|banda|band|grupo|rapper|rapero|compositor|singer|songwriter|producer|productor|álbum|album|canción|song|single|sencillo|discograf|duo|dúo|artista|vocalist|dj)\b/i.test(
      `${desc} ${extract}`,
    );
  // A song article has to be about this artist's song, not a namesake.
  const artistKey = artist.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const isThisSong = (extract: string, desc: string) =>
    isMusicArticle(extract, desc) &&
    `${desc} ${extract}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(artistKey);

  try {
    const [artistEs, songEs, songEn, itunes] = await Promise.all([
      fetchWikiSummary(
        [`${artist} (banda)`, `${artist} (cantante)`, `${artist} (músico)`, `${artist} (rapero)`, artist],
        'es',
        ctrl.signal,
        isMusicArticle,
      ),
      fetchWikiSummary(
        [`${title} (canción de ${artist})`, `${title} (canción)`, title],
        'es',
        ctrl.signal,
        isThisSong,
      ),
      fetchWikiSummary([`${title} (${artist} song)`, `${title} (song)`, title], 'en', ctrl.signal, isThisSong),
      fetchItunesMetadata(artist, title, ctrl.signal),
    ]);

    let artistBio: WikiHit | null = artistEs;
    if (!artistBio) {
      const en = await fetchWikiSummary(
        [`${artist} (band)`, `${artist} (musician)`, `${artist} (singer)`, `${artist} (rapper)`, artist],
        'en',
        ctrl.signal,
        isMusicArticle,
      );
      // Prefer the Spanish article even when only the English title matched.
      const esTitle = en?.qid ? await fetchEsTitle(en.qid, ctrl.signal) : null;
      artistBio = (esTitle ? await fetchWikiSummary([esTitle], 'es', ctrl.signal) : null) ?? en;
    }

    const songQid = songEs?.qid ?? songEn?.qid;
    const songEsTitle = songEs?.title ?? (songEn?.qid ? await fetchEsTitle(songEn.qid, ctrl.signal) : null);
    const [songRows, artistRows, article, songEsSummary] = await Promise.all([
      songQid ? fetchWikidata(songQid, SONG_PROPS, ctrl.signal) : Promise.resolve([]),
      artistBio?.qid ? fetchWikidata(artistBio.qid, ARTIST_PROPS, ctrl.signal) : Promise.resolve([]),
      songEsTitle ? fetchEsArticle(songEsTitle, ctrl.signal) : Promise.resolve(null),
      !songEs && songEsTitle ? fetchWikiSummary([songEsTitle], 'es', ctrl.signal) : Promise.resolve(songEs),
    ]);

    const songIntro = songEsSummary?.extract;
    const songFacts = [...triviaFromArticle(article, songIntro), ...songFactsFromWikidata(songRows)];

    const release = formatReleaseDateEs(itunes?.releaseDate ?? songRows.find((r) => r.p === 'P577')?.v);

    return {
      artistBio: artistBio?.extract,
      artistDescription: artistBio?.lang === 'es' ? artistBio.description : undefined,
      songSummary: songIntro,
      releaseDateLabel: release.label,
      releaseYear: release.year,
      genre: itunes?.primaryGenreName,
      trackNumber: itunes?.trackNumber,
      trackCount: itunes?.trackCount,
      discNumber: itunes?.discNumber,
      copyright: itunes?.copyright,
      artistHighlights: artistHighlights(artistRows),
      songFacts,
    };
  } finally {
    clearTimeout(timer);
  }
}

export type StructuredTrackInsights = {
  loading: boolean;
  artistName: string;
  artistSubtitle: string;
  artistBio: string;
  /** Short facts about the artist: origin, awards, members, genres, label. */
  artistHighlights: string[];
  songAbout: string;
  songSpecs: { label: string; value: string }[];
  curiosities: TrackFact[];
};

export function useTrackInsights(track: Track, enabled: boolean): StructuredTrackInsights {
  const artist = primaryArtist(track.artist);
  const cleanTitle = cleanSongTitle(track.title) || track.title;
  const cacheKey = `${artist.toLowerCase()}\u0000${cleanTitle.toLowerCase()}`;

  const playStats = useLibrary((s) => s.plays[track.id]);
  const artistTrackCount = useLibrary((s) => {
    let n = 0;
    const target = artist.toLowerCase();
    for (const t of Object.values(s.tracks)) {
      if (t.artist.toLowerCase().includes(target)) n += 1;
    }
    return n;
  });

  const [loaded, setLoaded] = useState<{ key: string; data: RemoteTrackInsights } | null>(() => {
    const hit = cache.get(cacheKey);
    return hit ? { key: cacheKey, data: hit } : null;
  });

  useEffect(() => {
    if (!enabled) return;
    const hit = cache.get(cacheKey);
    if (hit) return;
    let alive = true;
    let p = inflight.get(cacheKey);
    if (!p) {
      p = resolveRemoteInsights(track)
        .then((res) => {
          if (cache.size >= CACHE_MAX) {
            const oldest = cache.keys().next().value;
            if (oldest) cache.delete(oldest);
          }
          cache.set(cacheKey, res);
          inflight.delete(cacheKey);
          return res;
        })
        .catch(() => {
          inflight.delete(cacheKey);
          return {};
        });
      inflight.set(cacheKey, p);
    }
    void p.then((res) => {
      if (alive) setLoaded({ key: cacheKey, data: res });
    });
    return () => {
      alive = false;
    };
  }, [cacheKey, enabled, track]);

  const remote = cache.get(cacheKey) ?? (loaded?.key === cacheKey ? loaded.data : undefined);
  const loading = enabled && !remote;

  return useMemo(() => {
    const genre = track.genre || remote?.genre || 'Música contemporánea';
    const year = track.year || remote?.releaseYear;
    const releaseLabel = remote?.releaseDateLabel || (year ? String(year) : 'Catálogo oficial');
    const playCount = playStats?.count ?? 0;

    const artistSubtitle = remote?.artistDescription
      ? remote.artistDescription.charAt(0).toUpperCase() + remote.artistDescription.slice(1)
      : artistTrackCount > 0
        ? `${genre} · ${artistTrackCount} ${artistTrackCount === 1 ? 'pista en tu biblioteca' : 'pistas en tu biblioteca'}`
        : `Intérprete · ${genre}`;

    const highlights = remote?.artistHighlights ?? [];
    const artistBio =
      remote?.artistBio ??
      (highlights.length
        ? ''
        : `${artist} interpreta «${cleanTitle}»${track.album ? ` dentro de «${track.album}»` : ''}.`);

    const songAbout =
      remote?.songSummary ??
      `«${cleanTitle}» forma parte de «${track.album}»${year ? ` (${year})` : ''}, interpretada por ${track.artist}. En Quartz se reproduce en formato ${formatLabel(track.format)}.`;

    const songSpecs: { label: string; value: string }[] = [
      { label: 'Álbum', value: track.album },
      { label: 'Lanzamiento', value: releaseLabel },
      { label: 'Género', value: genre },
      { label: 'Fidelidad', value: formatLabel(track.format) },
    ];

    // Real trivia first (charts, certifications, awards, credits), then context.
    const curiosities: TrackFact[] = [...(remote?.songFacts ?? [])];

    if (curiosities.length < 4) {
      if (remote?.trackNumber && remote?.trackCount && remote.trackCount > 1) {
        curiosities.push({
          icon: 'album',
          text: `Es la pista ${remote.trackNumber} de ${remote.trackCount} de «${track.album}»${
            remote.discNumber && remote.discNumber > 1 ? ` (disco ${remote.discNumber})` : ''
          }${year ? `, publicado en ${year}` : ''}.`,
        });
      } else if (track.trackNo && track.album) {
        curiosities.push({
          icon: 'album',
          text: `Es la pista ${track.trackNo}${track.discNo && track.discNo > 1 ? ` (disco ${track.discNo})` : ''} de «${track.album}».`,
        });
      }
    }

    if (curiosities.length < 4 && remote?.copyright) {
      const cleanCopy = remote.copyright.replace(/^[℗©]\s*\d{4}\s*/i, '').trim();
      if (cleanCopy) {
        curiosities.push({ icon: 'history', text: `Salió bajo ${cleanCopy}${year ? ` en ${year}` : ''}.` });
      }
    }

    if (curiosities.length < 4 && playCount > 1) {
      curiosities.push({
        icon: 'history',
        text: `La has escuchado ${playCount} veces (unos ${Math.max(
          1,
          Math.round((playCount * track.duration) / 60),
        )} min).`,
      });
    }

    return {
      loading,
      artistName: artist,
      artistSubtitle,
      artistBio,
      artistHighlights: highlights,
      songAbout,
      songSpecs,
      curiosities: curiosities.slice(0, 5),
    };
  }, [artist, artistTrackCount, cleanTitle, loading, playStats?.count, remote, track]);
}
