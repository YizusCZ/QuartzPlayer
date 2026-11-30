//! VAD (detección de actividad vocal) sobre el stem `vocals`.
//!
//! Como la entrada ya es un stem separado, no hace falta un VAD de voz
//! hablada (GMM/RNN): basta energía de banda vocal con umbral adaptativo,
//! histéresis y "hangover". Lo crítico es ser robusto a la *fuga* del
//! separador (platillos y bombo que se cuelan en `vocals` a -25…-35 dB).

use super::biquad::{Biquad, Coefs, Kind};

pub const HOP: usize = 512; // 11,6 ms a 44,1 kHz
const FRAME: usize = 1024;

#[derive(Clone, Debug)]
pub struct VadConfig {
    /// Umbral absoluto mínimo (dBFS RMS) para considerar voz.
    pub floor_db: f32,
    /// Margen sobre el piso de ruido estimado (percentil 20).
    pub above_floor_db: f32,
    /// Histéresis: se apaga `hyst_db` por debajo del umbral de encendido.
    pub hyst_db: f32,
    /// Duración mínima de un segmento (descarta golpes que se fugaron).
    pub min_on_s: f32,
    /// Huecos menores que esto se consideran la misma frase (respiraciones).
    pub merge_gap_s: f32,
    /// Cola tras el último frame activo (reverberación / decaimiento).
    pub hangover_s: f32,
}

impl Default for VadConfig {
    fn default() -> Self {
        Self {
            floor_db: -42.0,
            above_floor_db: 14.0,
            hyst_db: 6.0,
            min_on_s: 0.15,
            merge_gap_s: 0.35,
            hangover_s: 0.20,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct VadResult {
    /// Segmentos (inicio, fin) en segundos.
    pub segments: Vec<(f32, f32)>,
    /// Actividad por frame (0/1), frames de `HOP` muestras.
    pub frames: Vec<bool>,
    pub frame_rate: f32,
}

impl VadResult {
    pub fn active_at(&self, t: f32) -> bool {
        self.segments.iter().any(|&(a, b)| t >= a && t < b)
    }

    /// Fin del último segmento que termina en o antes de `deadline`.
    pub fn last_end_before(&self, deadline: f32) -> Option<f32> {
        self.segments.iter().rev().map(|s| s.1).find(|&e| e <= deadline)
    }

    /// Inicio del primer segmento que empieza en o después de `t`.
    pub fn next_start_after(&self, t: f32) -> Option<f32> {
        self.segments.iter().map(|s| s.0).find(|&s| s >= t)
    }

    /// ¿Hay voz en algún punto de `[a, b)`?
    pub fn any_in(&self, a: f32, b: f32) -> bool {
        self.segments.iter().any(|&(s, e)| s < b && e > a)
    }
}

pub fn detect(mono: &[f32], fs: f32, cfg: &VadConfig) -> VadResult {
    // Banda vocal 120 Hz – 6 kHz: elimina bombo y la mayor parte de hi-hats.
    let mut hp = Biquad::new(Coefs::new(Kind::HighPass, fs, 120.0, 0.707));
    let mut lp = Biquad::new(Coefs::new(Kind::LowPass, fs, 6000.0, 0.707));
    let band: Vec<f32> = mono.iter().map(|&x| lp.tick(hp.tick(x))).collect();

    let frame_rate = fs / HOP as f32;
    let n_frames = if band.len() >= FRAME { (band.len() - FRAME) / HOP + 1 } else { 0 };
    let db: Vec<f32> = (0..n_frames)
        .map(|f| {
            let s = &band[f * HOP..f * HOP + FRAME];
            let e = s.iter().map(|x| x * x).sum::<f32>() / FRAME as f32;
            10.0 * (e + 1e-12).log10()
        })
        .collect();
    if db.is_empty() {
        return VadResult { frame_rate, ..Default::default() };
    }

    // Piso de ruido: percentil 20 (robusto a que la ventana sea casi toda voz).
    let mut sorted = db.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p20 = sorted[sorted.len() / 5];
    let peak = sorted[sorted.len() - 1];
    // Si la ventana es casi toda voz, p20 ya es voz: limitamos el umbral a
    // 20 dB bajo el pico para no perder los segmentos.
    let on = (p20 + cfg.above_floor_db).min(peak - 20.0).max(cfg.floor_db);
    let off = on - cfg.hyst_db;

    let mut frames = vec![false; db.len()];
    let mut state = false;
    for (i, &d) in db.iter().enumerate() {
        state = if state { d > off } else { d > on };
        frames[i] = state;
    }

    // Frames → segmentos, con fusión de huecos, duración mínima y hangover.
    let t = |f: usize| f as f32 / frame_rate;
    let mut raw: Vec<(f32, f32)> = Vec::new();
    let mut start = None;
    for (i, &a) in frames.iter().chain(std::iter::once(&false)).enumerate() {
        match (a, start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                raw.push((t(s), t(i) + FRAME as f32 / fs));
                start = None;
            }
            _ => {}
        }
    }
    let mut merged: Vec<(f32, f32)> = Vec::new();
    for seg in raw {
        match merged.last_mut() {
            Some(last) if seg.0 - last.1 < cfg.merge_gap_s => last.1 = seg.1,
            _ => merged.push(seg),
        }
    }
    let dur = mono.len() as f32 / fs;
    let segments: Vec<(f32, f32)> = merged
        .into_iter()
        .filter(|s| s.1 - s.0 >= cfg.min_on_s)
        .map(|(a, b)| (a, (b + cfg.hangover_s).min(dur)))
        .collect();

    let mut frames_out = vec![false; frames.len()];
    for (i, f) in frames_out.iter_mut().enumerate() {
        let ti = t(i);
        *f = segments.iter().any(|&(a, b)| ti >= a && ti < b);
    }
    VadResult { segments, frames: frames_out, frame_rate }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(fs: f32, secs: f32, f: f32, amp: f32) -> Vec<f32> {
        (0..(fs * secs) as usize)
            .map(|i| amp * (2.0 * std::f32::consts::PI * f * i as f32 / fs).sin())
            .collect()
    }

    #[test]
    fn detects_phrases_and_ignores_leakage() {
        let fs = 44_100.0;
        let mut x = Vec::new();
        x.extend(tone(fs, 2.0, 440.0, 0.3)); // frase 1: 0–2 s
        x.extend(vec![0.0; (fs * 0.2) as usize]); // respiración (se fusiona)
        x.extend(tone(fs, 1.0, 330.0, 0.3)); // sigue la frase hasta 3,2 s
        x.extend(tone(fs, 3.0, 440.0, 0.003)); // fuga a -50 dB: silencio
        x.extend(tone(fs, 1.5, 523.0, 0.25)); // frase 2: 6,2–7,7 s
        x.extend(vec![0.0; (fs * 2.0) as usize]);
        let v = detect(&x, fs, &VadConfig::default());
        assert_eq!(v.segments.len(), 2, "{:?}", v.segments);
        assert!((v.segments[0].0 - 0.0).abs() < 0.05);
        assert!((v.segments[0].1 - 3.4).abs() < 0.1, "{:?}", v.segments);
        assert!((v.segments[1].0 - 6.2).abs() < 0.05);
        assert!(v.active_at(1.0) && !v.active_at(5.0));
        assert!((v.last_end_before(15.0).unwrap() - 7.9).abs() < 0.1);
    }
}
