//! STFT / iSTFT fuera del grafo ONNX.
//!
//! Los delegados móviles (NNAPI, QNN) no soportan los operadores `STFT` /
//! complejos de ONNX; por eso todo modelo espectral se exporta con la STFT
//! fuera y aquí se reproduce la convención de `torch.stft(center=True,
//! pad_mode="reflect", window=hann periódica)`.

use rustfft::num_complex::Complex32;
use rustfft::{Fft, FftPlanner};
use std::sync::Arc;

pub struct Stft {
    pub n_fft: usize,
    pub hop: usize,
    window: Vec<f32>,
    fwd: Arc<dyn Fft<f32>>,
    inv: Arc<dyn Fft<f32>>,
    /// `normalized=True` de PyTorch: escala 1/√n_fft (y √n_fft al invertir).
    pub normalized: bool,
}

/// Espectrograma de un canal: `frames × bins` (bins = n_fft/2 + 1).
#[derive(Clone)]
pub struct Spec {
    pub frames: usize,
    pub bins: usize,
    pub data: Vec<Complex32>,
}

impl Spec {
    pub fn at(&self, t: usize, f: usize) -> Complex32 {
        self.data[t * self.bins + f]
    }
    pub fn at_mut(&mut self, t: usize, f: usize) -> &mut Complex32 {
        &mut self.data[t * self.bins + f]
    }
}

fn reflect(x: &[f32], i: isize) -> f32 {
    let n = x.len() as isize;
    if n == 1 {
        return x[0];
    }
    let period = 2 * (n - 1);
    let mut k = i.rem_euclid(period);
    if k >= n {
        k = period - k;
    }
    x[k as usize]
}

impl Stft {
    pub fn new(n_fft: usize, hop: usize, normalized: bool) -> Self {
        let mut p = FftPlanner::new();
        let window = (0..n_fft)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / n_fft as f32).cos())
            .collect();
        Self { n_fft, hop, window, fwd: p.plan_fft_forward(n_fft), inv: p.plan_fft_inverse(n_fft), normalized }
    }

    pub fn bins(&self) -> usize {
        self.n_fft / 2 + 1
    }

    /// `center=True`: relleno reflejado de n_fft/2 a cada lado.
    pub fn forward(&self, x: &[f32]) -> Spec {
        let half = (self.n_fft / 2) as isize;
        let frames = 1 + x.len() / self.hop;
        let bins = self.bins();
        let scale = if self.normalized { 1.0 / (self.n_fft as f32).sqrt() } else { 1.0 };
        let mut data = Vec::with_capacity(frames * bins);
        let mut buf = vec![Complex32::new(0.0, 0.0); self.n_fft];
        for t in 0..frames {
            let start = (t * self.hop) as isize - half;
            for (k, b) in buf.iter_mut().enumerate() {
                *b = Complex32::new(reflect(x, start + k as isize) * self.window[k], 0.0);
            }
            self.fwd.process(&mut buf);
            data.extend(buf[..bins].iter().map(|c| c * scale));
        }
        Spec { frames, bins, data }
    }

    /// Inversa con normalización por suma de ventanas² (como `torch.istft`).
    pub fn inverse(&self, s: &Spec, length: usize) -> Vec<f32> {
        let half = self.n_fft / 2;
        let total = self.hop * (s.frames - 1) + self.n_fft;
        let mut out = vec![0f32; total];
        let mut wsum = vec![0f32; total];
        let scale = if self.normalized { (self.n_fft as f32).sqrt() } else { 1.0 } / self.n_fft as f32;
        let mut buf = vec![Complex32::new(0.0, 0.0); self.n_fft];
        for t in 0..s.frames {
            for f in 0..s.bins {
                buf[f] = s.at(t, f);
            }
            // Simetría hermítica para obtener una señal real.
            for f in 1..self.n_fft - s.bins + 1 {
                buf[self.n_fft - f] = s.at(t, f).conj();
            }
            self.inv.process(&mut buf);
            let o = t * self.hop;
            for k in 0..self.n_fft {
                out[o + k] += buf[k].re * scale * self.window[k];
                wsum[o + k] += self.window[k] * self.window[k];
            }
        }
        (0..length)
            .map(|i| {
                let j = i + half;
                if j < total && wsum[j] > 1e-8 {
                    out[j] / wsum[j]
                } else {
                    0.0
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn perfect_reconstruction() {
        let x: Vec<f32> = (0..20_000).map(|i| ((i as f32) * 0.031).sin() + 0.3 * ((i as f32) * 0.47).cos()).collect();
        for normalized in [false, true] {
            let st = Stft::new(4096, 1024, normalized);
            let y = st.inverse(&st.forward(&x), x.len());
            let err = x.iter().zip(&y).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
            assert!(err < 1e-4, "error {err}");
        }
    }
}
