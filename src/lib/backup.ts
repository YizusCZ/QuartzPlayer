/**
 * Copia de seguridad de Quartz: biblioteca, favoritos, listas, historial, ecualizador,
 * dedicatorias, desfases de letras y ajustes, en un solo archivo JSON.
 *
 * Se guardan las claves "quartz.*" de AsyncStorage tal cual (cada store de zustand
 * persiste su propio JSON con versión), así que restaurar es escribirlas de vuelta y
 * reiniciar la app para que cada store migre lo que haga falta. Las imágenes propias
 * (portadas, cassettes) no viajan: son archivos y pesan demasiado.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import Constants from 'expo-constants';
import { Player } from '@/audio/engine';
import { useUI } from '@/store/ui';
import { AppUpdateModule } from '../../modules/app-update';

const PREFIX = 'quartz.';
/** Estado de esta instalación que no tiene sentido llevar a otro teléfono. */
const SKIP = new Set(['quartz.update']);
const FORMAT = 'quartz-backup';
const SETTINGS = 'quartz.settings';

/** La clave de Gemini es personal: nunca viaja en una copia que se puede compartir. */
function withoutSecrets(json: string): string {
  try {
    const v = JSON.parse(json) as { state?: Record<string, unknown> };
    if (v.state && 'geminiKey' in v.state) v.state.geminiKey = '';
    return JSON.stringify(v);
  } catch {
    return json;
  }
}

/** Al restaurar se conserva la clave que ya tenía este teléfono. */
async function keepLocalSecrets(entries: Record<string, string>) {
  const incoming = entries[SETTINGS];
  if (!incoming) return;
  try {
    const current = JSON.parse((await AsyncStorage.getItem(SETTINGS)) ?? '{}') as { state?: { geminiKey?: string } };
    const next = JSON.parse(incoming) as { state?: Record<string, unknown> };
    if (next.state) next.state.geminiKey = current.state?.geminiKey ?? '';
    entries[SETTINGS] = JSON.stringify(next);
  } catch {
    // sin ajustes previos
  }
}

type BackupFile = {
  format: typeof FORMAT;
  version: 1;
  app: string;
  createdAt: string;
  entries: Record<string, string>;
};

const toast = (m: string) => useUI.getState().showToast(m);

function stamp(d = new Date()): string {
  const p = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

async function snapshot(): Promise<BackupFile> {
  const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PREFIX) && !SKIP.has(k));
  const pairs = await AsyncStorage.multiGet(keys);
  const entries: Record<string, string> = {};
  for (const [k, v] of pairs) if (v != null) entries[k] = k === SETTINGS ? withoutSecrets(v) : v;
  return {
    format: FORMAT,
    version: 1,
    app: Constants.expoConfig?.version ?? '',
    createdAt: new Date().toISOString(),
    entries,
  };
}

/** Escribe la copia y abre la hoja de compartir para guardarla en Drive, Archivos, etc. */
export async function exportBackup(): Promise<void> {
  try {
    const data = await snapshot();
    const file = new File(Paths.cache, `Quartz-respaldo-${stamp()}.json`);
    if (file.exists) file.delete();
    file.create();
    file.write(JSON.stringify(data));
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/json',
        dialogTitle: 'Guardar copia de seguridad de Quartz',
        UTI: 'public.json',
      });
    } else toast('No hay dónde compartir el archivo en este teléfono');
  } catch {
    toast('No se pudo crear la copia de seguridad');
  }
}

function parse(text: string): BackupFile | null {
  try {
    const d = JSON.parse(text) as Partial<BackupFile>;
    if (d.format !== FORMAT || typeof d.entries !== 'object' || !d.entries) return null;
    const entries: Record<string, string> = {};
    for (const [k, v] of Object.entries(d.entries)) {
      if (!k.startsWith(PREFIX) || SKIP.has(k) || typeof v !== 'string') continue;
      JSON.parse(v); // cada valor debe ser JSON válido o la copia está dañada
      entries[k] = v;
    }
    return { ...(d as BackupFile), entries };
  } catch {
    return null;
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Elige un archivo de copia, pide confirmación, lo restaura y reinicia Quartz. */
export async function importBackup(): Promise<void> {
  const res = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/plain', '*/*'],
    copyToCacheDirectory: true,
  });
  if (res.canceled || !res.assets[0]) return;
  let data: BackupFile | null = null;
  try {
    data = parse(new File(res.assets[0].uri).textSync());
  } catch {
    data = null;
  }
  if (!data || !Object.keys(data.entries).length) {
    toast('Ese archivo no es una copia de seguridad de Quartz');
    return;
  }
  const backup = data;
  const when = new Date(backup.createdAt);
  const date = Number.isNaN(when.getTime()) ? '' : ` del ${when.toLocaleString()}`;
  useUI.getState().askConfirm({
    title: 'Restaurar copia de seguridad',
    message: `Se reemplazarán tu biblioteca, listas, favoritos y ajustes por los de la copia${date}. Quartz se reiniciará.`,
    confirmLabel: 'Restaurar',
    icon: 'backup-restore',
    onConfirm: () => void apply(backup),
  });
}

async function apply(backup: BackupFile) {
  try {
    // La música parada deja de escribir posición; se espera a que se vacíen las escrituras en curso.
    Player.pause();
    await wait(1200);
    await keepLocalSecrets(backup.entries);
    await AsyncStorage.multiSet(Object.entries(backup.entries));
    if (AppUpdateModule?.restart) AppUpdateModule.restart();
    else toast('Copia restaurada: cierra y abre Quartz para verla');
  } catch {
    toast('No se pudo restaurar la copia');
  }
}
