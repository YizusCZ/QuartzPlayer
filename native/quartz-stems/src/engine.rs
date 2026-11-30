//! Orquestación: scheduler + política + worker de inferencia + lector RT.
//!
//! Hilos:
//! * **Control** (el del reproductor/UI): llama a [`TransitionEngine::tick`].
//! * **Worker** (`quartz-stems`, prioridad baja / `SCHED_IDLE` en Linux,
//!   `THREAD_PRIORITY_BACKGROUND` en Android): decodifica, separa, analiza y
//!   renderiza; publica el resultado en un [`Mailbox`].
//! * **Audio** (callback de AAudio/PipeWire): usa [`RtReader`], que nunca
//!   bloquea, asigna ni libera memoria.

use crate::analysis;
use crate::audio::Stereo;
use crate::config::EngineConfig;
use crate::mix;
use crate::policy::{DeviceState, Mode, Policy, Reason};
use crate::ring::{Consumer, Mailbox, Producer, Spsc};
use crate::scheduler::{Action, PlayerSnapshot, Scheduler, TrackRef};
use crate::separation::{self, Progress, SepError, Separator};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Fuente de PCM: en Linux, `decode::SymphoniaSource`; en Android puede ser
/// un decodificador MediaCodec que entrega PCM por JNI.
pub trait PcmSource: Send + Sync {
    /// Lee `[start_s, start_s + len_s)` de la pista `id` como estéreo a `sr`.
    fn read(&self, id: u64, start_s: f32, len_s: f32, sr: u32) -> Result<Stereo, String>;
}

#[derive(Clone, Debug, Default)]
pub struct Report {
    pub decode_ms: f32,
    pub separate_ms: f32,
    pub analysis_ms: f32,
    pub render_ms: f32,
    pub total_ms: f32,
    /// Tiempo total / segundos de audio procesados (A + B).
    pub rtf: f32,
    pub audio_s: f32,
    pub bpm_a: Option<f32>,
    pub bpm_b: Option<f32>,
    pub beatmatched: bool,
    pub gain_reduction_db: f32,
}

pub struct TransitionOutcome {
    pub a_id: u64,
    pub b_id: u64,
    /// PCM intercalado estéreo listo para el sink.
    pub pcm: Vec<f32>,
    /// Frame de B donde continúa la reproducción normal.
    pub b_resume_frame: usize,
    pub mode: Mode,
    pub reason: Reason,
    pub report: Report,
}

struct Job {
    a: TrackRef,
    b: TrackRef,
    mode: Mode,
    reason: Reason,
    deadline: Instant,
    cancel: Arc<AtomicBool>,
}

enum Msg {
    Job(Job),
    Stop,
}

/// Eventos que el worker devuelve al hilo de control.
pub enum Event {
    Ready { a: u64, b: u64, rtf: f32 },
    Failed { a: u64, error: String },
}

pub struct TransitionEngine {
    cfg: EngineConfig,
    scheduler: Scheduler,
    policy: Policy,
    has_model: bool,
    tx: Sender<Msg>,
    events: Receiver<Event>,
    cancel: Option<Arc<AtomicBool>>,
    worker: Option<JoinHandle<()>>,
}

impl TransitionEngine {
    pub fn new(
        cfg: EngineConfig,
        separator: Option<Box<dyn Separator>>,
        source: Arc<dyn PcmSource>,
    ) -> (Self, RtReader) {
        let mailbox: Arc<Mailbox<TransitionOutcome>> = Arc::new(Mailbox::default());
        let (retire_tx, retire_rx) = Spsc::new::<Box<TransitionOutcome>>(8);
        let (tx, rx) = mpsc::channel();
        let (ev_tx, ev_rx) = mpsc::channel();
        let has_model = separator.is_some();
        let worker = {
            let cfg = cfg.clone();
            let mailbox = mailbox.clone();
            std::thread::Builder::new()
                .name("quartz-stems".into())
                .spawn(move || worker_loop(cfg, separator, source, mailbox, retire_rx, rx, ev_tx))
                .expect("no se pudo crear el worker")
        };
        let reader = RtReader { mailbox, retire: retire_tx, current: None, pending_retire: None, pos: 0 };
        let engine = Self {
            policy: Policy::new(cfg.clone()),
            scheduler: Scheduler::new(cfg.clone()),
            cfg,
            has_model,
            tx,
            events: ev_rx,
            cancel: None,
            worker: Some(worker),
        };
        (engine, reader)
    }

