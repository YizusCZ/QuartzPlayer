import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { tap } from '@/lib/haptics';
import {
  coverArtUrl,
  diffTags,
  downloadCover,
  searchRecordings,
  tagPatch,
  type MbCandidate,
} from '@/library/musicbrainz';
import { formatTime, type Track } from '@/library/types';
import { trackById, useLibrary } from '@/store/library';
import { useUI } from '@/store/ui';
import { colors, fonts } from '@/theme';
import { Artwork } from './ui/Artwork';
import { Icon } from './ui/Icon';
import { Sheet, SheetTitle } from './ui/Sheet';
import { Txt } from './ui/Txt';

/** "Corregir datos": busca la canción en MusicBrainz y aplica título, artista, álbum, año y portada. */
export function FixTagsSheet() {
  const id = useUI((s) => s.fixTagsFor);
  const track = useLibrary((s) => trackById(s, id ?? undefined));
  const close = () => useUI.getState().openFixTags(null);
  return (
    <Sheet visible={!!track} onClose={close}>
      {track ? <FixTags key={track.id} track={track} close={close} /> : null}
    </Sheet>
  );
}

function FixTags({ track, close }: { track: Track; close: () => void }) {
  const known = track.artist === 'Artista desconocido' ? '' : track.artist;
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(known);
  const [query, setQuery] = useState({ title: track.title, artist: known });
  const [state, setState] = useState<{ query: typeof query; list: MbCandidate[]; error?: string } | null>(null);
  const [picked, setPicked] = useState<MbCandidate | null>(null);
  const [withCover, setWithCover] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    searchRecordings(query.title, query.artist, track.duration, ctrl.signal)
      .then(
        (list) =>
          !ctrl.signal.aborted && setState({ query, list, error: list.length ? undefined : 'Sin coincidencias.' }),
      )
      .catch((e: Error) => !ctrl.signal.aborted && setState({ query, list: [], error: e.message || 'Sin conexión.' }));
    return () => ctrl.abort();
  }, [query, track.duration]);
  const loading = state?.query !== query;

  const apply = async () => {
    if (!picked) return;
    setBusy(true);
    const lib = useLibrary.getState();
    lib.patchTrack(track.id, tagPatch(picked));
    let coverOk = false;
    if (withCover && picked.releaseId) {
      const uri = await downloadCover(picked.releaseId);
      if (uri) {
        lib.setCustomArtwork([track.id], uri);
        coverOk = true;
      }
    }
    setBusy(false);
    close();
    useUI
      .getState()
      .showToast(
        withCover && picked.releaseId && !coverOk ? 'Datos corregidos (sin portada disponible)' : 'Datos corregidos',
      );
  };

  const diff = picked ? diffTags(track, picked) : [];

  return (
    <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={{ maxHeight: 620 }}>
      <SheetTitle sub="Con MusicBrainz, la base de datos musical abierta">Corregir datos</SheetTitle>
      {!picked ? (
        <>
          <View style={styles.form}>
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder="Título"
              placeholderTextColor={colors.textMute}
              style={styles.input}
            />
            <TextInput
              value={artist}
              onChangeText={setArtist}
              placeholder="Artista"
              placeholderTextColor={colors.textMute}
              style={styles.input}
              returnKeyType="search"
              onSubmitEditing={() => setQuery({ title: title.trim(), artist: artist.trim() })}
            />
            <Pressable
              onPress={() => (tap('select'), setQuery({ title: title.trim(), artist: artist.trim() }))}
              style={styles.search}
              accessibilityRole="button"
            >
              <Icon name="magnify" size={18} color={colors.onAccent} />
              <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
                Buscar
              </Txt>
            </Pressable>
          </View>
          {loading || !state ? (
            <ActivityIndicator color={colors.accent} style={{ padding: 24 }} />
          ) : state.error ? (
            <Txt variant="caption" style={styles.note}>
              {state.error}
            </Txt>
          ) : (
            state.list.map((c) => (
              <Pressable
                key={`${c.recordingId}:${c.releaseId}`}
                onPress={() => (tap('select'), setPicked(c))}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
                accessibilityRole="button"
              >
                <Artwork
                  uri={c.releaseId ? coverArtUrl(c.releaseId, 250) : undefined}
                  seed={c.album ?? c.title}
                  size={48}
                  radius={6}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Txt variant="bodyStrong" numberOfLines={1}>
                    {c.title}
                  </Txt>
                  <Txt variant="caption" numberOfLines={1}>
                    {c.artist}
                  </Txt>
                  <Txt variant="caption" numberOfLines={1} style={{ color: colors.textMute }}>
                    {[c.album, c.kind, c.year, c.duration ? formatTime(c.duration) : ''].filter(Boolean).join(' · ')}
                  </Txt>
                </View>
                <Icon name="chevron-right" color={colors.textMute} />
              </Pressable>
            ))
          )}
        </>
      ) : (
        <View style={{ gap: 10, paddingBottom: 8 }}>
          <View style={styles.row}>
            <Artwork
              uri={picked.releaseId ? coverArtUrl(picked.releaseId, 250) : undefined}
              seed={picked.album ?? picked.title}
              size={64}
              radius={8}
            />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">{picked.title}</Txt>
              <Txt variant="caption">{[picked.artist, picked.album].filter(Boolean).join(' · ')}</Txt>
            </View>
          </View>
          {diff.length ? (
            diff.map((d) => (
              <View key={d.field} style={styles.diff}>
                <Txt variant="label">{d.field.toUpperCase()}</Txt>
                <Txt variant="caption" style={{ textDecorationLine: 'line-through', color: colors.textMute }}>
                  {d.from}
                </Txt>
                <Txt variant="bodyStrong">{d.to}</Txt>
              </View>
            ))
          ) : (
            <Txt variant="caption" style={styles.note}>
              Los datos ya coinciden.
            </Txt>
          )}
          {picked.releaseId ? (
            <View style={[styles.row, { paddingVertical: 4 }]}>
              <Txt variant="bodyStrong" style={{ flex: 1 }}>
                Usar también su portada
              </Txt>
              <Switch
                value={withCover}
                onValueChange={setWithCover}
                trackColor={{ true: colors.accent, false: colors.surface3 }}
                thumbColor={colors.text}
              />
            </View>
          ) : null}
          <Txt variant="caption" style={styles.note}>
            Solo cambian los datos que muestra Quartz; el archivo de audio queda igual.
          </Txt>
          <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16 }}>
            <Pressable onPress={() => setPicked(null)} style={[styles.btn, { backgroundColor: colors.surface2 }]}>
              <Txt variant="bodyStrong">Volver</Txt>
            </Pressable>
            <Pressable
              onPress={() => void apply()}
              disabled={busy}
              style={[styles.btn, { backgroundColor: colors.accent }]}
              accessibilityRole="button"
            >
              {busy ? (
                <ActivityIndicator color={colors.onAccent} />
              ) : (
                <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
                  Aplicar
                </Txt>
              )}
            </Pressable>
          </View>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  form: { gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  input: {
    height: 44,
    borderRadius: 10,
    paddingHorizontal: 12,
    backgroundColor: colors.surface2,
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 15,
  },
  search: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.accent,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  diff: { paddingHorizontal: 16, gap: 1 },
  note: { paddingHorizontal: 16, paddingVertical: 6, color: colors.textDim },
  btn: { flex: 1, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
});
