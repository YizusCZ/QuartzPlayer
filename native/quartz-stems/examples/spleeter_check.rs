//! Verificación del backend Spleeter con audio real.
//!
//! ```text
//! cargo run --release --features onnx,decode --example spleeter_check -- \
//!     models/ort-nuget/runtimes/linux-x64/native/libonnxruntime.so models/spleeter4 models/audio_example.wav out/
//! ```
//! Escribe out/{vocals,drums,bass,other}.wav e imprime energía por stem,
//! error de reconstrucción y RTF.

use quartz_stems::audio::{Stem, Stereo};
use quartz_stems::decode::read_window;
use quartz_stems::separation::spleeter::{init_runtime, SpleeterOptions, SpleeterSeparator};
use quartz_stems::separation::{separate, Progress};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

fn write_wav(path: &str, s: &Stereo, sr: u32) {
    use std::io::Write;
    let n = s.len() as u32;
    let mut f = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
    let data = n * 8;
    for chunk in [
        &b"RIFF"[..],
        &(36 + data).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &3u16.to_le_bytes(),
        &2u16.to_le_bytes(),
        &sr.to_le_bytes(),
        &(sr * 8).to_le_bytes(),
        &8u16.to_le_bytes(),
        &32u16.to_le_bytes(),
        b"data",
        &data.to_le_bytes(),
    ] {
        f.write_all(chunk).unwrap();
    }
    for i in 0..s.len() {
        f.write_all(&s.l[i].to_le_bytes()).unwrap();
        f.write_all(&s.r[i].to_le_bytes()).unwrap();
    }
}

fn rms_db(s: &Stereo) -> f32 {
    let e: f64 = s.l.iter().chain(&s.r).map(|v| (*v as f64).powi(2)).sum::<f64>() / (2 * s.len()).max(1) as f64;
    10.0 * (e + 1e-20).log10() as f32
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (lib, dir, wav, out) = (&a[1], &a[2], &a[3], &a[4]);
    std::fs::create_dir_all(out).unwrap();
    init_runtime(lib);
    let t = Instant::now();
    let mut sep = SpleeterSeparator::from_dir(std::path::Path::new(dir), &SpleeterOptions::default()).unwrap();
    println!("carga + warm-up: {:.0} ms", t.elapsed().as_secs_f32() * 1e3);

    let mix = read_window(std::path::Path::new(wav), 0.0, 1000.0, 44_100).unwrap();
    let cancel = AtomicBool::new(false);
    let mut cb = |_: usize, _: usize| true;
    let t = Instant::now();
    let stems = separate(&mut sep, &mix, 0.25, Progress { cancel: &cancel, on_chunk: &mut cb }).unwrap();
    let secs = t.elapsed().as_secs_f32();
    let dur = mix.len() as f32 / 44_100.0;
    println!("separación de {dur:.1} s: {:.0} ms  (RTF {:.3})", secs * 1e3, secs / dur);
    println!("mezcla: {:.1} dB RMS", rms_db(&mix));
    for (name, st) in [("vocals", Stem::Vocals), ("drums", Stem::Drums), ("bass", Stem::Bass), ("other", Stem::Other)] {
        let s = stems.get(st);
        println!("{name:>7}: {:6.1} dB RMS", rms_db(s));
        write_wav(&format!("{out}/{name}.wav"), s, 44_100);
    }
    let sum = stems.sum();
    let err = sum.l.iter().zip(&mix.l).map(|(x, y)| (x - y).abs()).fold(0.0, f32::max);
    println!("error máx de reconstrucción: {err:.2e}");
}
