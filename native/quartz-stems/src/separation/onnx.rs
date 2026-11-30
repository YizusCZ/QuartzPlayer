//! Backend ONNX Runtime (`ort` 2.0, carga dinámica de `libonnxruntime`).
//!
//! * Android: `libonnxruntime.so` del AAR `com.microsoft.onnxruntime:
//!   onnxruntime-android` (o `-qnn`), cargado con `ORT_DYLIB_PATH` o desde
//!   `jniLibs`. Delegados: QNN (HTP/NPU Snapdragon) → NNAPI (fp16) → XNNPACK
//!   → CPU.
//! * Linux: TensorRT (fp16) → CUDA → OpenVINO → XNNPACK → CPU (MLAS ya usa
//!   AVX2/AVX-512/NEON en tiempo de ejecución).
//!
//! ONNX Runtime prueba los delegados en orden y asigna a cada uno los nodos
//! que soporta; lo que no, cae a CPU. Por eso conviene exportar con formas
//! **estáticas** (chunk fijo): NNAPI/QNN no aceptan dimensiones dinámicas.

use super::stft::{Spec, Stft};
use super::{SepError, Separator};
use crate::audio::{Stem, Stems, Stereo};
use ort::execution_providers::{
    CPUExecutionProvider, CUDAExecutionProvider, ExecutionProviderDispatch, NNAPIExecutionProvider,
    OpenVINOExecutionProvider, QNNExecutionProvider, TensorRTExecutionProvider, XNNPACKExecutionProvider,
};
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use rustfft::num_complex::Complex32;

#[derive(Clone, Debug)]
pub enum IoLayout {
    /// Dominio temporal puro (Demucs v2/v3-time, ConvTasNet):
    /// entrada `[1, 2, T]` → salida `[1, 4, 2, T]`.
    Waveform,
    /// Máscaras espectrales (Spleeter-4stems, Open-Unmix, MDX-Net):
    /// entrada magnitud `[1, 2, F, frames]` → salida `[1, 4, 2, F, frames]`
    /// (máscaras o magnitudes estimadas; se convierten a filtro de Wiener).
    Spectral { n_fft: usize, hop: usize, bins: usize },
    /// HTDemucs con la STFT fuera del grafo: entradas `mix [1,2,T]` y
    /// `spec [1,4,2048,frames]` (complejo como canales); salidas
    /// `freq [1,4,4,2048,frames]` y `time [1,4,2,T]`. Resultado = time + iSTFT(freq).
    HybridDemucs,
}

#[derive(Clone, Debug)]
pub struct OnnxOptions {
    pub layout: IoLayout,
    /// Orden de los stems en la salida del modelo.
    pub stem_order: [Stem; 4],
    pub chunk: usize,
    pub intra_threads: usize,
    /// Ruta de `libQnnHtp.so` (sólo Android con QNN).
    pub qnn_backend: Option<String>,
}

impl Default for OnnxOptions {
    fn default() -> Self {
        Self {
            layout: IoLayout::HybridDemucs,
            stem_order: [Stem::Drums, Stem::Bass, Stem::Other, Stem::Vocals],
            chunk: 343_980,
            // Dejar núcleos libres: el decodificador y la UI siguen vivos.
            intra_threads: std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(1, 4)).unwrap_or(2),
            qnn_backend: None,
        }
    }
}

fn providers(opts: &OnnxOptions) -> Vec<ExecutionProviderDispatch> {
    let mut v = Vec::new();
    if cfg!(target_os = "android") {
        if let Some(path) = &opts.qnn_backend {
            v.push(QNNExecutionProvider::default().with_backend_path(path).build());
        }
        v.push(NNAPIExecutionProvider::default().with_fp16(true).build());
    } else {
        v.push(TensorRTExecutionProvider::default().with_fp16(true).with_engine_cache(true).build());
        v.push(CUDAExecutionProvider::default().build());
        v.push(OpenVINOExecutionProvider::default().build());
    }
    v.push(XNNPACKExecutionProvider::default().build());
    v.push(CPUExecutionProvider::default().build());
    v
}

pub struct OnnxSeparator {
    session: Session,
    opts: OnnxOptions,
    stft: Option<Stft>,
}

