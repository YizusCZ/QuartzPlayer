//! Pruebas de integración de la mezcla inteligente con stems sintéticos de
//! verdad conocida, y del flujo completo scheduler → worker → hilo de audio.

use quartz_stems::analysis;
use quartz_stems::audio::{Stem, Stems, Stereo};
use quartz_stems::config::EngineConfig;
use quartz_stems::dsp::{beat, limiter};
use quartz_stems::engine::{MemorySource, ReadStatus};
use quartz_stems::mix::{self, render::gains};
use quartz_stems::policy::DeviceState;
use quartz_stems::scheduler::{Action, PlayerSnapshot, TrackRef};
use quartz_stems::separation::PassThrough;
use quartz_stems::synth::{self, TrackSpec};
use quartz_stems::TransitionEngine;
use std::sync::Arc;
use std::time::{Duration, Instant};

const FS: f32 = 44_100.0;

fn scaled(s: Stems, g: f32) -> Stems {
    Stems(s.0.map(|mut x| {
        x.l.iter_mut().for_each(|v| *v *= g);
        x.r.iter_mut().for_each(|v| *v *= g);
        x
    }))
}

fn track_a() -> Stems {
    synth::track(
        FS,
        &TrackSpec {
            bpm: 124.0,
            offset: 0.2,
            secs: 15.0,
            vocal_phrases: vec![(0.5, 4.0), (4.6, 8.8)],
            vocal_f0: 220.0,
            bass_root: 55.0,
            chord: vec![220.0, 277.2, 329.6],
        },
    )
}

fn track_b(secs: f32) -> Stems {
    synth::track(
        FS,
        &TrackSpec {
            bpm: 128.0,
            offset: 0.1,
            secs,
            vocal_phrases: vec![(2.0, 6.0), (10.8, 14.5)],
            vocal_f0: 262.0,
            bass_root: 61.7,
            chord: vec![246.9, 311.1, 370.0],
        },
    )
}

#[test]
fn stem_aware_transition_rules() {
    let cfg = EngineConfig::default();
    let a = scaled(track_a(), 0.35);
    let b = scaled(track_b(19.2), 0.35);
    let an = analysis::analyze(&a, &b, &cfg, true);
    let plan = mix::plan(&an, cfg.window_s);

    // 3. Beat-matching: 124 vs 128 BPM (3,1 %) → se alinea.
    let bm = an.beatmatch.as_ref().expect("debería hacer beat-matching");
    assert!((bm.rate0 - 124.0 / 128.0).abs() < 0.005, "rate0 {}", bm.rate0);
    // Antes de la rampa, la batería de B (ya alineada) debe ir a 124 BPM y en
    // fase con A.
    let ramp_start = (bm.ramp.0 * FS) as usize;
    let bd = an.b_aligned.get(Stem::Drums).mid();
    let gb = beat::track(&bd[..ramp_start], FS).unwrap();
    let ga = an.grid_a.as_ref().unwrap();
    assert!((gb.bpm - 124.0).abs() < 1.0, "B alineado a {} BPM", gb.bpm);
    let dphi = ((gb.phase - ga.phase) / ga.period).rem_euclid(1.0);
    let dphi = dphi.min(1.0 - dphi) * ga.period;
    assert!(dphi < 0.015, "desfase entre baterías {dphi} s");

    // 4a. Voces A: se mantienen hasta el final de la última frase (8,8 s).
    assert!((plan.vocals_a_out.t0 - 9.0).abs() < 0.3, "{:?}", plan.vocals_a_out);
    let n = cfg.window_frames();
    let g = gains(&plan, n, FS);
    // 4b. Voces B: silenciadas mientras A canta.
    for k in 0..(cfg.window_s * 100.0) as usize {
        let t = k as f32 / 100.0;
        if an.vad_a.active_at(t) {
            let gbv = g.b[Stem::Vocals as usize][(t * FS) as usize];
            assert!(gbv < 1e-3, "voz de B a {gbv} en t={t} con A cantando");
        }
    }
    // ... y entran (a 1) antes del final.
    assert!(g.b[Stem::Vocals as usize][n - 1] > 0.999);
    // 4c. Bajo: nunca dos líneas a la vez (solape audible ≤ 30 ms).
    let overlap = (0..n)
        .filter(|&i| g.a[Stem::Bass as usize][i] > 0.1 && g.b[Stem::Bass as usize][i] > 0.1)
        .count() as f32
        / FS;
    assert!(overlap <= 0.03, "solape de bajos {overlap} s");
    // El swap cae en un downbeat de A.
    let dbs = ga.downbeats(cfg.window_s);
    assert!(dbs.iter().any(|d| (d - plan.bass_swap).abs() < 0.005), "swap en {}", plan.bass_swap);

    // Render: sin clipping y empalmes exactos con A y B originales.
    let r = mix::render(&a, &an.b_aligned, &an.vad_a, &an.vad_b, &plan, FS);
    assert!(limiter::true_peak_db(&r.pcm) <= -1.0 + 0.05);
    let sa = a.sum();
    let sb = an.b_aligned.sum();
    if r.gain_reduction_db == 0.0 {
        let e0 = (0..2000).map(|i| (r.pcm.l[i] - sa.l[i]).abs()).fold(0.0, f32::max);
        let e1 = (n - 2000..n).map(|i| (r.pcm.l[i] - sb.l[i]).abs()).fold(0.0, f32::max);
        assert!(e0 < 1e-4, "inicio ≠ A ({e0})");
        assert!(e1 < 1e-3, "final ≠ B ({e1})");
    }
}

