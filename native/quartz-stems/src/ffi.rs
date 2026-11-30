//! Superficie nativa:
//! * C ABI (`qs_*`) para Linux (reproductor nativo con PipeWire/CPAL o
//!   cualquier host en C/C++).
//! * JNI para Android (`expo.modules.quartzstems.StemsNative`).
//!
//! Ambas exponen la operación bloqueante "renderizar transición" sobre PCM ya
//! decodificado; el host la llama desde su propio hilo de fondo. El modelo se
//! carga una sola vez y se cachea.

use crate::audio::Stereo;
use crate::config::EngineConfig;
use crate::engine::{run_job, Report};
use crate::policy::{DeviceState, Mode, Policy, ThermalLevel};
use crate::separation::Separator;
use crate::splice::Splicer;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

struct Cached {
    path: String,
    sep: Box<dyn Separator>,
}

static MODEL: Mutex<Option<Cached>> = Mutex::new(None);
static POLICY: Mutex<Option<Policy>> = Mutex::new(None);

#[cfg(feature = "onnx")]
fn load_model(path: &str) -> Option<Box<dyn Separator>> {
    crate::separation::onnx::OnnxSeparator::from_file(path, &crate::separation::onnx::OnnxOptions::default())
        .map(|s| Box::new(s) as Box<dyn Separator>)
        .map_err(|e| eprintln!("quartz-stems: no se pudo cargar {path}: {e}"))
        .ok()
}

#[cfg(not(feature = "onnx"))]
fn load_model(_path: &str) -> Option<Box<dyn Separator>> {
    None
}

pub struct FfiResult {
    pub pcm: Vec<f32>,
    pub b_resume_frame: usize,
    pub stem_aware: bool,
    pub report: Report,
}

pub fn render_blocking(a: &[f32], b: &[f32], sr: u32, model_path: &str, device: DeviceState) -> Result<FfiResult, String> {
    let cfg = EngineConfig { sample_rate: sr, ..Default::default() };
    let a = Stereo::from_interleaved(a);
    let b = Stereo::from_interleaved(b);
    if a.len() < cfg.window_frames() || b.len() < cfg.window_frames() {
        return Err("ventanas más cortas que la transición".into());
    }

    let mut model = MODEL.lock().map_err(|e| e.to_string())?;
    if !model_path.is_empty() && model.as_ref().map(|m| m.path.as_str()) != Some(model_path) {
        *model = load_model(model_path).map(|sep| Cached { path: model_path.into(), sep });
    }
    let mut policy = POLICY.lock().map_err(|e| e.to_string())?;
    let policy = policy.get_or_insert_with(|| Policy::new(cfg.clone()));
    let (mode, _reason) = policy.decide(&device, model.is_some());

    let cancel = AtomicBool::new(false);
    let sep = model.as_mut().map(|m| m.sep.as_mut() as &mut dyn Separator);
    let (pcm, b_resume_frame, used, report) = run_job(&cfg, sep, &a, &b, mode, None, &cancel)?;
    policy.record_rtf(report.rtf);
    Ok(FfiResult { pcm, b_resume_frame, stem_aware: used != Mode::ConstantPower, report })
}

// ---------------------------------------------------------------- C ABI --

#[repr(C)]
pub struct QsInfo {
    pub frames: u64,
    pub b_resume_frame: u64,
    pub stem_aware: i32,
    pub bpm_a: f32,
    pub bpm_b: f32,
    pub rtf: f32,
    pub total_ms: f32,
}

/// Renderiza la transición. `a`/`b` son PCM estéreo intercalado a `sr`;
/// `out` debe tener capacidad para `out_cap` floats (≥ 2·sr·15).
/// `battery` < 0 ⇒ sin batería. Devuelve 0 si todo fue bien.
///
/// # Safety
/// Punteros válidos para las longitudes indicadas; `model_path` C-string o nulo.
#[no_mangle]
pub unsafe extern "C" fn qs_render_transition(
    a: *const f32,
    a_len: usize,
    b: *const f32,
    b_len: usize,
    sr: u32,
    model_path: *const std::ffi::c_char,
    battery: f32,
    charging: i32,
    thermal: i32,
    out: *mut f32,
    out_cap: usize,
    info: *mut QsInfo,
) -> i32 {
    let r = std::panic::catch_unwind(|| {
        let a = std::slice::from_raw_parts(a, a_len);
        let b = std::slice::from_raw_parts(b, b_len);
        let path = if model_path.is_null() {
            String::new()
        } else {
            std::ffi::CStr::from_ptr(model_path).to_string_lossy().into_owned()
        };
        let device = DeviceState {
            battery: (battery >= 0.0).then_some(battery),
            charging: charging != 0,
            thermal: ThermalLevel::from_android(thermal),
            power_saver: false,
        };
        render_blocking(a, b, sr, &path, device)
    });
    match r {
        Ok(Ok(res)) => {
            if res.pcm.len() > out_cap {
                return -2;
            }
            std::ptr::copy_nonoverlapping(res.pcm.as_ptr(), out, res.pcm.len());
            if !info.is_null() {
                *info = QsInfo {
                    frames: (res.pcm.len() / 2) as u64,
                    b_resume_frame: res.b_resume_frame as u64,
                    stem_aware: res.stem_aware as i32,
                    bpm_a: res.report.bpm_a.unwrap_or(0.0),
                    bpm_b: res.report.bpm_b.unwrap_or(0.0),
                    rtf: res.report.rtf,
                    total_ms: res.report.total_ms,
                };
            }
            0
        }
        Ok(Err(_)) => -1,
        Err(_) => -3,
    }
}

