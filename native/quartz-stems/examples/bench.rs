//! Benchmark y prueba auditiva del pipeline completo.
//!
//! ```text
//! cargo run --release --example bench                        # pistas sintéticas, separador oráculo
//! cargo run --release --features onnx,decode --example bench -- \
//!     --model htdemucs.onnx --a cancion_a.flac --b cancion_b.flac --out mezcla.wav --runs 5
//! ```
//! Imprime p50/p95 por etapa, RTF, RAM pico (VmHWM) y true-peak; con `--out`
//! escribe el WAV (float32) de la transición para escucharla.

use quartz_stems::analysis;
use quartz_stems::audio::{Stems, Stereo};
use quartz_stems::config::EngineConfig;
use quartz_stems::dsp::limiter::true_peak_db;
use quartz_stems::mix;
use quartz_stems::separation::{self, Progress, SepError, Separator};
use quartz_stems::synth::{self, TrackSpec};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

/// Separador "oráculo" para medir todo menos la red: devuelve los stems
/// verdaderos de las pistas sintéticas (indexados por longitud de entrada).
struct Oracle {
    a: Stems,
    b: Stems,
    a_mix_len: usize,
}

struct OracleChunk<'a> {
    o: &'a Oracle,
    is_a: bool,
    pos: usize,
    chunk: usize,
}

impl Separator for OracleChunk<'_> {
    fn chunk_len(&self) -> usize {
        self.chunk
    }
    fn separate_chunk(&mut self, mix: &Stereo) -> Result<Stems, SepError> {
        let src = if self.is_a { &self.o.a } else { &self.o.b };
        let hop = (self.chunk as f32 * 0.75) as usize;
        let start = self.pos as isize - (self.chunk - hop) as isize;
        self.pos += hop;
        let mut out = Stems::zeros(mix.len());
        for (k, st) in out.0.iter_mut().enumerate() {
            for j in 0..mix.len() {
                let i = start + j as isize;
                if i >= 0 && (i as usize) < src.len() {
                    st.l[j] = src.0[k].l[i as usize];
                    st.r[j] = src.0[k].r[i as usize];
                }
            }
        }
        let _ = self.o.a_mix_len;
        Ok(out)
    }
    fn name(&self) -> &str {
        "oracle"
    }
}

fn vm_hwm_mb() -> f32 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with("VmHWM")).map(|l| l.to_string()))
        .and_then(|l| l.split_whitespace().nth(1).and_then(|v| v.parse::<f32>().ok()))
        .map(|kb| kb / 1024.0)
        .unwrap_or(0.0)
}

fn write_wav(path: &str, s: &Stereo, sr: u32) -> std::io::Result<()> {
    use std::io::Write;
    let n = s.len() as u32;
    let data = n * 2 * 4;
    let mut f = std::io::BufWriter::new(std::fs::File::create(path)?);
    f.write_all(b"RIFF")?;
    f.write_all(&(36 + data).to_le_bytes())?;
    f.write_all(b"WAVEfmt ")?;
    f.write_all(&16u32.to_le_bytes())?;
    f.write_all(&3u16.to_le_bytes())?; // IEEE float
    f.write_all(&2u16.to_le_bytes())?;
    f.write_all(&sr.to_le_bytes())?;
    f.write_all(&(sr * 8).to_le_bytes())?;
    f.write_all(&8u16.to_le_bytes())?;
    f.write_all(&32u16.to_le_bytes())?;
    f.write_all(b"data")?;
    f.write_all(&data.to_le_bytes())?;
    for i in 0..s.len() {
        f.write_all(&s.l[i].to_le_bytes())?;
        f.write_all(&s.r[i].to_le_bytes())?;
    }
    Ok(())
}

fn pct(v: &mut [f32], p: f32) -> f32 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[((v.len() - 1) as f32 * p).round() as usize]
}

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter().position(|x| x == name).and_then(|i| a.get(i + 1).cloned())
}

