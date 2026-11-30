//! Estimación de BPM, fase y downbeats sobre el stem `drums`.
//!
//! 1. Función de novedad (onset strength) a 100 fps en dos bandas: graves
//!    (<150 Hz, bombo) y agudos (>1,5 kHz, caja/hi-hats). Log-compresión,
//!    derivada y rectificación de media onda.
//! 2. Tempo: autocorrelación de la novedad en el rango 70–180 BPM, reforzada
//!    con los armónicos (2·lag, 4·lag) y ponderada con un prior log-gaussiano
//!    centrado en 120 BPM (evita errores de octava). Interpolación parabólica
//!    del pico → resolución sub-frame (±0,2 BPM).
//! 3. Fase: peine de impulsos con el periodo estimado; se elige el
//!    desplazamiento que maximiza la energía de onsets que cae sobre el peine.
//! 4. Downbeat: de las 4 fases posibles del compás 4/4 se elige la que acumula
//!    más energía de bombo.
//!
//! Trabajar sobre el stem de batería (y no sobre la mezcla) es lo que hace
//! fiable un método tan barato: no hay voces ni pads que generen onsets falsos.

use super::biquad::{Biquad, Coefs, Kind};

pub const FPS: f32 = 100.0;

#[derive(Clone, Debug)]
pub struct BeatGrid {
    pub bpm: f32,
    /// Periodo en segundos.
    pub period: f32,
    /// Instante del primer beat (s) dentro de la ventana.
    pub phase: f32,
    /// Índice (0..4) del beat que es downbeat, contado desde `phase`.
    pub downbeat_index: usize,
    /// 0..1: pico de autocorrelación normalizado. < 0,3 ⇒ no fiable.
    pub confidence: f32,
}

impl BeatGrid {
    pub fn beat_time(&self, k: i64) -> f32 {
        self.phase + k as f32 * self.period
    }

    /// Todos los downbeats en `[0, dur)`.
    pub fn downbeats(&self, dur: f32) -> Vec<f32> {
        let bar = 4.0 * self.period;
        let first = self.beat_time(self.downbeat_index as i64);
        let mut t = first - bar * (first / bar).floor();
        let mut out = Vec::new();
        while t < dur {
            out.push(t);
            t += bar;
        }
        out
    }

    pub fn nearest_downbeat(&self, t: f32, dur: f32) -> Option<f32> {
        self.downbeats(dur)
            .into_iter()
            .min_by(|a, b| (a - t).abs().partial_cmp(&(b - t).abs()).unwrap())
    }
}

pub struct Novelty {
    pub total: Vec<f32>,
    pub low: Vec<f32>,
}

pub fn novelty(mono: &[f32], fs: f32) -> Novelty {
    let hop = (fs / FPS).round() as usize;
    let mut lp = [
        Biquad::new(Coefs::new(Kind::LowPass, fs, 150.0, 0.707)),
        Biquad::new(Coefs::new(Kind::LowPass, fs, 150.0, 0.707)),
    ];
    let mut hp = Biquad::new(Coefs::new(Kind::HighPass, fs, 1500.0, 0.707));
    let n = mono.len() / hop;
    let mut el = vec![0f32; n];
    let mut eh = vec![0f32; n];
    for f in 0..n {
        let (mut sl, mut sh) = (0.0, 0.0);
        for &x in &mono[f * hop..(f + 1) * hop] {
            let l0 = lp[0].tick(x);
            let l = lp[1].tick(l0);
            let h = hp.tick(x);
            sl += l * l;
            sh += h * h;
        }
        el[f] = (1.0 + 1000.0 * sl / hop as f32).ln();
        eh[f] = (1.0 + 1000.0 * sh / hop as f32).ln();
    }
    let diff = |e: &[f32]| -> Vec<f32> {
        let mut d = vec![0f32; e.len()];
        for i in 1..e.len() {
            d[i] = (e[i] - e[i - 1]).max(0.0);
        }
        d
    };
    let low = diff(&el);
    let high = diff(&eh);
    let total = low.iter().zip(&high).map(|(a, b)| a + b).collect();
    Novelty { total, low }
}

fn interp(x: &[f32], pos: f32) -> f32 {
    if pos < 0.0 {
        return 0.0;
    }
    let i = pos as usize;
    if i + 1 >= x.len() {
        return 0.0;
    }
    let f = pos - i as f32;
    x[i] * (1.0 - f) + x[i + 1] * f
}

