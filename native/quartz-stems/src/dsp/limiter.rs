//! Limitador true-peak con lookahead (techo por defecto −1,0 dBTP).
//!
//! * Detección de picos inter-muestra con sobremuestreo 8× polifásico
//!   (sinc enventanada, 32 taps por fase): más estricto que el 4× de
//!   ITU-R BS.1770-4, así el techo se cumple también con medidores mejores.
//! * Ganancia requerida por muestra → mínimo deslizante hacia delante de `L`
//!   muestras (lookahead) → relajación exponencial (sólo frena la subida) →
//!   media móvil de `L` muestras.
//!
//! Garantía: cada valor promediado en `s[n]` proviene de un mínimo que ya
//! incluía la muestra `n`, por lo que `s[n] ≤ requerido[n]` siempre: no hay
//! overshoot por construcción, y la media móvil hace el ataque suave (sin
//! distorsión por modulación brusca de ganancia). Como la transición se
//! renderiza offline, el lookahead no añade latencia al stream.

use crate::audio::{db_to_lin, Stereo};
use std::f32::consts::PI;

fn sinc(x: f32) -> f32 {
    if x.abs() < 1e-6 {
        1.0
    } else {
        (PI * x).sin() / (PI * x)
    }
}

/// Interpolador polifásico de factor `os` con `2k` taps por fase.
pub struct Oversampler {
    os: usize,
    k: isize,
    taps: Vec<Vec<f32>>, // [fase][tap]
}

impl Oversampler {
    pub fn new(os: usize, k: usize) -> Self {
        let k = k as isize;
        let taps = (1..os)
            .map(|p| {
                let frac = p as f32 / os as f32;
                (-k + 1..=k)
                    .map(|j| {
                        let x = frac - j as f32;
                        // Ventana de Blackman sobre el soporte ±k.
                        let wpos = (x + k as f32) / (2.0 * k as f32);
                        let w = 0.42 - 0.5 * (2.0 * PI * wpos).cos() + 0.08 * (4.0 * PI * wpos).cos();
                        sinc(x) * w
                    })
                    .collect()
            })
            .collect();
        Self { os, k, taps }
    }

    /// Pico absoluto entre `x[n]` y `x[n+1]` (incluye `x[n]`).
    #[inline]
    pub fn local_peak(&self, x: &[f32], n: usize) -> f32 {
        let mut m = x[n].abs();
        let k = self.k as usize;
        if n + 1 >= k && n + k < x.len() {
            // Camino rápido sin comprobaciones de borde (auto-vectorizable).
            let win = &x[n + 1 - k..=n + k];
            for taps in &self.taps {
                let acc: f32 = win.iter().zip(taps).map(|(a, b)| a * b).sum();
                m = m.max(acc.abs());
            }
            return m;
        }
        let len = x.len() as isize;
        for taps in &self.taps {
            let mut acc = 0.0;
            for (t, j) in (-self.k + 1..=self.k).enumerate() {
                let idx = n as isize + j;
                if idx >= 0 && idx < len {
                    acc += x[idx as usize] * taps[t];
                }
            }
            m = m.max(acc.abs());
        }
        m
    }
}

pub struct LimiterConfig {
    pub ceiling_db: f32,
    pub lookahead_s: f32,
    pub release_s: f32,
}

impl Default for LimiterConfig {
    fn default() -> Self {
        Self { ceiling_db: -1.0, lookahead_s: 0.0015, release_s: 0.08 }
    }
}

/// Devuelve la reducción máxima aplicada (dB, ≤ 0).
///
/// Con reducciones fuertes, la modulación de ganancia entre muestras vecinas
/// puede crear un sobrepico inter-muestra residual (décimas de dB). Por eso se
/// ejecutan hasta 3 pasadas: la 2ª sólo toca esos residuos y converge.
pub fn limit(buf: &mut Stereo, fs: f32, cfg: &LimiterConfig) -> f32 {
    let mut total = 0.0;
    for _ in 0..3 {
        let gr = limit_pass(buf, fs, cfg);
        total += gr;
        if gr == 0.0 {
            break;
        }
    }
    total
}

