import { create } from 'zustand';
import type { IconName } from '@/components/ui/Icon';

/** A question for the global confirmation dialog. */
export type ConfirmRequest = {
  title: string;
  message?: string;
  /** Label of the confirming button (default "Aceptar"). */
  confirmLabel?: string;
  icon?: IconName;
  /** Cover shown at the top, with the icon pinned to its corner. */
  artwork?: string;
  /** Red confirming button, for actions that delete something. */
  destructive?: boolean;
  onConfirm: () => void;
};

type UI = {
  /** Track whose action sheet is open. */
  actionsFor: string | null;
  /** When opened from inside a playlist: which one and at what position. */
  actionsCtx: { playlistId: string; index: number } | null;
  /** Track ids waiting for a playlist choice. */
  addToPlaylist: string[] | null;
  /** Open "Nueva lista" sheet, with the songs it should start with (empty: none). */
  newPlaylist: string[] | null;
  /** The "Importar de otra app" sheet is open. */
  importOpen: boolean;
  /** Track whose "Cambiar portada" sheet is open. */
  coverFor: string | null;
  /** Track whose "Dedicar canción" sheet is open. */
  dedicateFor: string | null;
  /** Track whose "Corregir datos (MusicBrainz)" sheet is open. */
  fixTagsFor: string | null;
  /** Track whose "Compartir" (enlace y QR) sheet is open. */
  shareFor: string | null;
  toast: string | null;
  /** Open confirmation dialog. */
  confirm: ConfirmRequest | null;
  askConfirm: (req: ConfirmRequest) => void;
  closeConfirm: () => void;
  openCover: (id: string | null) => void;
  openDedicate: (id: string | null) => void;
  openFixTags: (id: string | null) => void;
  openShare: (id: string | null) => void;
  openNewPlaylist: (ids?: string[]) => void;
  openImport: (open?: boolean) => void;
  openActions: (id: string, ctx?: { playlistId: string; index: number }) => void;
  close: () => void;
  pickPlaylist: (ids: string[]) => void;
  showToast: (msg: string) => void;
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const useUI = create<UI>()((set) => ({
  actionsFor: null,
  actionsCtx: null,
  addToPlaylist: null,
  newPlaylist: null,
  importOpen: false,
  coverFor: null,
  dedicateFor: null,
  fixTagsFor: null,
  shareFor: null,
  toast: null,
  confirm: null,
  askConfirm: (confirm) => set({ confirm }),
  closeConfirm: () => set({ confirm: null }),
  openCover: (coverFor) => set({ coverFor }),
  openDedicate: (dedicateFor) => set({ actionsFor: null, dedicateFor }),
  openFixTags: (fixTagsFor) => set({ actionsFor: null, fixTagsFor }),
  openShare: (shareFor) => set({ actionsFor: null, shareFor }),
  openNewPlaylist: (ids = []) => set({ actionsFor: null, addToPlaylist: null, newPlaylist: ids }),
  openImport: (importOpen = true) => set({ actionsFor: null, importOpen }),
  openActions: (id, ctx) => set({ actionsFor: id, actionsCtx: ctx ?? null }),
  close: () => set({ actionsFor: null, addToPlaylist: null, newPlaylist: null }),
  pickPlaylist: (ids) => set({ actionsFor: null, addToPlaylist: ids }),
  showToast: (toast) => {
    clearTimeout(toastTimer);
    set({ toast });
    toastTimer = setTimeout(() => set({ toast: null }), 2200);
  },
}));
