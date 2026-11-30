//! Render offline de la transición (lo ejecuta el worker, nunca el hilo de
//! audio). Coste: ~8 biquads × 661 k muestras + sumas ≈ 15–25 ms en un
//! núcleo de escritorio.

use super::plan::{Fade, TransitionPlan};
use crate::audio::{Stem, Stems, Stereo};
use crate::dsp::biquad::{Automated, Kind};
use crate::dsp::curves::{eq_power_in, eq_power_out, exp_sweep, progress, smoothstep, Follower};
use crate::dsp::limiter::{self, LimiterConfig};
use crate::dsp::vad::VadResult;

const Q: f32 = std::f32::consts::FRAC_1_SQRT_2;
/// Centro geométrico de 1–3 kHz y Q para ~1,6 octavas de ancho.
const DIP_F0: f32 = 1732.0;
const DIP_Q: f32 = 0.87;
/// Transición dry↔wet al activar/desactivar un filtro de barrido.
const WET_S: f32 = 0.1;

fn fin(f: &Fade, t: f32) -> f32 {
    eq_power_in(smoothstep(progress(t, f.t0, f.t1)))
}
fn fout(f: &Fade, t: f32) -> f32 {
    eq_power_out(smoothstep(progress(t, f.t0, f.t1)))
}

/// Curvas de ganancia por stem, muestreadas a `fs` (se exponen para tests y
/// para dibujarlas en la UI).
pub struct Gains {
    pub a: [Vec<f32>; 4],
    pub b: [Vec<f32>; 4],
}

pub fn gains(p: &TransitionPlan, n: usize, fs: f32) -> Gains {
    let mut a: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.0; n]);
    let mut b: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.0; n]);
    let half = p.bass_xfade_s / 2.0;
    let bass = Fade { t0: p.bass_swap - half, t1: p.bass_swap + half };
    for i in 0..n {
        let t = i as f32 / fs;
        a[Stem::Vocals as usize][i] = fout(&p.vocals_a_out, t);
        b[Stem::Vocals as usize][i] = fin(&p.vocals_b_in, t);
        a[Stem::Drums as usize][i] = fout(&p.drums_a_out, t);
        b[Stem::Drums as usize][i] = fin(&p.drums_b_in, t);
        // Bajo: swap con 30 ms de potencia constante (sin clic, sin solape
        // audible de dos líneas).
        a[Stem::Bass as usize][i] = eq_power_out(progress(t, bass.t0, bass.t1));
        b[Stem::Bass as usize][i] = eq_power_in(progress(t, bass.t0, bass.t1));
        a[Stem::Other as usize][i] = fout(&p.other, t);
        b[Stem::Other as usize][i] = fin(&p.other, t);
    }
    Gains { a, b }
}

/// Mezcla dry/wet: `m(t)` = 0 seco, 1 filtrado.
fn filtered(
    src: &Stereo,
    fs: f32,
    param: impl FnMut(usize) -> (Kind, f32, f32),
    wet: impl Fn(f32) -> f32,
) -> Stereo {
    let mut w = src.clone();
    Automated::new(fs, param).process(&mut w.l, &mut w.r);
    for i in 0..w.len() {
        let m = wet(i as f32 / fs);
        w.l[i] = src.l[i] + m * (w.l[i] - src.l[i]);
        w.r[i] = src.r[i] + m * (w.r[i] - src.r[i]);
    }
    w
}

/// Presencia vocal efectiva (0..1) a tasa de frames de VAD, suavizada.
fn vocal_presence(vad: &VadResult, gain: &[f32], fs: f32) -> Vec<f32> {
    let hop = (fs / vad.frame_rate).round() as usize;
    let mut f = Follower::new(vad.frame_rate, 0.05, 0.3);
    vad.frames
        .iter()
        .enumerate()
        .map(|(k, &a)| {
            let g = gain.get(k * hop).copied().unwrap_or(0.0);
            f.tick(if a { g } else { 0.0 })
        })
        .collect()
}

pub struct Rendered {
    pub pcm: Stereo,
    pub gain_reduction_db: f32,
}

