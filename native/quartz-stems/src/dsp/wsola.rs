//! WSOLA (Waveform Similarity Overlap-Add) con tasa variable.
//!
//! Se eligió WSOLA en vez de phase vocoder porque: (a) el material a estirar
//! son ±8 % como máximo, donde WSOLA es casi transparente; (b) conserva los
//! transitorios de batería (un vocoder sin "phase locking" los emborrona);
//! (c) no necesita FFT y cuesta ~0,1 s por 15 s de audio en un núcleo.
//!
//! Clave para stems: la **trayectoria** de granos se calcula una sola vez sobre
//! la mezcla de B y se aplica idéntica a los 4 stems. Si cada stem se
//! estirara por separado elegiría desplazamientos distintos y, al sumarlos,
//! aparecerían cancelaciones de fase (efecto "flanger").

use crate::audio::Stereo;

pub const N: usize = 1024; // grano: 23 ms a 44,1 kHz
pub const HS: usize = N / 2; // salto de síntesis (50 % de solape)
pub const TOL: usize = 256; // búsqueda ±5,8 ms

#[derive(Clone, Debug)]
pub struct WarpPath {
    /// (inicio en salida, inicio en entrada) de cada grano.
    pub grains: Vec<(usize, usize)>,
    pub out_len: usize,
}

impl WarpPath {
    /// Posición de la entrada que corresponde al final de la salida: de aquí
    /// debe continuar la reproducción normal de B tras la transición.
    pub fn input_pos_at_end(&self) -> usize {
        match self.grains.last() {
            Some(&(o, i)) => (i as i64 + self.out_len as i64 - o as i64).max(0) as usize,
            None => self.out_len,
        }
    }

    pub fn identity(len: usize) -> Self {
        let grains = (0..len.div_ceil(HS)).map(|k| (k * HS, k * HS)).collect();
        Self { grains, out_len: len }
    }
}

fn hann(n: usize) -> Vec<f32> {
    // Hann periódica: con 50 % de solape suma exactamente 1.
    (0..n)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / n as f32).cos())
        .collect()
}

/// Calcula la trayectoria. `rate(o)` = muestras de entrada consumidas por
/// muestra de salida en la posición de salida `o` (>1 acelera, <1 frena).
pub fn plan(mid: &[f32], out_len: usize, rate: impl Fn(usize) -> f32) -> WarpPath {
    let mut grains = Vec::with_capacity(out_len / HS + 2);
    let mut nominal = 0.0f64;
    let mut prev_in: Option<usize> = None;
    let mut o = 0usize;
    while o < out_len {
        let target = nominal.round() as usize;
        let chosen = match prev_in {
            None => target,
            Some(p) => {
                // Continuación natural del grano anterior.
                let nat = p + HS;
                if nat + N > mid.len() {
                    break;
                }
                let lo = target.saturating_sub(TOL);
                let hi = (target + TOL).min(mid.len().saturating_sub(N));
                if lo > hi {
                    break;
                }
                let refr = &mid[nat..nat + N - HS];
                let mut best = (f32::MIN, target.min(hi));
                // Paso de 2 muestras + región de solape: 4× más barato y el
                // error de ±1 muestra es inaudible a estas frecuencias.
                let mut c = lo;
                while c <= hi {
                    let cand = &mid[c..c + N - HS];
                    // Correlación normalizada: por Cauchy-Schwarz la
                    // continuación natural (si está en rango) es el máximo
                    // exacto → a tasa 1 WSOLA es transparente.
                    let (mut xy, mut yy) = (0.0f32, 1e-9f32);
                    for (a, b) in refr.iter().zip(cand).step_by(2) {
                        xy += a * b;
                        yy += b * b;
                    }
                    let score = xy / yy.sqrt();
                    if score > best.0 {
                        best = (score, c);
                    }
                    c += 2;
                }
                best.1
            }
        };
        if chosen + N > mid.len() {
            break;
        }
        grains.push((o, chosen));
        prev_in = Some(chosen);
        nominal += rate(o) as f64 * HS as f64;
        o += HS;
    }
    WarpPath { grains, out_len }
}

/// Aplica la trayectoria a un buffer estéreo (cualquier stem).
pub fn apply(path: &WarpPath, x: &Stereo) -> Stereo {
    let w = hann(N);
    let mut out = Stereo::zeros(path.out_len + N);
    let mut wsum = vec![0f32; path.out_len + N];
    for &(o, i) in &path.grains {
        if i + N > x.len() || o + N > out.len() {
            break;
        }
        for k in 0..N {
            out.l[o + k] += w[k] * x.l[i + k];
            out.r[o + k] += w[k] * x.r[i + k];
            wsum[o + k] += w[k];
        }
    }
    // Normalización: sólo afecta al primer medio grano (donde la suma < 1).
    for k in 0..path.out_len {
        let g = 1.0 / wsum[k].max(1e-3);
        out.l[k] *= g;
        out.r[k] *= g;
    }
    out.l.truncate(path.out_len);
    out.r.truncate(path.out_len);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unity_rate_is_transparent() {
        let fs = 44_100.0;
        let x: Vec<f32> = (0..44_100)
            .map(|i| (2.0 * std::f32::consts::PI * 220.0 * i as f32 / fs).sin())
            .collect();
        let st = Stereo { l: x.clone(), r: x.clone() };
        let p = plan(&x, 40_000, |_| 1.0);
        let y = apply(&p, &st);
        let err = y.l[N..39_000].iter().zip(&x[N..39_000]).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
        assert!(err < 1e-3, "error {err}");
        assert!((p.input_pos_at_end() as i64 - 40_000).abs() <= 2);
    }

    #[test]
    fn stretches_tempo() {
        // Un clic cada 0,5 s (120 BPM) estirado a 0,95 → clics cada 0,526 s.
        let fs = 44_100usize;
        let mut x = vec![0f32; fs * 10];
        for b in 0..20 {
            for k in 0..200 {
                x[b * fs / 2 + k] = (1.0 - k as f32 / 200.0) * if k % 2 == 0 { 1.0 } else { -1.0 };
            }
        }
        let st = Stereo { l: x.clone(), r: x.clone() };
        let p = plan(&x, fs * 8, |_| 0.95);
        let y = apply(&p, &st);
        // Picos de energía por ventanas de 10 ms.
        let hop = fs / 100;
        let e: Vec<f32> = y.l.chunks(hop).map(|c| c.iter().map(|v| v * v).sum()).collect();
        let peaks: Vec<usize> = (1..e.len() - 1).filter(|&i| e[i] > 1.0 && e[i] >= e[i - 1] && e[i] > e[i + 1]).collect();
        let intervals: Vec<f32> = peaks.windows(2).map(|w| (w[1] - w[0]) as f32 / 100.0).collect();
        let mean = intervals.iter().sum::<f32>() / intervals.len() as f32;
        assert!((mean - 0.5 / 0.95).abs() < 0.01, "intervalo medio {mean}");
        assert!((p.input_pos_at_end() as f32 - 0.95 * (fs * 8) as f32).abs() < 600.0);
    }
}