// --------------------------------------------------------------- móvil --

/// Resultado de [`render_for_stream`], todo a la frecuencia del stream.
pub struct StreamRender {
    pub rendered: Vec<f32>,
    pub b_resume: usize,
    pub stem_aware: bool,
    pub report: Report,
}

/// Renderiza la transición para un stream a `sr` Hz. `a_tail` son los
/// últimos `W` s de A y `b_head` el inicio de B (estéreo intercalado, `sr`).
/// El modelo trabaja a 44,1 kHz: si hace falta se remuestrea a la entrada y
/// el render se devuelve a `sr`, con la duración exacta de `a_tail`.
pub fn render_for_stream(a_tail: &[f32], b_head: &[f32], sr: u32, device: DeviceState) -> Result<StreamRender, String> {
    const MODEL_SR: u32 = 44_100;
    let cfg = EngineConfig::default();
    let w_frames = a_tail.len() / 2;
    let mut a = Stereo::from_interleaved(a_tail);
    let mut b = Stereo::from_interleaved(b_head);
    #[cfg(feature = "resample")]
    if sr != MODEL_SR {
        a = crate::resample::resample(a, sr, MODEL_SR)?;
        b = crate::resample::resample(b, sr, MODEL_SR)?;
    }
    #[cfg(not(feature = "resample"))]
    if sr != MODEL_SR {
        return Err("frecuencia distinta de 44,1 kHz sin feature resample".into());
    }
    if a.len() < cfg.window_frames() || b.len() < cfg.window_frames() {
        return Err("ventanas más cortas que la transición".into());
    }
    // Exactamente W s de A: el render debe empezar donde empieza `a_tail`.
    let extra = a.len() - cfg.window_frames();
    a.l.drain(..extra);
    a.r.drain(..extra);

    let load_ms = acquire_model()?;
    let mut model = MODEL.lock().map_err(|e| e.to_string())?;
    let mut policy = POLICY.lock().map_err(|e| e.to_string())?;
    let policy = policy.get_or_insert_with(|| Policy::new(cfg.clone()));
    let (mode, _) = policy.decide(&device, model.is_some());
    let cancel = AtomicBool::new(false);
    let sep = model.as_mut().map(|m| m.sep.as_mut() as &mut dyn Separator);
    let result = run_job(&cfg, sep, &a, &b, mode, None, &cancel);
    drop(model);
    release_model();
    let (pcm, resume44, used, mut report) = result?;
    report.decode_ms = load_ms as f32; // en móvil: tiempo de carga del modelo

    let mut out = Stereo::from_interleaved(&pcm);
    #[cfg(feature = "resample")]
    if sr != MODEL_SR {
        out = crate::resample::resample(out, MODEL_SR, sr)?;
    }
    out.l.resize(w_frames, 0.0);
    out.r.resize(w_frames, 0.0);
    let mut rendered = vec![0f32; 2 * w_frames];
    out.write_interleaved(&mut rendered);
    let b_resume = (resume44 as f64 * sr as f64 / MODEL_SR as f64).round() as usize;
    Ok(StreamRender { rendered, b_resume, stem_aware: used != Mode::ConstantPower, report })
}

/// Carpeta del modelo. El modelo **no** queda residente: se carga al
/// preparar cada transición y se libera al terminar (unos 150–200 MB menos
/// mientras sólo se escucha música).
static MODEL_DIR: Mutex<Option<String>> = Mutex::new(None);

#[cfg(feature = "onnx")]
fn open_spleeter(dir: &str, threads: usize) -> Result<Box<dyn Separator>, String> {
    use crate::separation::spleeter::{init_runtime, SpleeterOptions, SpleeterSeparator};
    init_runtime("libonnxruntime.so");
    let opts = SpleeterOptions { threads: threads.max(1), ..Default::default() };
    SpleeterSeparator::from_dir(std::path::Path::new(dir), &opts)
        .map(|s| Box::new(s) as Box<dyn Separator>)
        .map_err(|e| e.to_string())
}

