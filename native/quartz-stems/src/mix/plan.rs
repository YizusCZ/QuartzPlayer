//! Plan de la transición: todos los instantes en segundos del eje de salida
//! (`t = 0` ⇔ `T_A − 15 s`, `t = W` ⇔ fin de A).
//!
//! ```text
//! t:        0        0.1W            t_bass                0.9W      W
//! other A   ████████▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒▒▒▒░░░░░░░░░░░░░░░░░░░░░           (pot. cte.)
//! other B            ░░░░░░░░▒▒▒▒▒▒▒▒▒▒▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓████████
//! drums A   ██████████████[HPF 20→400 Hz]██▓▓▓▒▒░░               (kick fuera)
//! drums B           ░░▒▒▓▓[HPF 400→20 Hz]█████████████████████████ (kick dentro)
//! bass A    ████████████████████████████│
//! bass B                                │████████████████████████ (swap en downbeat)
//! vocals A  ███████ última frase ██▓░                              (VAD)
//! vocals B                          ░▓█ sólo con el canal libre ███
//! ```

use crate::analysis::Analysis;
use crate::dsp::beat::BeatGrid;

#[derive(Clone, Debug)]
pub struct Fade {
    pub t0: f32,
    pub t1: f32,
}

impl Fade {
    fn new(t0: f32, t1: f32) -> Self {
        Self { t0, t1: t1.max(t0 + 1e-3) }
    }
}

#[derive(Clone, Debug)]
pub struct TransitionPlan {
    pub w: f32,
    pub beatmatched: bool,
    pub other: Fade,
    /// Barrido complementario de HPF (B 400→20 Hz, A 20→400 Hz).
    pub drums_sweep: Fade,
    pub drums_b_in: Fade,
    pub drums_a_out: Fade,
    pub bass_swap: f32,
    pub bass_xfade_s: f32,
    pub vocals_a_out: Fade,
    pub vocals_b_in: Fade,
    /// Profundidad máxima del dip de medios en `other` (dB, negativo).
    pub mid_dip_db: f32,
}

const DEADLINE_MARGIN_S: f32 = 1.5;
const VOCAL_OUT_S: f32 = 0.35;

pub fn plan(an: &Analysis, w: f32) -> TransitionPlan {
    let beatmatched = an.beatmatch.is_some();
    let grid: Option<&BeatGrid> = an.grid_a.as_ref();
    let bar = grid.map(|g| 4.0 * g.period).unwrap_or(2.0);

    // Bajo: swap en el downbeat de A más cercano al centro.
    let bass_swap = grid
        .and_then(|g| g.nearest_downbeat(0.5 * w, w))
        .unwrap_or(0.5 * w)
        .clamp(0.3 * w, 0.7 * w);

    // Batería: con beat-matching los dos grooves conviven (alineados) y el
    // bombo cambia de pista en el mismo downbeat que el bajo. Sin
    // beat-matching NO se solapan: dos grooves desfasados suenan a "flam".
    let (drums_sweep, drums_b_in, drums_a_out) = if beatmatched {
        let t0 = (bass_swap - 2.0 * bar).max(0.1 * w);
        (
            Fade::new(t0, bass_swap),
            Fade::new(t0, t0 + bar),
            Fade::new(bass_swap, (bass_swap + 2.0 * bar).min(0.9 * w)),
        )
    } else {
        (
            Fade::new(bass_swap, 0.85 * w),
            Fade::new(bass_swap, bass_swap + 0.15 * w),
            Fade::new(0.25 * w, bass_swap),
        )
    };

    // Voces.
    let deadline = w - DEADLINE_MARGIN_S;
    let segs = &an.vad_a.segments;
    // Nada cambia antes de `lead`: el empalme del reproductor puede entrar
    // con unos cientos de ms de retraso y necesita que el render sea A pura.
    let lead = 0.1 * w;
    let handoff = match segs.last() {
        None => lead,
        Some(&(_, end)) if end <= deadline => end.max(lead),
        Some(_) => {
            // La última frase invade el final: se corta en el último hueco
            // entre frases (si es razonable) o con un fade forzado.
            match segs.iter().rev().skip(1).map(|s| s.1).find(|&e| e <= deadline && e >= 0.3 * w) {
                Some(e) => e,
                None => deadline - 1.0,
            }
        }
    };
    let forced = segs.last().is_some_and(|s| s.1 > deadline) && handoff == deadline - 1.0;
    let vocals_a_out = if forced {
        Fade::new(handoff, deadline)
    } else {
        Fade::new(handoff, handoff + VOCAL_OUT_S)
    };
    let free = vocals_a_out.t1;
    // B entra justo antes de su siguiente frase (sin cortar la palabra) o,
    // si no canta pronto, en cuanto el canal queda libre.
    let vocals_b_in = match an.vad_b.next_start_after(free) {
        Some(onset) if onset < w - 0.6 => Fade::new((onset - 0.15).max(free), (onset + 0.15).max(free + 0.3)),
        _ => Fade::new(free, (free + 0.6).min(w)),
    };

    TransitionPlan {
        w,
        beatmatched,
        other: Fade::new(0.1 * w, 0.9 * w),
        drums_sweep,
        drums_b_in,
        drums_a_out,
        bass_swap,
        bass_xfade_s: 0.03,
        vocals_a_out,
        vocals_b_in,
        mid_dip_db: -3.0,
    }
}