pub fn render(a: &Stems, b: &Stems, vad_a: &VadResult, vad_b: &VadResult, p: &TransitionPlan, fs: f32) -> Rendered {
    let n = a.len().min(b.len());
    let g = gains(p, n, fs);

    // drums: barrido complementario del HPF (el bombo cambia de pista).
    let sw = p.drums_sweep.clone();
    let drums_b = filtered(
        b.get(Stem::Drums),
        fs,
        move |i| (Kind::HighPass, exp_sweep(400.0, 20.0, progress(i as f32 / fs, sw.t0, sw.t1)), Q),
        // Filtrado hasta que el barrido llega a 20 Hz, luego vuelve a seco.
        {
            let t1 = p.drums_sweep.t1;
            move |t| 1.0 - progress(t, t1, t1 + WET_S)
        },
    );
    let sw = p.drums_sweep.clone();
    let drums_a = filtered(
        a.get(Stem::Drums),
        fs,
        move |i| (Kind::HighPass, exp_sweep(20.0, 400.0, progress(i as f32 / fs, sw.t0, sw.t1)), Q),
        {
            let t0 = p.drums_sweep.t0;
            move |t| progress(t, t0 - WET_S, t0)
        },
    );

    // other: dip de -3 dB en 1–3 kHz mientras haya voz activa y ambos
    // `other` suenen a la vez (factor de solape = 0 en los bordes, para que
    // los empalmes con A y B originales sean exactos).
    let pa = vocal_presence(vad_a, &g.a[Stem::Vocals as usize], fs);
    let pb = vocal_presence(vad_b, &g.b[Stem::Vocals as usize], fs);
    let frame_rate = vad_a.frame_rate;
    let other_fade = p.other.clone();
    let dip = p.mid_dip_db;
    let depth = move |i: usize| -> f32 {
        let t = i as f32 / fs;
        let k = (t * frame_rate) as usize;
        let presence = pa.get(k).copied().unwrap_or(0.0).max(pb.get(k).copied().unwrap_or(0.0));
        let overlap = (std::f32::consts::PI * progress(t, other_fade.t0, other_fade.t1)).sin();
        dip * presence * overlap
    };
    let depth2 = depth.clone();
    let other_a = filtered(a.get(Stem::Other), fs, move |i| (Kind::Peak(depth(i)), DIP_F0, DIP_Q), |_| 1.0);
    let other_b = filtered(b.get(Stem::Other), fs, move |i| (Kind::Peak(depth2(i)), DIP_F0, DIP_Q), |_| 1.0);

    let src_a = [a.get(Stem::Vocals), &drums_a, a.get(Stem::Bass), &other_a];
    let src_b = [b.get(Stem::Vocals), &drums_b, b.get(Stem::Bass), &other_b];
    let mut out = Stereo::zeros(n);
    for s in 0..4 {
        for i in 0..n {
            let (ga, gb) = (g.a[s][i], g.b[s][i]);
            out.l[i] += ga * src_a[s].l[i] + gb * src_b[s].l[i];
            out.r[i] += ga * src_a[s].r[i] + gb * src_b[s].r[i];
        }
    }
    let gr = limiter::limit(&mut out, fs, &LimiterConfig::default());
    Rendered { pcm: out, gain_reduction_db: gr }
}

/// Modo degradado: crossfade clásico de potencia constante sobre las mezclas
/// completas (no necesita separación ni análisis).
pub fn render_constant_power(a: &Stereo, b: &Stereo, fs: f32, ceiling_db: f32) -> Rendered {
    let n = a.len().min(b.len());
    let mut out = Stereo::zeros(n);
    for i in 0..n {
        let p = smoothstep(i as f32 / n.max(1) as f32);
        let (ga, gb) = (eq_power_out(p), eq_power_in(p));
        out.l[i] = ga * a.l[i] + gb * b.l[i];
        out.r[i] = ga * a.r[i] + gb * b.r[i];
    }
    let gr = limiter::limit(&mut out, fs, &LimiterConfig { ceiling_db, ..Default::default() });
    Rendered { pcm: out, gain_reduction_db: gr }
}