    /// Llamar periódicamente desde el hilo del reproductor. Devuelve la
    /// acción que el reproductor debe ejecutar (sólo `Arm`/`Fallback` le
    /// importan; el resto se gestiona aquí dentro).
    pub fn tick(&mut self, snap: &PlayerSnapshot, device: &DeviceState) -> Action {
        while let Ok(ev) = self.events.try_recv() {
            match ev {
                Event::Ready { a, b, rtf } => {
                    self.policy.record_rtf(rtf);
                    self.scheduler.on_ready(a, b);
                }
                Event::Failed { .. } => self.scheduler.on_failed(),
            }
        }
        let action = self.scheduler.tick(snap);
        match &action {
            Action::Submit { a, b, deadline_s } => {
                let (mode, reason) = self.policy.decide(device, self.has_model);
                let cancel = Arc::new(AtomicBool::new(false));
                self.cancel = Some(cancel.clone());
                let deadline = Instant::now() + Duration::from_secs_f32(deadline_s.max(0.0));
                let _ = self.tx.send(Msg::Job(Job { a: *a, b: *b, mode, reason, deadline, cancel }));
            }
            Action::Cancel => {
                if let Some(c) = self.cancel.take() {
                    c.store(true, Ordering::Relaxed);
                }
            }
            _ => {}
        }
        action
    }

    pub fn config(&self) -> &EngineConfig {
        &self.cfg
    }

    pub fn measured_rtf(&self) -> Option<f32> {
        self.policy.rtf()
    }
}

impl Drop for TransitionEngine {
    fn drop(&mut self) {
        if let Some(c) = &self.cancel {
            c.store(true, Ordering::Relaxed);
        }
        let _ = self.tx.send(Msg::Stop);
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
    }
}

fn ms(t: Instant) -> f32 {
    t.elapsed().as_secs_f32() * 1000.0
}

/// Ejecuta un trabajo completo de forma síncrona (lo usan el worker, la FFI
/// y los benchmarks).
pub fn run_job(
    cfg: &EngineConfig,
    sep: Option<&mut dyn Separator>,
    a: &Stereo,
    b: &Stereo,
    mode: Mode,
    deadline: Option<Instant>,
    cancel: &AtomicBool,
) -> Result<(Vec<f32>, usize, Mode, Report), String> {
    let fs = cfg.sample_rate as f32;
    let n = cfg.window_frames();
    let t_all = Instant::now();
    let mut report = Report { audio_s: (a.len() + b.len()) as f32 / fs, ..Default::default() };

    let fallback = |report: &mut Report| {
        let bn = Stereo { l: b.l[..n.min(b.len())].to_vec(), r: b.r[..n.min(b.len())].to_vec() };
        let t = Instant::now();
        let r = mix::render_constant_power(a, &bn, fs, cfg.ceiling_dbtp);
        report.render_ms = ms(t);
        report.gain_reduction_db = r.gain_reduction_db;
        let mut pcm = vec![0f32; 2 * r.pcm.len()];
        r.pcm.write_interleaved(&mut pcm);
        (pcm, r.pcm.len())
    };

    let (Mode::StemAware { beatmatch }, Some(sep)) = (mode, sep) else {
        let (pcm, resume) = fallback(&mut report);
        report.total_ms = ms(t_all);
        report.rtf = report.total_ms / 1000.0 / report.audio_s;
        return Ok((pcm, resume, Mode::ConstantPower, report));
    };

    // Separación con vigilancia de fecha límite: tras cada chunk se proyecta
    // el tiempo restante; si no llega, se aborta y se cae al crossfade.
    let whole = sep.whole_signal();
    let t = Instant::now();
    let total_chunks_hint = 2.0;
    let mut sep_one = |x: &Stereo, part: f32| -> Result<crate::Stems, SepError> {
        let start = Instant::now();
        let mut cb = |done: usize, total: usize| -> bool {
            let Some(dl) = deadline else { return true };
            let frac = (part + done as f32 / total as f32) / total_chunks_hint;
            let elapsed = t.elapsed().as_secs_f32().max(start.elapsed().as_secs_f32());
            // Proyección lineal + 15 % para análisis y render.
            let projected = elapsed / frac.max(1e-3) * 1.15;
            Instant::now() + Duration::from_secs_f32((projected - elapsed).max(0.0)) < dl
        };
        separation::separate(&mut *sep, x, cfg.overlap, Progress { cancel, on_chunk: &mut cb })
    };
    // A y B van juntos en una sola pasada: la unión cae al final de A y al
    // principio de B, donde sus ganancias en la mezcla son 0.
    let stems = if whole {
        let mut ab = a.clone();
        ab.l.extend_from_slice(&b.l);
        ab.r.extend_from_slice(&b.r);
        sep_one(&ab, 0.0).map(|s| {
            let split = |x: &Stereo| {
                (
                    Stereo { l: x.l[..a.len()].to_vec(), r: x.r[..a.len()].to_vec() },
                    Stereo { l: x.l[a.len()..].to_vec(), r: x.r[a.len()..].to_vec() },
                )
            };
            let parts: Vec<(Stereo, Stereo)> = s.0.iter().map(split).collect();
            let sa = crate::Stems(std::array::from_fn(|i| parts[i].0.clone()));
            let sb = crate::Stems(std::array::from_fn(|i| parts[i].1.clone()));
            (sa, sb)
        })
    } else {
        sep_one(a, 0.0).and_then(|sa| sep_one(b, 1.0).map(|sb| (sa, sb)))
    };
    let (sa, sb) = match stems {
        Ok(s) => s,
        Err(SepError::Cancelled) if !cancel.load(Ordering::Relaxed) => {
            let (pcm, resume) = fallback(&mut report);
            report.total_ms = ms(t_all);
            return Ok((pcm, resume, Mode::ConstantPower, report));
        }
        Err(e) => return Err(e.to_string()),
    };
    report.separate_ms = ms(t);

    let t = Instant::now();
    let an = analysis::analyze(&sa, &sb, cfg, beatmatch);
    let plan = mix::plan(&an, cfg.window_s);
    report.analysis_ms = ms(t);
    report.bpm_a = an.grid_a.as_ref().map(|g| g.bpm);
    report.bpm_b = an.grid_b.as_ref().map(|g| g.bpm);
    report.beatmatched = an.beatmatch.is_some();

    let t = Instant::now();
    let r = mix::render(&sa, &an.b_aligned, &an.vad_a, &an.vad_b, &plan, fs);
    let mut pcm = vec![0f32; 2 * r.pcm.len()];
    r.pcm.write_interleaved(&mut pcm);
    report.render_ms = ms(t);
    report.gain_reduction_db = r.gain_reduction_db;
    report.total_ms = ms(t_all);
    report.rtf = report.total_ms / 1000.0 / report.audio_s;
    Ok((pcm, an.b_resume_frame, mode, report))
}