fn err(e: impl std::fmt::Display) -> SepError {
    SepError::Backend(e.to_string())
}

impl OnnxSeparator {
    pub fn from_file(path: &str, opts: &OnnxOptions) -> Result<Self, SepError> {
        let session = Session::builder()
            .map_err(err)?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(err)?
            .with_intra_threads(opts.intra_threads)
            .map_err(err)?
            .with_execution_providers(providers(opts))
            .map_err(err)?
            .commit_from_file(path)
            .map_err(err)?;
        let stft = match opts.layout {
            IoLayout::Waveform => None,
            IoLayout::Spectral { n_fft, hop, .. } => Some(Stft::new(n_fft, hop, false)),
            IoLayout::HybridDemucs => Some(Stft::new(4096, 1024, true)),
        };
        let mut s = Self { session, opts: opts.clone(), stft };
        // Calentamiento: NNAPI/QNN/TensorRT compilan el grafo en la primera
        // llamada (de 1 a 20 s). Se hace al cargar, nunca a T − 25 s.
        let z = Stereo::zeros(s.opts.chunk);
        s.separate_chunk(&z)?;
        Ok(s)
    }

    fn place(&self, out: &mut Stems, k: usize, ch: usize, src: &[f32]) {
        let st = out.get_mut(self.opts.stem_order[k]);
        let dst = if ch == 0 { &mut st.l } else { &mut st.r };
        for (d, s) in dst.iter_mut().zip(src) {
            *d += *s;
        }
    }

    fn run_waveform(&mut self, mix: &Stereo) -> Result<Stems, SepError> {
        let t = mix.len();
        let mut input = Vec::with_capacity(2 * t);
        input.extend_from_slice(&mix.l);
        input.extend_from_slice(&mix.r);
        let x = Tensor::from_array(([1usize, 2, t], input)).map_err(err)?;
        let outputs = self.session.run(ort::inputs![x]).map_err(err)?;
        let (_, y) = outputs[0].try_extract_tensor::<f32>().map_err(err)?;
        let y = y.to_vec();
        drop(outputs);
        let mut out = Stems::zeros(t);
        for k in 0..4 {
            for ch in 0..2 {
                let o = (k * 2 + ch) * t;
                self.place(&mut out, k, ch, &y[o..o + t]);
            }
        }
        Ok(out)
    }

    fn run_spectral(&mut self, mix: &Stereo, bins_in: usize) -> Result<Stems, SepError> {
        let stft = self.stft.as_ref().unwrap();
        let specs = [stft.forward(&mix.l), stft.forward(&mix.r)];
        let (frames, bins) = (specs[0].frames, specs[0].bins);
        let f_in = bins_in.min(bins);
        // [1, 2, F, frames]
        let mut mag = vec![0f32; 2 * f_in * frames];
        for ch in 0..2 {
            for f in 0..f_in {
                for t in 0..frames {
                    mag[(ch * f_in + f) * frames + t] = specs[ch].at(t, f).norm();
                }
            }
        }
        let x = Tensor::from_array(([1usize, 2, f_in, frames], mag)).map_err(err)?;
        let outputs = self.session.run(ort::inputs![x]).map_err(err)?;
        let (_, y) = outputs[0].try_extract_tensor::<f32>().map_err(err)?;
        let y = y.to_vec();
        drop(outputs);
        let idx = |k: usize, ch: usize, f: usize, t: usize| (((k * 2 + ch) * f_in + f) * frames) + t;

        let mut out = Stems::zeros(mix.len());
        for ch in 0..2 {
            // Filtro de Wiener: ratio_k = est_k² / Σ est_j². Garantiza que las
            // 4 máscaras suman 1 (conservación de energía por bin).
            let mut stem_specs: Vec<Spec> = (0..4).map(|_| specs[ch].clone()).collect();
            for t in 0..frames {
                for f in 0..bins {
                    let fi = f.min(f_in - 1); // bins altos: se replica el último
                    let e: [f32; 4] = std::array::from_fn(|k| y[idx(k, ch, fi, t)].powi(2));
                    let sum = e.iter().sum::<f32>() + 1e-10;
                    let c: Complex32 = specs[ch].at(t, f);
                    for k in 0..4 {
                        *stem_specs[k].at_mut(t, f) = c * (e[k] / sum);
                    }
                }
            }
            for (k, s) in stem_specs.iter().enumerate() {
                let x = stft.inverse(s, mix.len());
                self.place(&mut out, k, ch, &x);
            }
        }
        Ok(out)
    }