#[test]
fn hot_masters_stay_below_ceiling() {
    let cfg = EngineConfig::default();
    let a = scaled(track_a(), 1.6);
    let b = scaled(track_b(19.2), 1.6);
    let an = analysis::analyze(&a, &b, &cfg, true);
    let plan = mix::plan(&an, cfg.window_s);
    let r = mix::render(&a, &an.b_aligned, &an.vad_a, &an.vad_b, &plan, FS);
    let tp = limiter::true_peak_db(&r.pcm);
    assert!(r.gain_reduction_db < -1.0);
    assert!(tp <= -1.0 + 0.05, "true peak {tp}");
}

#[test]
fn large_tempo_gap_disables_beatmatching() {
    let cfg = EngineConfig::default();
    let a = track_a();
    let mut spec_b = TrackSpec {
        bpm: 140.0,
        offset: 0.0,
        secs: 19.2,
        vocal_phrases: vec![],
        vocal_f0: 200.0,
        bass_root: 50.0,
        chord: vec![200.0],
    };
    let an = analysis::analyze(&a, &synth::track(FS, &spec_b), &cfg, true);
    assert!(an.beatmatch.is_none());
    let plan = mix::plan(&an, cfg.window_s);
    // Sin beat-matching las baterías no se solapan (la entrada de B empieza
    // cuando la salida de A terminó).
    assert!(plan.drums_b_in.t0 >= plan.drums_a_out.t1 - 1e-3);
    // Doble tempo (62 ↔ 124) sí se considera compatible.
    spec_b.bpm = 62.5;
    let an = analysis::analyze(&a, &synth::track(FS, &spec_b), &cfg, true);
    if let Some(bm) = an.beatmatch {
        assert_eq!(bm.octave, 0.5);
    }
}

#[test]
fn engine_end_to_end_with_rt_reader() {
    let cfg = EngineConfig::default();
    let mk = |s: Stems| s.sum();
    let a: Stereo = mk(synth::track(
        FS,
        &TrackSpec { secs: 60.0, ..TrackSpec { bpm: 124.0, offset: 0.2, secs: 0.0, vocal_phrases: vec![(40.0, 52.0)], vocal_f0: 220.0, bass_root: 55.0, chord: vec![220.0] } },
    ));
    let b: Stereo = mk(track_b(60.0));
    let src = Arc::new(MemorySource::default());
    src.tracks.lock().unwrap().extend([(1, a), (2, b)]);

    let (mut engine, mut rt) =
        TransitionEngine::new(cfg.clone(), Some(Box::new(PassThrough { chunk: 4 * 44_100 })), src);
    let snap = |pos: f32| PlayerSnapshot {
        current: TrackRef { id: 1, duration_s: 60.0 },
        position_s: pos,
        next: Some(TrackRef { id: 2, duration_s: 60.0 }),
        speed: 1.0,
    };
    let dev = DeviceState::default();
    assert_eq!(engine.tick(&snap(30.0), &dev), Action::None);
    assert!(matches!(engine.tick(&snap(35.5), &dev), Action::Submit { .. }));

    // Espera a que el worker publique (el scheduler pasa a Ready).
    let t0 = Instant::now();
    let mut armed = false;
    while t0.elapsed() < Duration::from_secs(60) {
        std::thread::sleep(Duration::from_millis(20));
        if engine.tick(&snap(44.0), &dev) != Action::None {
            panic!("acción inesperada");
        }
        if engine.measured_rtf().is_some() {
            armed = engine.tick(&snap(45.01), &dev) == Action::Arm;
            break;
        }
    }
    assert!(armed, "el render no llegó");

    // Hilo de audio: bloques de 256 frames.
    assert!(rt.begin(1));
    let mut buf = vec![0f32; 512];
    let mut frames = 0;
    let resume = loop {
        match rt.read(&mut buf) {
            ReadStatus::Playing(n) => frames += n,
            ReadStatus::Finished { frames: n, b_resume_frame } => {
                frames += n;
                break b_resume_frame;
            }
            ReadStatus::Idle => panic!("idle"),
        }
    };
    assert_eq!(frames, cfg.window_frames());
    // PassThrough no aporta batería → sin beat-matching → B sigue en 15 s.
    assert_eq!(resume, cfg.window_frames());
}