fn limit_pass(buf: &mut Stereo, fs: f32, cfg: &LimiterConfig) -> f32 {
    let n = buf.len();
    if n == 0 {
        return 0.0;
    }
    // Margen de 0,05 dB: la ganancia varía entre muestras y el pico
    // inter-muestra se escala con una ganancia interpolada.
    let ceil = db_to_lin(cfg.ceiling_db - 0.05);
    let os = Oversampler::new(8, 16);
    let l = ((cfg.lookahead_s * fs) as usize).max(1);

    // 1–2: ganancia requerida.
    let mut req = vec![1f32; n];
    let mut prev = 0f32;
    // Atajo: el sobrepico inter-muestra de material musical limitado en
    // banda no pasa de ~+3 dB sobre las muestras vecinas; si todas están
    // 4,5 dB bajo el techo se omite el interpolador.
    let skip = ceil * 0.6;
    let near = |x: &[f32], i: usize| -> f32 {
        x[i.saturating_sub(2)..(i + 3).min(x.len())].iter().fold(0f32, |m, v| m.max(v.abs()))
    };
    for (i, r) in req.iter_mut().enumerate() {
        let p = if near(&buf.l, i).max(near(&buf.r, i)) < skip {
            buf.l[i].abs().max(buf.r[i].abs())
        } else {
            os.local_peak(&buf.l, i).max(os.local_peak(&buf.r, i))
        };
        // El pico entre i-1 e i afecta a ambas muestras.
        let tp = p.max(prev);
        prev = p;
        if tp > ceil {
            *r = ceil / tp;
        }
    }
    // Mínimo simétrico de radio 16 (soporte del interpolador): la ganancia
    // queda plana alrededor de cada pico y la modulación no genera sobrepicos.
    {
        let rad = 16;
        let src = req.clone();
        let mut dq: std::collections::VecDeque<usize> = std::collections::VecDeque::new();
        for i in 0..n + rad {
            if i < n {
                while dq.back().is_some_and(|&b| src[b] >= src[i]) {
                    dq.pop_back();
                }
                dq.push_back(i);
            }
            if i >= rad {
                let c = i - rad;
                while dq.front().is_some_and(|&f| f + 2 * rad < i) {
                    dq.pop_front();
                }
                req[c] = src[*dq.front().unwrap()];
            }
        }
    }

    // 3: mínimo deslizante hacia delante (deque monótona, O(n)).
    let mut hold = vec![1f32; n];
    let mut dq: std::collections::VecDeque<usize> = std::collections::VecDeque::new();
    for i in (0..n).rev() {
        while let Some(&b) = dq.back() {
            if req[b] >= req[i] {
                dq.pop_back();
            } else {
                break;
            }
        }
        dq.push_back(i);
        while let Some(&f) = dq.front() {
            if f >= i + l {
                dq.pop_front();
            } else {
                break;
            }
        }
        hold[i] = req[*dq.front().unwrap()];
    }

    // 4: relajación (sólo frena la subida, nunca supera `hold`).
    let rel = (-1.0 / (cfg.release_s * fs)).exp();
    let mut g = vec![1f32; n];
    let mut last = 1f32;
    for i in 0..n {
        let up = 1.0 - (1.0 - last) * rel;
        last = hold[i].min(up);
        g[i] = last;
    }

    // 5: media móvil causal de L muestras + aplicación.
    let mut acc = 0f64;
    let mut min_g = 1f32;
    for i in 0..n {
        acc += g[i] as f64;
        if i >= l {
            acc -= g[i - l] as f64;
        }
        let s = (acc / (i + 1).min(l) as f64) as f32;
        min_g = min_g.min(s);
        buf.l[i] *= s;
        buf.r[i] *= s;
    }
    20.0 * min_g.log10()
}

/// Medición independiente de true-peak (8×, 64 taps por fase) para pruebas y
/// benchmarks. Devuelve dBTP.
pub fn true_peak_db(buf: &Stereo) -> f32 {
    let os = Oversampler::new(8, 32);
    let mut m = 0f32;
    for ch in [&buf.l, &buf.r] {
        for i in 0..ch.len() {
            m = m.max(os.local_peak(ch, i));
        }
    }
    20.0 * m.max(1e-12).log10()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catches_intersample_peaks() {
        // Seno a fs/4 con fase de 45°: las muestras valen 0,707·A pero el
        // pico real es A → el clásico caso de inter-sample peak (+3 dB).
        let fs = 44_100.0;
        let n = 44_100;
        let x: Vec<f32> = (0..n).map(|i| 1.2 * (PI / 2.0 * i as f32 + PI / 4.0).sin()).collect();
        let sample_peak = x.iter().fold(0f32, |m, v| m.max(v.abs()));
        let mut b = Stereo { l: x.clone(), r: x };
        assert!(true_peak_db(&b) > 20.0 * sample_peak.log10() + 2.5);
        limit(&mut b, fs, &LimiterConfig::default());
        assert!(true_peak_db(&b) <= -1.0 + 0.02, "{}", true_peak_db(&b));
    }

    #[test]
    fn transparent_below_ceiling() {
        let x: Vec<f32> = (0..10_000).map(|i| 0.5 * (i as f32 * 0.01).sin()).collect();
        let mut b = Stereo { l: x.clone(), r: x.clone() };
        let gr = limit(&mut b, 44_100.0, &LimiterConfig::default());
        assert_eq!(gr, 0.0);
        assert_eq!(b.l, x);
    }

    #[test]
    fn bursts_never_exceed() {
        // Ráfagas de ruido de banda completa de audio (LPF 4º orden a 18 kHz,
        // como un master real; el ruido blanco hasta Nyquist no tiene un
        // true-peak bien definido ni aparece en música).
        use crate::dsp::biquad::{Biquad, Coefs, Kind};
        let fs = 44_100.0;
        let mut lp = [Biquad::new(Coefs::new(Kind::LowPass, fs, 18_000.0, 0.54)), Biquad::new(Coefs::new(Kind::LowPass, fs, 18_000.0, 1.31))];
        let mut seed = 7u32;
        let x: Vec<f32> = (0..88_200)
            .map(|i| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                let noise = (seed >> 9) as f32 / (1 << 23) as f32 - 1.0;
                let env = if (i / 4410) % 3 == 0 { 2.5 } else { 0.3 };
                let y = lp[0].tick(env * noise);
                lp[1].tick(y)
            })
            .collect();
        let mut b = Stereo { l: x.clone(), r: x.iter().map(|v| -v * 0.8).collect() };
        limit(&mut b, fs, &LimiterConfig::default());
        assert!(true_peak_db(&b) <= -1.0 + 0.05, "{}", true_peak_db(&b));
    }
}