/// Comprueba que el modelo de `dir` abre y lo deja configurado.
#[cfg(feature = "onnx")]
pub fn load_spleeter(dir: &str, _dylib: &str, threads: usize) -> Result<(), String> {
    drop(open_spleeter(dir, threads)?);
    *MODEL_DIR.lock().map_err(|e| e.to_string())? = Some(dir.into());
    Ok(())
}

/// Abre el modelo para una transición (si hay carpeta configurada).
fn acquire_model() -> Result<u64, String> {
    #[cfg(feature = "onnx")]
    {
        let dir = MODEL_DIR.lock().map_err(|e| e.to_string())?.clone();
        let mut m = MODEL.lock().map_err(|e| e.to_string())?;
        if m.is_none() {
            if let Some(dir) = dir {
                let t = std::time::Instant::now();
                let threads = std::thread::available_parallelism().map(|n| n.get().clamp(2, 6) - 1).unwrap_or(3);
                *m = Some(Cached { path: dir.clone(), sep: open_spleeter(&dir, threads)? });
                return Ok(t.elapsed().as_millis() as u64);
            }
        }
    }
    Ok(0)
}

fn release_model() {
    if let Ok(mut m) = MODEL.lock() {
        *m = None;
    }
}

pub fn model_loaded() -> bool {
    MODEL_DIR.lock().map(|m| m.is_some()).unwrap_or(false) || MODEL.lock().map(|m| m.is_some()).unwrap_or(false)
}

/// Empalme compartido entre el módulo (que lo arma) y el procesador de audio
/// del reproductor (que lo ejecuta).
pub static SPLICER: Mutex<Option<Splicer>> = Mutex::new(None);

pub fn splicer<R>(f: impl FnOnce(&mut Splicer) -> R) -> R {
    let mut g = SPLICER.lock().unwrap_or_else(|p| p.into_inner());
    f(g.get_or_insert_with(Splicer::default))
}

// ------------------------------------------------------------------ JNI --

#[cfg(target_os = "android")]
mod android {
    use super::*;
    use crate::splice::{Phase, SpliceSetup};
    use jni::objects::{JClass, JFloatArray, JLongArray, JString};
    use jni::sys::{jboolean, jfloat, jfloatArray, jint, jlong, jstring, JNI_FALSE, JNI_TRUE};
    use jni::JNIEnv;

    fn floats(env: &mut JNIEnv, arr: &JFloatArray) -> jni::errors::Result<Vec<f32>> {
        let n = env.get_array_length(arr)? as usize;
        let mut v = vec![0f32; n];
        env.get_float_array_region(arr, 0, &mut v)?;
        Ok(v)
    }

    fn new_floats(env: &mut JNIEnv, v: &[f32]) -> jfloatArray {
        match env.new_float_array(v.len() as i32) {
            Ok(a) => {
                let _ = env.set_float_array_region(&a, 0, v);
                a.into_raw()
            }
            Err(_) => std::ptr::null_mut(),
        }
    }

    // ---- expo.modules.quartzstems.StemsNative ----

