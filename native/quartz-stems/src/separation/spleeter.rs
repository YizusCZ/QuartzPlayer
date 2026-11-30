//! Spleeter 4stems (Deezer) exportado a ONNX: una U-Net por stem.
//!
//! Contrato de los grafos (Best-Practice/spleeter-4stems-onnx, fp16):
//! * entrada `x`: magnitud `[2, splits, 512, 1024]` = [canal, split, frame, bin]
//! * salida  `y`: magnitud estimada del stem con la misma forma
//! * STFT n_fft 4096, hop 1024, Hann periódica, 44,1 kHz estéreo; la red sólo
//!   ve los primeros 1024 de 2049 bins.
//!
//! Optimizaciones para el teléfono:
//! * **Señal completa en un lote**: toda la ventana (A + B, ~34 s) va en una
//!   sola llamada por modelo con `splits` = ⌈frames/512⌉, sin solapes. Antes
//!   eran 5 chunks con 25 % de solape × 4 modelos = 20 llamadas.
//! * **3 redes en vez de 4**: `other` se estima como el resto de la magnitud
//!   (`max(|X| − Σ e_k, 0)`); sólo sirve para repartir la máscara y el
//!   residuo exacto vuelve a `other` de todos modos.
//! * Sin arena de memoria ni hilos en espera activa: tras cada llamada ORT
//!   devuelve la memoria de activaciones y no quema batería entre llamadas.
//!
//! Máscara (la de Spleeter): `m_k = (e_k² + ε/4) / (Σ e_j² + ε)`; los bins
//! ≥ 1024 reciben la media por frame de la máscara.

use super::stft::{Spec, Stft};
use super::{SepError, Separator};
use crate::audio::{Stem, Stems, Stereo};
use ort::execution_providers::{CPUExecutionProvider, ExecutionProviderDispatch, NNAPIExecutionProvider};
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use std::path::Path;
use std::sync::Once;

pub const FRAMES: usize = 512;
pub const BINS_NET: usize = 1024;
const N_FFT: usize = 4096;
const HOP: usize = 1024;
const EPS: f32 = 1e-10;
/// Redes que se ejecutan; `other` sale del resto.
pub const FILES: [(&str, Stem); 3] = [
    ("vocals.fp16.onnx", Stem::Vocals),
    ("drums.fp16.onnx", Stem::Drums),
    ("bass.fp16.onnx", Stem::Bass),
];
/// Los 4 archivos que publica el repositorio (el de `other` no se usa).
pub const ALL_FILES: [&str; 4] = ["vocals.fp16.onnx", "drums.fp16.onnx", "bass.fp16.onnx", "other.fp16.onnx"];

fn err(e: impl std::fmt::Display) -> SepError {
    SepError::Backend(e.to_string())
}

static INIT: Once = Once::new();

/// Carga `libonnxruntime` (feature `load-dynamic`). En Android basta el nombre
/// de la biblioteca: el linker la busca en el directorio de libs del APK.
pub fn init_runtime(dylib: &str) {
    INIT.call_once(|| {
        let _ = ort::init_from(dylib).with_name("quartz-stems").commit();
    });
}

pub struct SpleeterOptions {
    pub threads: usize,
    pub nnapi: bool,
}

impl Default for SpleeterOptions {
    fn default() -> Self {
        Self {
            threads: std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(1, 4)).unwrap_or(2),
            nnapi: false,
        }
    }
}

pub struct SpleeterSeparator {
    sessions: Vec<(Session, Stem)>,
    stft: Stft,
}