fn main() {
    let cfg = EngineConfig::default();
    let fs = cfg.sample_rate as f32;
    let runs: usize = arg("--runs").and_then(|r| r.parse().ok()).unwrap_or(5);
    let b_secs = cfg.window_s * (1.0 + cfg.max_tempo_diff) + 3.0;

    // Entradas: archivos reales (feature decode) o sintéticas.
    let (mix_a, mix_b, truth) = match (arg("--a"), arg("--b")) {
        #[cfg(feature = "decode")]
        (Some(a), Some(b)) => {
            use quartz_stems::decode::read_window;
            let dur = |p: &str| -> f32 {
                // Duración por decodificación completa (sólo para el bench).
                read_window(std::path::Path::new(p), 0.0, 10_000.0, cfg.sample_rate).unwrap().len() as f32 / fs
            };
            let da = dur(&a);
            let t = Instant::now();
            let xa = read_window(std::path::Path::new(&a), da - cfg.window_s, cfg.window_s, cfg.sample_rate).unwrap();
            let xb = read_window(std::path::Path::new(&b), 0.0, b_secs, cfg.sample_rate).unwrap();
            println!("decode (A cola + B inicio): {:.1} ms", t.elapsed().as_secs_f32() * 1e3);
            (xa, xb, None)
        }
        _ => {
            let a = synth::track(fs, &TrackSpec { bpm: 124.0, offset: 0.2, secs: cfg.window_s, vocal_phrases: vec![(0.5, 4.0), (4.6, 8.8)], vocal_f0: 220.0, bass_root: 55.0, chord: vec![220.0, 277.2, 329.6] });
            let b = synth::track(fs, &TrackSpec { bpm: 128.0, offset: 0.1, secs: b_secs, vocal_phrases: vec![(2.0, 6.0), (10.8, 14.5)], vocal_f0: 262.0, bass_root: 61.7, chord: vec![246.9, 311.1, 370.0] });
            (a.sum(), b.sum(), Some((a, b)))
        }
    };

    #[cfg(feature = "onnx")]
    let mut model: Option<Box<dyn Separator>> = arg("--model").map(|p| {
        let t = Instant::now();
        let m = quartz_stems::separation::onnx::OnnxSeparator::from_file(&p, &Default::default()).expect("modelo");
        println!("carga + warm-up del modelo: {:.0} ms", t.elapsed().as_secs_f32() * 1e3);
        Box::new(m) as Box<dyn Separator>
    });
    #[cfg(not(feature = "onnx"))]
    let mut model: Option<Box<dyn Separator>> = None;

    let mut t_sep = Vec::new();
    let mut t_an = Vec::new();
    let mut t_mix = Vec::new();
    let mut t_tot = Vec::new();
    let mut last = None;
    for _ in 0..runs {
        let cancel = AtomicBool::new(false);
        let mut ok = |_: usize, _: usize| true;
        let t0 = Instant::now();
        let (sa, sb) = match (&mut model, &truth) {
            (Some(m), _) => (
                separation::separate(m.as_mut(), &mix_a, cfg.overlap, Progress { cancel: &cancel, on_chunk: &mut ok }).unwrap(),
                separation::separate(m.as_mut(), &mix_b, cfg.overlap, Progress { cancel: &cancel, on_chunk: &mut ok }).unwrap(),
            ),
            (None, Some((a, b))) => {
                let o = Oracle { a: a.clone(), b: b.clone(), a_mix_len: mix_a.len() };
                let chunk = 4 * 44_100;
                let sa = separation::separate(&mut OracleChunk { o: &o, is_a: true, pos: 0, chunk }, &mix_a, 0.25, Progress { cancel: &cancel, on_chunk: &mut ok }).unwrap();
                let sb = separation::separate(&mut OracleChunk { o: &o, is_a: false, pos: 0, chunk }, &mix_b, 0.25, Progress { cancel: &cancel, on_chunk: &mut ok }).unwrap();
                (sa, sb)
            }
            (None, None) => panic!("archivos reales requieren --model"),
        };
        let t1 = Instant::now();
        let an = analysis::analyze(&sa, &sb, &cfg, true);
        let plan = mix::plan(&an, cfg.window_s);
        let t2 = Instant::now();
        let r = mix::render(&sa, &an.b_aligned, &an.vad_a, &an.vad_b, &plan, fs);
        let t3 = Instant::now();
        t_sep.push((t1 - t0).as_secs_f32() * 1e3);
        t_an.push((t2 - t1).as_secs_f32() * 1e3);
        t_mix.push((t3 - t2).as_secs_f32() * 1e3);
        t_tot.push((t3 - t0).as_secs_f32() * 1e3);
        last = Some((r, an, plan));
    }
    let audio_s = (mix_a.len() + mix_b.len()) as f32 / fs;
    let (r, an, plan) = last.unwrap();
    println!("runs: {runs}   audio procesado: {audio_s:.1} s");
    for (name, v) in [("separación", &mut t_sep), ("análisis+WSOLA", &mut t_an), ("render+limitador", &mut t_mix), ("total", &mut t_tot)] {
        println!("{name:>18}: p50 {:8.1} ms   p95 {:8.1} ms", pct(v, 0.5), pct(v, 0.95));
    }
    let p95 = pct(&mut t_tot, 0.95) / 1e3;
    println!("RTF p95: {:.3} (objetivo < {:.2})", p95 / audio_s, cfg.max_rtf);
    println!("RAM pico (VmHWM): {:.1} MB", vm_hwm_mb());
    println!("true-peak salida: {:.2} dBTP (techo {:.1}), reducción máx {:.2} dB", true_peak_db(&r.pcm), cfg.ceiling_dbtp, r.gain_reduction_db);
    println!(
        "BPM A {:?}  B {:?}  beat-matching {:?}",
        an.grid_a.as_ref().map(|g| g.bpm),
        an.grid_b.as_ref().map(|g| g.bpm),
        an.beatmatch.as_ref().map(|b| b.rate0)
    );
    println!("plan: swap de bajo {:.2} s, voz A sale {:.2} s, voz B entra {:.2} s", plan.bass_swap, plan.vocals_a_out.t0, plan.vocals_b_in.t0);
    if let Some(out) = arg("--out") {
        write_wav(&out, &r.pcm, cfg.sample_rate).unwrap();
        println!("WAV: {out}");
    }
}
