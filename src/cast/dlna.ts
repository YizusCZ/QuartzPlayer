/**
 * Control de renderizadores DLNA/UPnP (televisores, altavoces, receptores) por SOAP.
 * El descubrimiento SSDP lo hace el módulo nativo; aquí se lee la descripción del
 * dispositivo y se le manda qué reproducir con AVTransport y RenderingControl.
 */
import type { UpnpHit } from '../../modules/quartz-cast';

export type DlnaDevice = {
  id: string;
  name: string;
  model: string;
  avTransport: string;
  rendering?: string;
};

const AVT = 'urn:schemas-upnp-org:service:AVTransport:1';
const RC = 'urn:schemas-upnp-org:service:RenderingControl:1';

const tag = (xml: string, name: string) =>
  new RegExp(`<(?:\\w+:)?${name}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i').exec(xml)?.[1]?.trim();

const unescape = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

async function withTimeout(url: string, init: RequestInit = {}, ms = 4000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

/** Lee la descripción del dispositivo; null si no es un renderizador con AVTransport. */
export async function describe(hit: UpnpHit): Promise<DlnaDevice | null> {
  try {
    const res = await withTimeout(hit.location);
    if (!res.ok) return null;
    const xml = await res.text();
    const base = tag(xml, 'URLBase') || hit.location;
    const services = xml.match(/<(?:\w+:)?service>[\s\S]*?<\/(?:\w+:)?service>/gi) ?? [];
    let avTransport: string | undefined;
    let rendering: string | undefined;
    for (const sv of services) {
      const type = tag(sv, 'serviceType') ?? '';
      const control = tag(sv, 'controlURL');
      if (!control) continue;
      const abs = new URL(control, base).toString();
      if (type.includes('AVTransport')) avTransport = abs;
      else if (type.includes('RenderingControl')) rendering = abs;
    }
    if (!avTransport) return null;
    return {
      id: tag(xml, 'UDN') ?? hit.usn ?? hit.location,
      name: unescape(tag(xml, 'friendlyName') ?? 'Dispositivo DLNA'),
      model: unescape([tag(xml, 'manufacturer'), tag(xml, 'modelName')].filter(Boolean).join(' ')),
      avTransport,
      rendering,
    };
  } catch {
    return null;
  }
}

async function soap(url: string, service: string, action: string, args: Record<string, string | number>) {
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${service}">` +
    Object.entries(args)
      .map(([k, v]) => `<${k}>${escape(String(v))}</${k}>`)
      .join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const res = await withTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${service}#${action}"` },
      body,
    },
    6000,
  );
  const text = await res.text();
  if (!res.ok) throw new Error(tag(text, 'errorDescription') ?? `${action}: HTTP ${res.status}`);
  return text;
}

const hms = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const p = (n: number) => n.toString().padStart(2, '0');
  return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
};

const seconds = (v?: string) => {
  if (!v || v === 'NOT_IMPLEMENTED') return 0;
  const [h, m, s] = v.split(':').map(Number);
  return (h || 0) * 3600 + (m || 0) * 60 + (s || 0);
};

function didl(o: { url: string; mime: string; title: string; artist: string; album: string; artwork?: string }) {
  const res =
    `<res protocolInfo="http-get:*:${o.mime}:DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000">` +
    `${escape(o.url)}</res>`;
  return (
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    '<item id="0" parentID="-1" restricted="1">' +
    `<dc:title>${escape(o.title)}</dc:title>` +
    `<upnp:artist>${escape(o.artist)}</upnp:artist>` +
    `<upnp:album>${escape(o.album)}</upnp:album>` +
    (o.artwork ? `<upnp:albumArtURI>${escape(o.artwork)}</upnp:albumArtURI>` : '') +
    '<upnp:class>object.item.audioItem.musicTrack</upnp:class>' +
    res +
    '</item></DIDL-Lite>'
  );
}

export const Dlna = {
  async load(
    d: DlnaDevice,
    o: { url: string; mime: string; title: string; artist: string; album: string; artwork?: string },
  ) {
    await soap(d.avTransport, AVT, 'Stop', { InstanceID: 0 }).catch(() => undefined);
    await soap(d.avTransport, AVT, 'SetAVTransportURI', {
      InstanceID: 0,
      CurrentURI: o.url,
      CurrentURIMetaData: didl(o),
    });
  },
  play: (d: DlnaDevice) => soap(d.avTransport, AVT, 'Play', { InstanceID: 0, Speed: 1 }),
  pause: (d: DlnaDevice) => soap(d.avTransport, AVT, 'Pause', { InstanceID: 0 }),
  stop: (d: DlnaDevice) => soap(d.avTransport, AVT, 'Stop', { InstanceID: 0 }),
  seek: (d: DlnaDevice, sec: number) =>
    soap(d.avTransport, AVT, 'Seek', { InstanceID: 0, Unit: 'REL_TIME', Target: hms(sec) }),
  setVolume: (d: DlnaDevice, v: number) =>
    d.rendering
      ? soap(d.rendering, RC, 'SetVolume', {
          InstanceID: 0,
          Channel: 'Master',
          DesiredVolume: Math.round(Math.max(0, Math.min(1, v)) * 100),
        })
      : Promise.resolve(''),
  async status(d: DlnaDevice): Promise<{ state: string; position: number; duration: number }> {
    const [pos, info] = await Promise.all([
      soap(d.avTransport, AVT, 'GetPositionInfo', { InstanceID: 0 }),
      soap(d.avTransport, AVT, 'GetTransportInfo', { InstanceID: 0 }),
    ]);
    return {
      state: tag(info, 'CurrentTransportState') ?? 'UNKNOWN',
      position: seconds(tag(pos, 'RelTime')),
      duration: seconds(tag(pos, 'TrackDuration')),
    };
  },
};
