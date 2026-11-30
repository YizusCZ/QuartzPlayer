//! Análisis de ambas ventanas y alineación rítmica de B sobre A.

use crate::audio::{Stem, Stems, Stereo};
use crate::config::EngineConfig;
use crate::dsp::beat::{self, BeatGrid};
use crate::dsp::vad::{self, VadConfig, VadResult};
use crate::dsp::wsola::{self, WarpPath};

#[derive(Clone, Debug)]
pub struct BeatMatch {
    /// Tasa inicial de lectura de B (entrada/salida); 1 = tempo original.
    pub rate0: f32,
    /// Factor de octava aplicado (1, 2 ó 0,5) al comparar tempos.
    pub octave: f32,
    /// Segundos de B descartados al inicio (negativo = silencio antepuesto)
    /// para que los downbeats de B caigan sobre los de A.
    pub skip_s: f32,
    /// Tramo (salida) donde la tasa vuelve gradualmente a 1.
    pub ramp: (f32, f32),
}

#[derive(Clone, Debug)]
pub struct Analysis {
    pub grid_a: Option<BeatGrid>,
    pub grid_b: Option<BeatGrid>,
    pub vad_a: VadResult,
    pub vad_b: VadResult,
    pub beatmatch: Option<BeatMatch>,
    /// Stems de B ya alineados y recortados a la duración de la transición.
    pub b_aligned: Stems,
    /// Frame de la pista B (desde su inicio) donde continúa la reproducción
    /// normal tras la transición.
    pub b_resume_frame: usize,
}

/// Decide si se hace beat-matching. Compara también media/doble velocidad
/// (85 ↔ 170 BPM) porque es habitual entre géneros.
pub fn decide_beatmatch(a: &BeatGrid, b: &BeatGrid, cfg: &EngineConfig) -> Option<(f32, f32)> {
    if a.confidence < 0.25 || b.confidence < 0.25 {
        return None;
    }
    [1.0f32, 2.0, 0.5]
        .iter()
        .map(|&oct| (oct, a.bpm * oct / b.bpm))
        .filter(|&(_, r)| (r - 1.0).abs() <= cfg.max_tempo_diff)
        .min_by(|x, y| (x.1 - 1.0).abs().partial_cmp(&(y.1 - 1.0).abs()).unwrap())
}

pub fn analyze(stems_a: &Stems, stems_b: &Stems, cfg: &EngineConfig, allow_beatmatch: bool) -> Analysis {
    let fs = cfg.sample_rate as f32;
    let w = cfg.window_s;
    let out_len = cfg.window_frames();

    let grid_a = beat::track(&stems_a.get(Stem::Drums).mid(), fs);
    let grid_b = beat::track(&stems_b.get(Stem::Drums).mid(), fs);
    let vad_a = vad::detect(&stems_a.get(Stem::Vocals).mid(), fs, &VadConfig::default());

    let mut beatmatch = None;
    let mut skip_frames: i64 = 0;
    let mut path = WarpPath::identity(out_len);

    if let (true, Some(ga), Some(gb)) = (allow_beatmatch, &grid_a, &grid_b) {
        if let Some((octave, rate0)) = decide_beatmatch(ga, gb, cfg) {
            // Downbeat de B (entrada) que debe caer sobre un downbeat de A
            // (salida). Con tasa constante r0: salida = (entrada - skip) / r0.
            let bar_a = 4.0 * ga.period;
            let db_b = gb.downbeats(stems_b.len() as f32 / fs).first().copied().unwrap_or(gb.phase);
            let db_a = ga.downbeats(w).first().copied().unwrap_or(ga.phase);
            let skip = (-3..=3)
                .map(|m| db_b - rate0 * (db_a + m as f32 * bar_a))
                .filter(|s| *s > -bar_a) // como mucho un compás de silencio
                .min_by(|x, y| x.abs().partial_cmp(&y.abs()).unwrap())
                .unwrap_or(0.0);
            let ramp = (0.72 * w, w);
            beatmatch = Some(BeatMatch { rate0, octave, skip_s: skip, ramp });
            skip_frames = (skip * fs).round() as i64;
        }
    }

    // B desplazado (recorte o silencio antepuesto).
    let shift = |s: &Stereo| -> Stereo {
        if skip_frames >= 0 {
            let k = (skip_frames as usize).min(s.len());
            Stereo { l: s.l[k..].to_vec(), r: s.r[k..].to_vec() }
        } else {
            let pad = (-skip_frames) as usize;
            let mut o = Stereo::zeros(pad);
            o.l.extend_from_slice(&s.l);
            o.r.extend_from_slice(&s.r);
            o
        }
    };
    let shifted = Stems(std::array::from_fn(|i| shift(&stems_b.0[i])));

    if let Some(bm) = &beatmatch {
        // La trayectoria se calcula UNA vez sobre la mezcla de B.
        let mid = shifted.sum().mid();
        let (r0, (t0, t1)) = (bm.rate0, bm.ramp);
        path = wsola::plan(&mid, out_len, |o| {
            let p = crate::dsp::curves::progress(o as f32 / fs, t0, t1);
            r0 + (1.0 - r0) * crate::dsp::curves::smoothstep(p)
        });
    }
    let b_aligned = Stems(std::array::from_fn(|i| {
        let mut s = wsola::apply(&path, &shifted.0[i]);
        s.l.resize(out_len, 0.0);
        s.r.resize(out_len, 0.0);
        s
    }));
    let b_resume_frame = (path.input_pos_at_end() as i64 + skip_frames).max(0) as usize;
    // El VAD de B va sobre el stem ya alineado: los tiempos quedan en el eje
    // de salida, igual que los de A.
    let vad_b = vad::detect(&b_aligned.get(Stem::Vocals).mid(), fs, &VadConfig::default());

    Analysis { grid_a, grid_b, vad_a, vad_b, beatmatch, b_aligned, b_resume_frame }
}