    fn run_hybrid(&mut self, mix: &Stereo) -> Result<Stems, SepError> {
        // Réplica de `HTDemucs._spec` / `_ispec` (demucs 4.0).
        let stft = self.stft.as_ref().unwrap();
        let len = mix.len();
        let hl = 1024usize;
        let le = len.div_ceil(hl);
        let pad = hl / 2 * 3;
        let padded = |x: &[f32]| -> Vec<f32> {
            let total = pad + len + (pad + le * hl - len);
            (0..total)
                .map(|i| {
                    let j = i as isize - pad as isize;
                    let n = len as isize;
                    let k = if j < 0 { -j } else if j >= n { 2 * (n - 1) - j } else { j };
                    x[k.clamp(0, n - 1) as usize]
                })
                .collect()
        };
        let specs = [stft.forward(&padded(&mix.l)), stft.forward(&padded(&mix.r))];
        let fr = 2048usize; // se descarta el bin de Nyquist
        // Complejo como canales: [c0.re, c0.im, c1.re, c1.im] × F × T
        let mut z = vec![0f32; 4 * fr * le];
        for ch in 0..2 {
            for f in 0..fr {
                for t in 0..le {
                    let c = specs[ch].at(t + 2, f);
                    z[((2 * ch) * fr + f) * le + t] = c.re;
                    z[((2 * ch + 1) * fr + f) * le + t] = c.im;
                }
            }
        }
        let mut wav = Vec::with_capacity(2 * len);
        wav.extend_from_slice(&mix.l);
        wav.extend_from_slice(&mix.r);
        let x_t = Tensor::from_array(([1usize, 2, len], wav)).map_err(err)?;
        let x_f = Tensor::from_array(([1usize, 4, fr, le], z)).map_err(err)?;
        let outputs = self.session.run(ort::inputs![x_t, x_f]).map_err(err)?;
        let (_, yf) = outputs[0].try_extract_tensor::<f32>().map_err(err)?;
        let (_, yt) = outputs[1].try_extract_tensor::<f32>().map_err(err)?;
        let (yf, yt) = (yf.to_vec(), yt.to_vec());
        drop(outputs);

        let mut out = Stems::zeros(len);
        let bins = stft.bins();
        let frames = le + 4;
        for k in 0..4 {
            for ch in 0..2 {
                let mut s = Spec { frames, bins, data: vec![Complex32::new(0.0, 0.0); frames * bins] };
                for f in 0..fr {
                    for t in 0..le {
                        let re = yf[(((k * 4) + 2 * ch) * fr + f) * le + t];
                        let im = yf[(((k * 4) + 2 * ch + 1) * fr + f) * le + t];
                        *s.at_mut(t + 2, f) = Complex32::new(re, im);
                    }
                }
                let full = stft.inverse(&s, hl * le + 2 * pad);
                let freq = &full[pad..pad + len];
                let time = &yt[(k * 2 + ch) * len..(k * 2 + ch + 1) * len];
                let sum: Vec<f32> = freq.iter().zip(time).map(|(a, b)| a + b).collect();
                self.place(&mut out, k, ch, &sum);
            }
        }
        Ok(out)
    }
}

impl Separator for OnnxSeparator {
    fn chunk_len(&self) -> usize {
        self.opts.chunk
    }

    fn separate_chunk(&mut self, mix: &Stereo) -> Result<Stems, SepError> {
        match self.opts.layout.clone() {
            IoLayout::Waveform => self.run_waveform(mix),
            IoLayout::Spectral { bins, .. } => self.run_spectral(mix, bins),
            IoLayout::HybridDemucs => self.run_hybrid(mix),
        }
    }

    fn name(&self) -> &str {
        match self.opts.layout {
            IoLayout::Waveform => "onnx-waveform",
            IoLayout::Spectral { .. } => "onnx-spectral",
            IoLayout::HybridDemucs => "onnx-htdemucs",
        }
    }
}
