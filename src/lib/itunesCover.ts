/**
 * La portada cuadrada de una canción o un álbum en iTunes, pero solo si el resultado es
 * del mismo artista y de la misma canción o álbum. Tomar el primer resultado ponía
 * portadas de otros artistas a canciones sin portada.
 */
export const foldText = (x: string) =>
  x
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\s+(?:ft|feat|featuring)\.?\s.*$/, ' ')
    .replace(/[^a-z0-9぀-ヿ㐀-鿿가-힯]+/g, ' ')
    .trim();

const mainArtist = (a: string) => foldText(a.split(/,|&|;|\/| x | y | feat\.?| ft\.?/i)[0] ?? a);

type Hit = { artworkUrl100?: string; artistName?: string; trackName?: string; collectionName?: string };

export async function itunesCover(
  { artist, title, album }: { artist: string; title?: string; album?: string },
  signal?: AbortSignal,
): Promise<string | undefined> {
  const wantArtist = mainArtist(artist);
  if (!wantArtist) return undefined;
  const cleanAlbum =
    album && !/^(unknown|desconocido|álbum desconocido|música|music|downloads?|sencillo|youtube music)$/i.test(album)
      ? album.replace(/\s*-\s*single$/i, '')
      : '';
  const wantTitle = title ? foldText(title) : '';
  const wantAlbum = cleanAlbum ? foldText(cleanAlbum) : '';
  const tries: [string, string][] = [];
  if (wantAlbum) tries.push(['album', `${artist} ${cleanAlbum}`]);
  if (wantTitle) tries.push(['song', `${artist} ${title}`]);
  // "Peso Pluma, Natanael Cano": iTunes finds the song by the first artist alone.
  const first = artist.split(/,|&|;|\/| x | feat\.?| ft\.?/i)[0]?.trim();
  if (wantTitle && first && first !== artist.trim()) tries.push(['song', `${first} ${title}`]);
  for (const [entity, term] of tries) {
    try {
      const res = await fetch(
        `https://itunes.apple.com/search?entity=${entity}&limit=15&term=${encodeURIComponent(term.trim())}`,
        { signal },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { results?: Hit[] };
      const hit = (json.results ?? []).find((r) => {
        const a = foldText(r.artistName ?? '');
        if (!a || !(a.includes(wantArtist) || wantArtist.includes(a))) return false;
        const c = foldText(r.collectionName ?? '');
        const t = foldText(r.trackName ?? '');
        return (!!wantAlbum && c === wantAlbum) || (!!wantTitle && t === wantTitle);
      });
      if (hit?.artworkUrl100) return hit.artworkUrl100.replace(/\/\d+x\d+bb\./, '/1200x1200bb.');
    } catch {
      if (signal?.aborted) return undefined;
    }
  }
  return undefined;
}