#[allow(clippy::too_many_arguments)]
fn worker_loop(
    cfg: EngineConfig,
    mut separator: Option<Box<dyn Separator>>,
    source: Arc<dyn PcmSource>,
    mailbox: Arc<Mailbox<TransitionOutcome>>,
    mut retire: Consumer<Box<TransitionOutcome>>,
    rx: Receiver<Msg>,
    events: Sender<Event>,
) {
    lower_priority();
    let sr = cfg.sample_rate;
    let w = cfg.window_s;
    // B se decodifica más largo: el beat-matching puede consumir hasta +8 %
    // y desplazar hasta un compás.
    let b_len = w * (1.0 + cfg.max_tempo_diff) + 3.0;
    loop {
        // Libera lo que el hilo de audio devolvió.
        while retire.pop().is_some() {}
        let job = match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(Msg::Job(j)) => j,
            Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => continue,
        };
        if job.cancel.load(Ordering::Relaxed) {
            continue;
        }
        let t = Instant::now();
        let read = source
            .read(job.a.id, job.a.duration_s - w, w, sr)
            .and_then(|a| source.read(job.b.id, 0.0, b_len, sr).map(|b| (a, b)));
        let (a, b) = match read {
            Ok(x) => x,
            Err(error) => {
                let _ = events.send(Event::Failed { a: job.a.id, error });
                continue;
            }
        };
        let decode_ms = ms(t);
        let sep: Option<&mut dyn Separator> = separator.as_deref_mut().map(|s| s as &mut dyn Separator);
        // Un pánico en el pipeline no debe matar el worker: se reporta como
        // fallo y el scheduler cae al crossfade clásico.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_job(&cfg, sep, &a, &b, job.mode, Some(job.deadline), &job.cancel)
        }))
        .unwrap_or_else(|_| Err("pánico en el pipeline".into()));
        match result {
            Ok((pcm, b_resume_frame, mode, mut report)) if !job.cancel.load(Ordering::Relaxed) => {
                report.decode_ms = decode_ms;
                report.total_ms += decode_ms;
                report.rtf = report.total_ms / 1000.0 / report.audio_s;
                let rtf = report.rtf;
                let reason = if mode == job.mode { job.reason } else { Reason::Deadline };
                let out = TransitionOutcome { a_id: job.a.id, b_id: job.b.id, pcm, b_resume_frame, mode, reason, report };
                // Si había uno viejo sin consumir, se libera aquí (worker).
                drop(mailbox.put(Box::new(out)));
                let _ = events.send(Event::Ready { a: job.a.id, b: job.b.id, rtf });
            }
            Ok(_) => {}
            Err(error) => {
                let _ = events.send(Event::Failed { a: job.a.id, error });
            }
        }
    }
}