    /// Devuelve null si cargó bien, o el mensaje de error.
    #[no_mangle]
    pub extern "system" fn Java_expo_modules_quartzstems_StemsNative_loadModel<'l>(
        mut env: JNIEnv<'l>,
        _c: JClass<'l>,
        dir: JString<'l>,
        threads: jint,
    ) -> jstring {
        let dir: String = env.get_string(&dir).map(|s| s.into()).unwrap_or_default();
        let r = std::panic::catch_unwind(|| load_spleeter(&dir, "libonnxruntime.so", threads as usize))
            .unwrap_or_else(|_| Err("pánico al cargar el modelo".into()));
        match r {
            Ok(()) => std::ptr::null_mut(),
            Err(e) => env.new_string(e).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut()),
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_expo_modules_quartzstems_StemsNative_isModelLoaded(_e: JNIEnv, _c: JClass) -> jboolean {
        if model_loaded() {
            JNI_TRUE
        } else {
            JNI_FALSE
        }
    }

    /// `meta` (long[9]): frames, bResume, stemAware, bpmA·100, bpmB·100,
    /// totalMs, beatmatched, separateMs, loadMs (carga del modelo).
    #[no_mangle]
    #[allow(clippy::too_many_arguments)]
    pub extern "system" fn Java_expo_modules_quartzstems_StemsNative_render<'l>(
        mut env: JNIEnv<'l>,
        _c: JClass<'l>,
        a_tail: JFloatArray<'l>,
        b_head: JFloatArray<'l>,
        sr: jint,
        battery: jfloat,
        charging: jboolean,
        thermal: jint,
        meta: JLongArray<'l>,
    ) -> jfloatArray {
        let run = |env: &mut JNIEnv<'l>| -> Result<jfloatArray, String> {
            let a = floats(env, &a_tail).map_err(|e| e.to_string())?;
            let b = floats(env, &b_head).map_err(|e| e.to_string())?;
            let device = DeviceState {
                battery: (battery >= 0.0).then_some(battery),
                charging: charging != 0,
                thermal: ThermalLevel::from_android(thermal),
                power_saver: false,
            };
            let r = std::panic::catch_unwind(|| render_for_stream(&a, &b, sr as u32, device))
                .unwrap_or_else(|_| Err("pánico en el render".into()))?;
            let m = [
                (r.rendered.len() / 2) as i64,
                r.b_resume as i64,
                r.stem_aware as i64,
                (r.report.bpm_a.unwrap_or(0.0) * 100.0) as i64,
                (r.report.bpm_b.unwrap_or(0.0) * 100.0) as i64,
                r.report.total_ms as i64,
                r.report.beatmatched as i64,
                r.report.separate_ms as i64,
                r.report.decode_ms as i64,
            ];
            env.set_long_array_region(&meta, 0, &m).map_err(|e| e.to_string())?;
            Ok(new_floats(env, &r.rendered))
        };
        match run(&mut env) {
            Ok(a) => a,
            Err(e) => {
                let _ = env.throw_new("java/lang/RuntimeException", format!("quartz-stems: {e}"));
                std::ptr::null_mut()
            }
        }
    }

    #[no_mangle]
    #[allow(clippy::too_many_arguments)]
    pub extern "system" fn Java_expo_modules_quartzstems_StemsNative_arm<'l>(
        mut env: JNIEnv<'l>,
        _c: JClass<'l>,
        rendered: JFloatArray<'l>,
        a_tail: JFloatArray<'l>,
        b_head: JFloatArray<'l>,
        b_resume: jlong,
        b_clip_start: jlong,
        sr: jint,
    ) -> jboolean {
        let (Ok(rendered), Ok(a_tail), Ok(b_head)) =
            (floats(&mut env, &rendered), floats(&mut env, &a_tail), floats(&mut env, &b_head))
        else {
            return JNI_FALSE;
        };
        let setup = SpliceSetup {
            rendered,
            a_tail,
            b_head,
            b_resume: b_resume.max(0) as usize,
            b_clip_start: b_clip_start.max(0) as usize,
        };
        if splicer(|s| s.arm(setup, sr as u32)) {
            JNI_TRUE
        } else {
            JNI_FALSE
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_expo_modules_quartzstems_StemsNative_phase(_e: JNIEnv, _c: JClass) -> jint {
        splicer(|s| s.phase() as jint)
    }

    #[no_mangle]
    pub extern "system" fn Java_expo_modules_quartzstems_StemsNative_disarm(_e: JNIEnv, _c: JClass) {
        splicer(|s| s.disarm());
    }

    // ---- expo.modules.audio.QuartzSplice (procesador en el parche de expo-audio) ----

    #[no_mangle]
    pub extern "system" fn Java_expo_modules_audio_QuartzSplice_nativeActive(_e: JNIEnv, _c: JClass) -> jboolean {
        let busy = splicer(|s| matches!(s.phase(), Phase::SearchA | Phase::Play | Phase::WaitB));
        if busy {
            JNI_TRUE
        } else {
            JNI_FALSE
        }
    }

    /// Procesa `frames` frames estéreo de `input`; escribe en `out` y devuelve
    /// los frames escritos.
    #[no_mangle]
    pub extern "system" fn Java_expo_modules_audio_QuartzSplice_nativeProcess<'l>(
        env: JNIEnv<'l>,
        _c: JClass<'l>,
        input: JFloatArray<'l>,
        frames: jint,
        out: JFloatArray<'l>,
    ) -> jint {
        let n = 2 * frames.max(0) as usize;
        let mut inp = vec![0f32; n];
        if env.get_float_array_region(&input, 0, &mut inp).is_err() {
            return -1;
        }
        // La salida puede superar a la entrada (puente hacia B).
        let mut o = vec![0f32; n + 2 * crate::splice::MAX_EXTRA];
        let w = splicer(|s| s.process(&inp, &mut o));
        if env.set_float_array_region(&out, 0, &o[..2 * w]).is_err() {
            return -1;
        }
        w as jint
    }

    #[no_mangle]
    pub extern "system" fn Java_expo_modules_audio_QuartzSplice_nativeEndOfStream<'l>(
        mut env: JNIEnv<'l>,
        _c: JClass<'l>,
    ) -> jfloatArray {
        let rest = splicer(|s| s.end_of_stream());
        if rest.is_empty() {
            return std::ptr::null_mut();
        }
        new_floats(&mut env, &rest)
    }

    #[no_mangle]
    pub extern "system" fn Java_expo_modules_audio_QuartzSplice_nativeFlush(_e: JNIEnv, _c: JClass) {
        splicer(|s| s.flush());
    }
}