impl SpleeterSeparator {
    pub fn from_dir(dir: &Path, opts: &SpleeterOptions) -> Result<Self, SepError> {
        let mut eps: Vec<ExecutionProviderDispatch> = Vec::new();
        if opts.nnapi {
            eps.push(NNAPIExecutionProvider::default().with_fp16(true).build());
        }
        eps.push(CPUExecutionProvider::default().with_arena_allocator(false).build());
        let mut sessions = Vec::new();
        for (file, stem) in FILES {
            let s = Session::builder()
                .map_err(err)?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(err)?
                .with_intra_threads(opts.threads)
                .map_err(err)?
                .with_intra_op_spinning(false)
                .map_err(err)?
                .with_memory_pattern(false)
                .map_err(err)?
                .with_execution_providers(eps.clone())
                .map_err(err)?
                .commit_from_file(dir.join(file))
                .map_err(err)?;
            sessions.push((s, stem));
        }
        Ok(Self { sessions, stft: Stft::new(N_FFT, HOP, false) })
    }
}

impl Separator for SpleeterSeparator {
    fn chunk_len(&self) -> usize {
        usize::MAX
    }

    fn whole_signal(&self) -> bool {
        true
    }

    fn separate_chunk(&mut self, mix: &Stereo) -> Result<Stems, SepError> {
        let specs = [self.stft.forward(&mix.l), self.stft.forward(&mix.r)];
        let frames = specs[0].frames;
        let bins = specs[0].bins;
        let splits = frames.div_ceil(FRAMES);
        let tf = splits * FRAMES; // frames con relleno
        let shape = [2usize, splits, FRAMES, BINS_NET];

        // Magnitud [2, splits, 512, 1024]; los splits son frames consecutivos.
        let mut mag = vec![0f32; 2 * tf * BINS_NET];
        for (ch, sp) in specs.iter().enumerate() {
            for t in 0..frames {
                let row = &mut mag[(ch * tf + t) * BINS_NET..(ch * tf + t + 1) * BINS_NET];
                for (f, m) in row.iter_mut().enumerate() {
                    *m = sp.at(t, f).norm();
                }
            }
        }

        let mut est: Vec<(Stem, Vec<f32>)> = Vec::with_capacity(3);
        for (sess, stem) in self.sessions.iter_mut() {
            let x = Tensor::from_array((shape, mag.clone())).map_err(err)?;
            let out = sess.run(ort::inputs![x]).map_err(err)?;
            let (_, y) = out[0].try_extract_tensor::<f32>().map_err(err)?;
            if y.len() != mag.len() {
                return Err(SepError::Backend(format!("salida {} != {}", y.len(), mag.len())));
            }
            est.push((*stem, y.to_vec()));
        }
        // `other` = lo que la magnitud no explica con los otros tres.
        let other: Vec<f32> = (0..mag.len())
            .map(|i| (mag[i] - est.iter().map(|(_, e)| e[i]).sum::<f32>()).max(0.0))
            .collect();
        drop(mag);
        est.push((Stem::Other, other));

        // Máscaras y reconstrucción, un stem a la vez para no duplicar
        // espectrogramas (cada uno pesa ~24 MB por canal con 34 s).
        let mut out = Stems::zeros(mix.len());
        let mut buf = Spec { frames, bins, data: Vec::new() };
        for (ch, sp) in specs.iter().enumerate() {
            for (k, (stem, _)) in est.iter().enumerate() {
                buf.data.clear();
                buf.data.extend_from_slice(&sp.data);
                for t in 0..frames {
                    let base = (ch * tf + t) * BINS_NET;
                    let mut mean = 0f32;
                    for f in 0..BINS_NET {
                        let i = base + f;
                        let mut total = EPS;
                        for (_, e) in est.iter() {
                            total += e[i] * e[i];
                        }
                        let ek = est[k].1[i];
                        let m = (ek * ek + EPS / 4.0) / total;
                        mean += m;
                        *buf.at_mut(t, f) *= m;
                    }
                    mean /= BINS_NET as f32;
                    for f in BINS_NET..bins {
                        *buf.at_mut(t, f) *= mean;
                    }
                }
                let y = self.stft.inverse(&buf, mix.len());
                let dst = out.get_mut(*stem);
                if ch == 0 {
                    dst.l = y;
                } else {
                    dst.r = y;
                }
            }
        }
        Ok(out)
    }

    fn name(&self) -> &str {
        "spleeter-4stems"
    }
}
