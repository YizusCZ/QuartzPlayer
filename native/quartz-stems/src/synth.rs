//! Generador de pistas sintéticas con stems conocidos (verdad de terreno)
//! para pruebas de integración, benchmarks y pruebas auditivas.

use crate::audio::{Stem, Stems, Stereo};
use std::f32::consts::PI;

pub struct Lcg(pub u32);
impl Lcg {
    pub fn next_f32(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (self.0 >> 8) as f32 / (1 << 24) as f32 * 2.0 - 1.0
    }
}

/// 4/4: bombo en 1 y 3 (más fuerte en 1), caja en 2 y 4, hats en corcheas.
pub fn drum_loop(fs: f32, bpm: f32, secs: f32, offset: f32) -> Vec<f32> {
    let n = (fs * secs) as usize;
    let mut x = vec![0f32; n];
    let beat = 60.0 / bpm;
    let mut rnd = Lcg(12345);
    let mut k = 0;
    loop {
        let t0 = offset + k as f32 * beat / 2.0;
        if t0 >= secs {
            break;
        }
        let i0 = (t0 * fs) as usize;
        let pos = k % 8;
        for j in 0..(0.25 * fs) as usize {
            if i0 + j >= n {
                break;
            }
            let t = j as f32 / fs;
            let mut v = 0.05 * rnd.next_f32() * (-t * 60.0).exp();
            if pos == 0 || pos == 4 {
                let amp = if pos == 0 { 1.0 } else { 0.55 };
                v += amp * (2.0 * PI * 55.0 * t).sin() * (-t * 12.0).exp();
            }
            if pos == 2 || pos == 6 {
                v += 0.4 * rnd.next_f32() * (-t * 25.0).exp();
            }
            x[i0 + j] += v;
        }
        k += 1;
    }
    // Como en una grabación real, nada de energía cerca de Nyquist (el ruido
    // blanco digital no tiene un true-peak bien definido).
    let mut lp = crate::dsp::biquad::Biquad::new(crate::dsp::biquad::Coefs::new(
        crate::dsp::biquad::Kind::LowPass,
        fs,
        16_000.0,
        0.707,
    ));
    lp.process(&mut x);
    x
}

/// Línea de bajo: una nota por beat (diente de sierra suavizado).
pub fn bass_line(fs: f32, bpm: f32, secs: f32, offset: f32, root: f32) -> Vec<f32> {
    let n = (fs * secs) as usize;
    let beat = 60.0 / bpm;
    let notes = [1.0, 1.0, 1.5, 1.335];
    (0..n)
        .map(|i| {
            let t = i as f32 / fs - offset;
            if t < 0.0 {
                return 0.0;
            }
            let k = (t / beat) as usize;
            let f = root * notes[(k / 4) % 4];
            let local = t - k as f32 * beat;
            let env = (local * 200.0).min(1.0) * (-local * 2.0).exp();
            let ph = 2.0 * PI * f * t;
            0.35 * env * (ph.sin() + 0.3 * (2.0 * ph).sin() + 0.1 * (3.0 * ph).sin())
        })
        .collect()
}

/// Frases vocales (formantes simulados con armónicos + vibrato).
pub fn vocals(fs: f32, secs: f32, phrases: &[(f32, f32)], f0: f32) -> Vec<f32> {
    let n = (fs * secs) as usize;
    (0..n)
        .map(|i| {
            let t = i as f32 / fs;
            let Some(&(a, b)) = phrases.iter().find(|&&(a, b)| t >= a && t < b) else { return 0.0 };
            let env = ((t - a) * 20.0).min(1.0) * ((b - t) * 20.0).min(1.0);
            let f = f0 * (1.0 + 0.01 * (2.0 * PI * 5.5 * t).sin());
            let ph = 2.0 * PI * f * t;
            0.3 * env * (ph.sin() + 0.5 * (2.0 * ph).sin() + 0.35 * (3.0 * ph).sin() + 0.2 * (5.0 * ph).sin())
        })
        .collect()
}

/// Pad armónico (acorde sostenido) en estéreo abierto.
pub fn pad(fs: f32, secs: f32, freqs: &[f32]) -> Stereo {
    let n = (fs * secs) as usize;
    let mut s = Stereo::zeros(n);
    for i in 0..n {
        let t = i as f32 / fs;
        for (k, f) in freqs.iter().enumerate() {
            let v = 0.08 * (2.0 * PI * f * t + k as f32).sin();
            let pan = if k % 2 == 0 { 0.7 } else { 0.3 };
            s.l[i] += v * pan * 2.0;
            s.r[i] += v * (1.0 - pan) * 2.0;
        }
    }
    s
}

pub struct TrackSpec {
    pub bpm: f32,
    pub offset: f32,
    pub secs: f32,
    pub vocal_phrases: Vec<(f32, f32)>,
    pub vocal_f0: f32,
    pub bass_root: f32,
    pub chord: Vec<f32>,
}

fn mono(x: Vec<f32>) -> Stereo {
    Stereo { l: x.clone(), r: x }
}

pub fn track(fs: f32, spec: &TrackSpec) -> Stems {
    let mut s = Stems::zeros(0);
    *s.get_mut(Stem::Vocals) = mono(vocals(fs, spec.secs, &spec.vocal_phrases, spec.vocal_f0));
    *s.get_mut(Stem::Drums) = mono(drum_loop(fs, spec.bpm, spec.secs, spec.offset));
    *s.get_mut(Stem::Bass) = mono(bass_line(fs, spec.bpm, spec.secs, spec.offset, spec.bass_root));
    *s.get_mut(Stem::Other) = pad(fs, spec.secs, &spec.chord);
    s
}