pub fn track(mono: &[f32], fs: f32) -> Option<BeatGrid> {
    let nov = novelty(mono, fs);
    let o = &nov.total;
    if o.len() < (FPS * 4.0) as usize {
        return None;
    }
    let mean = o.iter().sum::<f32>() / o.len() as f32;
    let c: Vec<f32> = o.iter().map(|x| x - mean).collect();
    let energy: f32 = c.iter().map(|x| x * x).sum::<f32>().max(1e-9);
    let ac = |lag: usize| -> f32 {
        if lag >= c.len() {
            return 0.0;
        }
        c[..c.len() - lag].iter().zip(&c[lag..]).map(|(a, b)| a * b).sum::<f32>() / energy
    };

    let (min_lag, max_lag) = ((60.0 * FPS / 180.0) as usize, (60.0 * FPS / 70.0).ceil() as usize);
    let mut scores = vec![0f32; max_lag + 2];
    for (lag, s) in scores.iter_mut().enumerate().take(max_lag + 2).skip(min_lag.saturating_sub(1)) {
        let bpm = 60.0 * FPS / lag as f32;
        let prior = (-0.5 * ((bpm / 120.0).log2() / 0.9).powi(2)).exp();
        *s = prior * (ac(lag) + 0.5 * ac(2 * lag) + 0.25 * ac(4 * lag));
    }
    let best = (min_lag..=max_lag).max_by(|&a, &b| scores[a].partial_cmp(&scores[b]).unwrap())?;
    // Interpolación parabólica para lag fraccionario.
    let (y0, y1, y2) = (scores[best - 1], scores[best], scores[best + 1]);
    let den = y0 - 2.0 * y1 + y2;
    let delta = if den.abs() > 1e-9 { (0.5 * (y0 - y2) / den).clamp(-0.5, 0.5) } else { 0.0 };
    let lag = best as f32 + delta;
    let confidence = ac(best).clamp(0.0, 1.0);

    // Refinado conjunto periodo + fase: la autocorrelación sólo da el lag
    // con ~±0,5 % de error, que en 30 beats acumula ~50 ms de deriva. Se
    // busca el peine (periodo ±1 frame en pasos de 0,02, fase en pasos de
    // 1/4 de frame) que más energía de onsets recoge.
    let comb = |x: &[f32], phi: f32, step: f32, n: usize| -> f32 {
        (0..n).map(|k| interp(x, phi + k as f32 * step)).sum()
    };
    let mut best = (f32::MIN, lag, 0.0f32);
    for dl in -50..=50 {
        let l = lag + dl as f32 * 0.02;
        let n_beats = ((o.len() as f32 - l) / l) as usize;
        for s in 0..(l * 4.0) as usize {
            let phi = s as f32 / 4.0;
            let score = comb(o, phi, l, n_beats);
            if score > best.0 {
                best = (score, l, phi);
            }
        }
    }
    let (_, mut lag, phi) = best;
    // Nivel métrico: si a mitad de periodo hay casi tanta energía como en el
    // pulso (caja en 2 y 4 con bombo en 1 y 3), el pulso real es el doble de
    // rápido. Sólo si el resultado sigue dentro del rango (≤ 180 BPM).
    if 60.0 * FPS / (lag / 2.0) <= 180.0 {
        let n = (o.len() as f32 / lag) as usize - 1;
        let on = comb(o, phi, lag, n);
        let off = comb(o, phi + lag / 2.0, lag, n);
        if off >= 0.4 * on {
            lag /= 2.0;
        }
    }
    let n_beats = (o.len() as f32 / lag) as usize;

    let downbeat_index = (0..4)
        .max_by(|&a, &b| {
            let s = |k: usize| comb(&nov.low, phi + k as f32 * lag, 4.0 * lag, n_beats / 4 + 1);
            s(a).partial_cmp(&s(b)).unwrap()
        })
        .unwrap_or(0);

    Some(BeatGrid {
        bpm: 60.0 * FPS / lag,
        period: lag / FPS,
        phase: phi / FPS,
        downbeat_index,
        confidence,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::synth::drum_loop;

    #[test]
    fn tempo_phase_and_downbeat() {
        let fs = 44_100.0;
        for &(bpm, off) in &[(124.0, 0.31), (98.0, 0.05), (171.0, 0.12)] {
            let x = drum_loop(fs, bpm, 15.0, off);
            let g = track(&x, fs).unwrap();
            assert!((g.bpm - bpm).abs() < 0.6, "bpm {} vs {}", g.bpm, bpm);
            let err = ((g.phase - off) / g.period).rem_euclid(1.0);
            let err = err.min(1.0 - err) * g.period;
            assert!(err < 0.015, "fase {err} s");
            let db = g.downbeats(15.0)[0];
            let bar = 4.0 * 60.0 / bpm;
            let e = ((db - off) / bar).rem_euclid(1.0);
            assert!(e.min(1.0 - e) * bar < 0.02, "downbeat {db} vs {off}");
        }
    }
}