fn lower_priority() {
    #[cfg(target_os = "linux")]
    unsafe {
        // nice +10 para el hilo actual (en Linux setpriority con PID 0 y
        // PRIO_PROCESS afecta sólo al hilo que llama). En Android el hilo
        // Kotlin que llame a la FFI ya debe ir con THREAD_PRIORITY_BACKGROUND.
        extern "C" {
            fn setpriority(which: i32, who: u32, prio: i32) -> i32;
        }
        setpriority(0, 0, 10);
    }
}

/// Lado de tiempo real. Vive en el callback de audio.
pub struct RtReader {
    mailbox: Arc<Mailbox<TransitionOutcome>>,
    retire: Producer<Box<TransitionOutcome>>,
    current: Option<Box<TransitionOutcome>>,
    pending_retire: Option<Box<TransitionOutcome>>,
    pos: usize,
}

pub enum ReadStatus {
    /// Se escribieron `n` frames de la transición.
    Playing(usize),
    /// Transición terminada tras `n` frames: el sink continúa con B en
    /// `b_resume_frame`.
    Finished { frames: usize, b_resume_frame: usize },
    Idle,
}

impl RtReader {
    /// Llamar exactamente cuando el sink va a reproducir el frame
    /// `A_len − W` de A. Devuelve `false` si no hay render para esa pista
    /// (el sink sigue con A normal y ya habrá recibido `Fallback`).
    pub fn begin(&mut self, a_id: u64) -> bool {
        self.flush_retire();
        match self.mailbox.take() {
            Some(t) if t.a_id == a_id => {
                self.current = Some(t);
                self.pos = 0;
                true
            }
            Some(stale) => {
                self.retire_box(stale);
                false
            }
            None => false,
        }
    }

    /// Copia PCM intercalado. Sin locks, sin allocations, sin liberar.
    pub fn read(&mut self, out: &mut [f32]) -> ReadStatus {
        self.flush_retire();
        let Some(cur) = self.current.as_ref() else { return ReadStatus::Idle };
        let n = (cur.pcm.len() - self.pos).min(out.len()) & !1;
        out[..n].copy_from_slice(&cur.pcm[self.pos..self.pos + n]);
        self.pos += n;
        if self.pos >= cur.pcm.len() {
            let resume = cur.b_resume_frame;
            let done = self.current.take().unwrap();
            self.retire_box(done);
            ReadStatus::Finished { frames: n / 2, b_resume_frame: resume }
        } else {
            ReadStatus::Playing(n / 2)
        }
    }

    fn retire_box(&mut self, b: Box<TransitionOutcome>) {
        if let Err(b) = self.retire.push(b) {
            // Cola llena (no debería pasar): se reintenta en la próxima
            // llamada en vez de liberar en el hilo de audio.
            self.pending_retire = Some(b);
        }
    }

    fn flush_retire(&mut self) {
        if let Some(b) = self.pending_retire.take() {
            if let Err(b) = self.retire.push(b) {
                self.pending_retire = Some(b);
            }
        }
    }
}

/// Fuente en memoria (pruebas, benchmarks y FFI con PCM ya decodificado).
#[derive(Default)]
pub struct MemorySource {
    pub tracks: Mutex<Vec<(u64, Stereo)>>,
}

impl PcmSource for MemorySource {
    fn read(&self, id: u64, start_s: f32, len_s: f32, sr: u32) -> Result<Stereo, String> {
        let g = self.tracks.lock().map_err(|e| e.to_string())?;
        let (_, s) = g.iter().find(|(i, _)| *i == id).ok_or("pista desconocida")?;
        let a = ((start_s.max(0.0) * sr as f32) as usize).min(s.len());
        let b = (a + (len_s * sr as f32) as usize).min(s.len());
        Ok(Stereo { l: s.l[a..b].to_vec(), r: s.r[a..b].to_vec() })
    }
}
