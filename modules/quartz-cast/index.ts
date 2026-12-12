import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export type UpnpHit = { location: string; server: string; usn: string };
export type CastRoute = { id: string; name: string; description: string };
export type CastState = { state: 'connecting' | 'connected' | 'disconnected' | 'suspended' | 'failed'; name?: string };
export type RemoteStatus = {
  position: number;
  duration: number;
  playing: boolean;
  buffering: boolean;
  ended: boolean;
  error: boolean;
};
export type CastLoad = {
  url: string;
  mime: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string;
  position: number;
  autoplay: boolean;
  live: boolean;
};

type Native = {
  takeSharedText(): string | null;
  discoverUpnp(timeoutMs: number): Promise<UpnpHit[]>;
  serve(uri: string, mime: string): string | null;
  stopServer(): void;
  localIp(): string | null;
  castStart(): Promise<boolean>;
  castStopDiscovery(): Promise<void>;
  castDevices(): Promise<CastRoute[]>;
  castConnect(id: string): Promise<boolean>;
  castDisconnect(): Promise<void>;
  castLoad(opts: CastLoad): Promise<boolean>;
  castPlay(): Promise<void>;
  castPause(): Promise<void>;
  castSeek(sec: number): Promise<void>;
  castSetVolume(v: number): Promise<void>;
  addListener(event: 'onSharedText', cb: (e: { text: string }) => void): EventSubscription;
  addListener(event: 'onCastDevices', cb: (e: { devices: CastRoute[] }) => void): EventSubscription;
  addListener(event: 'onCastState', cb: (e: CastState) => void): EventSubscription;
  addListener(event: 'onCastStatus', cb: (e: RemoteStatus) => void): EventSubscription;
};

/** Android (modules/quartz-cast); null en builds anteriores o en otras plataformas. */
export const QuartzCast = requireOptionalNativeModule<Native>('QuartzCast');
