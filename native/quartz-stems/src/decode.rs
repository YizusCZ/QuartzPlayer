//! Extracción de ventanas PCM (Linux / escritorio) con Symphonia + Rubato.
//!
//! Se abre un **decodificador independiente** del que usa el stream activo:
//! leer la cola de A no mueve la posición de reproducción ni compite por el
//! mismo `FormatReader`. El seek es `Accurate` y se descartan las muestras
//! previas a `required_ts`, de modo que el frame 0 de la ventana coincide
//! exactamente con `T_end − 15 s` del reproductor (requisito del empalme).

use crate::audio::Stereo;
use crate::engine::PcmSource;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::RwLock;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

/// Decodifica `[start_s, start_s + len_s)` de `path` a estéreo `sr_out`.
pub fn read_window(path: &std::path::Path, start_s: f32, len_s: f32, sr_out: u32) -> Result<Stereo, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| e.to_string())?;
    let mut format = probed.format;
    let track = format.default_track().ok_or("sin pista de audio")?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let sr_in = params.sample_rate.ok_or("sample rate desconocido")?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(|e| e.to_string())?;

    let mut skip: u64 = 0;
    if start_s > 0.0 {
        let seeked = format
            .seek(SeekMode::Accurate, SeekTo::Time { time: Time::from(start_s as f64), track_id: Some(track_id) })
            .map_err(|e| e.to_string())?;
        skip = seeked.required_ts.saturating_sub(seeked.actual_ts);
    }

    let want_in = (len_s as f64 * sr_in as f64).ceil() as usize;
    let mut l = Vec::with_capacity(want_in);
    let mut r = Vec::with_capacity(want_in);
    let mut sbuf: Option<SampleBuffer<f32>> = None;
    while l.len() < want_in {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.to_string()),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymError::DecodeError(_)) => continue, // paquete corrupto: se salta
            Err(e) => return Err(e.to_string()),
        };
        let spec = *decoded.spec();
        let ch = spec.channels.count();
        let sb = sbuf.get_or_insert_with(|| SampleBuffer::new(decoded.capacity() as u64, spec));
        if sb.capacity() < decoded.capacity() * ch {
            *sb = SampleBuffer::new(decoded.capacity() as u64, spec);
        }
        sb.copy_interleaved_ref(decoded);
        for frame in sb.samples().chunks_exact(ch) {
            if skip > 0 {
                skip -= 1;
                continue;
            }
            let (a, b) = if ch == 1 { (frame[0], frame[0]) } else { (frame[0], frame[1]) };
            l.push(a);
            r.push(b);
        }
    }
    l.truncate(want_in);
    r.truncate(want_in);
    if sr_in == sr_out {
        return Ok(Stereo { l, r });
    }
    resample(Stereo { l, r }, sr_in, sr_out)
}

pub use crate::resample::resample;

/// `PcmSource` respaldado por archivos locales (id → ruta).
#[derive(Default)]
pub struct FileSource {
    pub paths: RwLock<HashMap<u64, PathBuf>>,
}

impl PcmSource for FileSource {
    fn read(&self, id: u64, start_s: f32, len_s: f32, sr: u32) -> Result<Stereo, String> {
        let path = self.paths.read().map_err(|e| e.to_string())?.get(&id).cloned().ok_or("pista desconocida")?;
        read_window(&path, start_s, len_s, sr)
    }
}
