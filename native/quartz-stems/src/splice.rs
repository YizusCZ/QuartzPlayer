//! Empalme dentro del pipeline de audio del reproductor (un `AudioProcessor`
//! de ExoPlayer en Android).
//!
//! El reproductor no expone en qué frame de la pista está cada buffer que
//! pasa por los procesadores, y su decodificador no tiene por qué coincidir a
//! la muestra con el nuestro (relleno MP3/AAC, retardo del encoder). Por eso
//! el empalme se **alinea por contenido**:
//!
//! 1. `SearchA`: deja pasar A y busca en la entrada la plantilla `ta` (los
//!    primeros 0,5 s de la cola de A que decodificamos). La coincidencia da el
//!    frame exacto `s0` donde empieza la transición.
//! 2. `Play`: sustituye la entrada por la transición renderizada, 1:1. Como
//!    los primeros 1,5 s del render son idénticos a A (el plan no toca nada
//!    antes de `LEAD`), el cambio llega tarde unos cientos de ms sin que se
//!    note, con 10 ms de crossfade.
//! 3. Fin de A: si llega el fin de stream antes de agotar el render se emite
//!    lo que queda; si sobra A, se descarta.
//! 4. `WaitB`: B llega recortado unos 300 ms antes de `b_resume` (clipping de
//!    ExoPlayer, precisión de ms). Se busca la plantilla `tb`, que termina
//!    2048 frames antes de `b_resume`, y se descarta hasta ese frame exacto.
//! 5. `Done`: paso directo.
//!
//! Un `flush` fuera del límite A→B (seek del usuario) aborta: paso directo.

const DECIM: usize = 8;
const XFADE: usize = 441;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum Phase {
    Idle = 0,
    SearchA = 1,
    Play = 2,
    WaitB = 3,
    Done = 4,
    Failed = 5,
}

/// Buscador de una plantilla en un flujo mono: correlación normalizada
/// gruesa (diezmado ×8) y refinado exacto a resolución completa.
struct Matcher {
    tpl: Vec<f32>,
    /// Plantilla diezmada en dos fases (0 y DECIM/2): el desfase de
    /// diezmado entre plantilla y flujo queda en ≤ 2 muestras.
    tpl_d: Vec<f32>,
    tpl_d2: Vec<f32>,
    tpl_d_norm: f32,
    /// Flujo mono (resolución completa) desde `base`.
    hist: Vec<f32>,
    hist_d: Vec<f32>,
    base: u64,
    next_cand: usize,
    best: (f32, usize),
    /// Candidatos evaluados tras el mejor; confirma que es el pico.
    since_best: usize,
}

impl Matcher {
    fn new(tpl: Vec<f32>) -> Self {
        let tpl_d = decimate(&tpl);
        let mut tpl_d2 = decimate(&tpl[(DECIM / 2).min(tpl.len())..]);
        tpl_d2.resize(tpl_d.len(), 0.0);
        let tpl_d_norm = tpl_d.iter().map(|x| x * x).sum::<f32>().sqrt();
        Self { tpl, tpl_d, tpl_d2, tpl_d_norm, hist: Vec::new(), hist_d: Vec::new(), base: 0, next_cand: 0, best: (0.0, 0), since_best: 0 }
    }

    fn energy_ok(&self) -> bool {
        // Una plantilla casi en silencio coincide con cualquier silencio.
        self.tpl_d_norm / (self.tpl_d.len().max(1) as f32).sqrt() > 1e-3
    }

    fn reset(&mut self, base: u64) {
        self.hist.clear();
        self.hist_d.clear();
        self.base = base;
        self.next_cand = 0;
        self.best = (0.0, 0);
        self.since_best = 0;
    }

    /// Añade frames mono. Devuelve el índice global donde empieza la
    /// plantilla, si se encontró con confianza.
    fn push(&mut self, mono: &[f32]) -> Option<u64> {
        self.hist.extend_from_slice(mono);
        while self.hist_d.len() * DECIM + DECIM <= self.hist.len() {
            let i = self.hist_d.len() * DECIM;
            self.hist_d.push(self.hist[i..i + DECIM].iter().sum::<f32>() / DECIM as f32);
        }
        let lt = self.tpl_d.len();
        while self.next_cand + lt <= self.hist_d.len() {
            let c = self.next_cand;
            let w = &self.hist_d[c..c + lt];
            let (mut xy, mut xy2, mut yy) = (0f32, 0f32, 1e-12f32);
            for ((a, a2), b) in self.tpl_d.iter().zip(&self.tpl_d2).zip(w) {
                xy += a * b;
                xy2 += a2 * b;
                yy += b * b;
            }
            let ncc = xy.max(xy2) / (self.tpl_d_norm * yy.sqrt() + 1e-12);
            if ncc > self.best.0 {
                self.best = (ncc, c);
                self.since_best = 0;
            } else {
                self.since_best += 1;
            }
            self.next_cand += 1;
            // Pico claro y confirmado durante ~20 ms de candidatos.
            if self.best.0 > 0.7 && self.since_best > 110 {
                if let Some(q) = self.refine(self.best.1 * DECIM) {
                    return Some(q);
                }
                self.best = (0.0, 0);
            }
        }
        // Acotar memoria: conservar lo necesario para candidatos pendientes.
        let keep_from_d = self.next_cand.saturating_sub(2 * lt).min(self.best.1.saturating_sub(4));
        if keep_from_d > 44_100 / DECIM {
            let cut = keep_from_d * DECIM;
            self.hist.drain(..cut);
            self.hist_d.drain(..keep_from_d);
            self.base += cut as u64;
            self.next_cand -= keep_from_d;
            self.best.1 = self.best.1.saturating_sub(keep_from_d);
        }
        None
    }

    fn refine(&self, around: usize) -> Option<u64> {
        let n = self.tpl.len();
        let tn = self.tpl.iter().map(|x| x * x).sum::<f32>().sqrt();
        let mut best = (0f32, 0usize);
        for p in around.saturating_sub(2 * DECIM)..=around + 2 * DECIM {
            if p + n > self.hist.len() {
                break;
            }
            let w = &self.hist[p..p + n];
            let (mut xy, mut yy) = (0f32, 1e-12f32);
            for (a, b) in self.tpl.iter().zip(w) {
                xy += a * b;
                yy += b * b;
            }
            let ncc = xy / (tn * yy.sqrt() + 1e-12);
            if ncc > best.0 {
                best = (ncc, p);
            }
        }
        (best.0 > 0.95).then_some(self.base + best.1 as u64)
    }
}

fn decimate(x: &[f32]) -> Vec<f32> {
    x.chunks_exact(DECIM).map(|c| c.iter().sum::<f32>() / DECIM as f32).collect()
}

pub struct SpliceSetup {
    /// Transición renderizada, estéreo intercalado, a la frecuencia del stream.
    pub rendered: Vec<f32>,
    /// Cola de A (estéreo intercalado) tal como la decodificamos: `rendered`
    /// empieza en su frame 0.
    pub a_tail: Vec<f32>,
    /// Inicio de B (estéreo intercalado) desde el frame 0.
    pub b_head: Vec<f32>,
    /// Frame de B donde sigue la reproducción normal.
    pub b_resume: usize,
    /// Frame de B donde empieza el clip que el reproductor encola.
    pub b_clip_start: usize,
}

/// Frames de salida que `process` puede añadir además de los de entrada
/// (el llamador reserva `2 * (frames + MAX_EXTRA)` floats).
pub const MAX_EXTRA: usize = 8192;

pub struct Splicer {
    phase: Phase,
    rendered: Vec<f32>,
    idx: usize,
    ma: Option<Matcher>,
    mb: Option<Matcher>,
    /// Inicio de B decodificado por nosotros: puente mientras el stream real
    /// de B se alinea (nunca se deja al reproductor sin audio).
    b_head: Vec<f32>,
    /// Próximo frame de B que sale por el puente.
    cursor: usize,
    /// Frame de B donde empieza la plantilla `tb`.
    tb_start: usize,
    b_clip: usize,
    /// Correspondencia stream→B: (índice global, frame de B) de un mismo instante.
    map: Option<(u64, usize)>,
    /// Índice global del próximo frame de entrada.
    pos: u64,
    /// Inicio global del stream de B (tras el flush del límite), si se vio.
    b_start: Option<u64>,
    eos: bool,
    xfade: usize,
    max_late: usize,
    mono: Vec<f32>,
}

impl Default for Splicer {
    fn default() -> Self {
        Self {
            phase: Phase::Idle,
            rendered: Vec::new(),
            idx: 0,
            ma: None,
            mb: None,
            b_head: Vec::new(),
            cursor: 0,
            tb_start: 0,
            b_clip: 0,
            map: None,
            pos: 0,
            b_start: None,
            eos: false,
            xfade: 0,
            max_late: 0,
            mono: Vec::new(),
        }
    }
}

fn mono_of(x: &[f32], out: &mut Vec<f32>) {
    out.clear();
    out.extend(x.chunks_exact(2).map(|f| 0.5 * (f[0] + f[1])));
}

impl Splicer {
    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn arm(&mut self, s: SpliceSetup, sr: u32) -> bool {
        let a_frames = s.a_tail.len() / 2;
        let tpl_len = (sr as usize / 2).min(a_frames);
        let mut ta = Vec::new();
        mono_of(&s.a_tail[..2 * tpl_len], &mut ta);
        let ma = Matcher::new(ta);
        if !ma.energy_ok() || s.b_head.len() / 2 <= s.b_resume {
            self.finish(Phase::Failed);
            return false;
        }
        // Plantilla de B: 8192 frames que terminan 2048 antes de b_resume (dentro
        // del clip). Si no aparece, el puente sigue y se usa la cuenta de frames.
        let (l, g) = (8192usize, 2048usize);
        let mut tb_start = 0;
        let mb = if s.b_resume >= s.b_clip_start + l + g {
            tb_start = s.b_resume - l - g;
            let mut tb = Vec::new();
            mono_of(&s.b_head[2 * tb_start..2 * (tb_start + l)], &mut tb);
            let m = Matcher::new(tb);
            m.energy_ok().then_some(m)
        } else {
            None
        };
        *self = Self {
            phase: Phase::SearchA,
            rendered: s.rendered,
            ma: Some(ma),
            mb,
            b_head: s.b_head,
            cursor: s.b_resume,
            tb_start,
            b_clip: s.b_clip_start,
            max_late: (sr as f32 * 1.35) as usize,
            ..Default::default()
        };
        true
    }

    /// Fase final: se sueltan los buffers grandes (render y copia de B).
    fn finish(&mut self, phase: Phase) {
        self.phase = phase;
        self.rendered = Vec::new();
        self.b_head = Vec::new();
        self.ma = None;
        self.mb = None;
    }

    pub fn disarm(&mut self) {
        *self = Self::default();
    }

    /// Fin de stream (fin de A en una transición gapless). Devuelve lo que
    /// queda de la transición, que el procesador emite antes de terminar.
    pub fn end_of_stream(&mut self) -> Vec<f32> {
        self.eos = true;
        if self.phase == Phase::Play {
            let rest = self.rendered[2 * self.idx..].to_vec();
            self.idx = self.rendered.len() / 2;
            self.phase = Phase::WaitB;
            return rest;
        }
        Vec::new()
    }

    /// `flush` del pipeline: límite A→B (si antes hubo fin de stream) o seek.
    pub fn flush(&mut self) {
        match self.phase {
            Phase::SearchA => {
                let p = self.pos;
                if let Some(m) = self.ma.as_mut() {
                    m.reset(p);
                }
            }
            Phase::WaitB if self.eos => {
                self.eos = false;
                self.b_start = Some(self.pos);
                let p = self.pos;
                if self.map.is_none() {
                    if let Some(m) = self.mb.as_mut() {
                        m.reset(p);
                    }
                }
            }
            Phase::Play | Phase::WaitB => self.finish(Phase::Failed),
            _ => {}
        }
    }

    /// Procesa `input` (estéreo intercalado) y escribe en `out`, que debe
    /// admitir `input.len() + 2 * MAX_EXTRA` floats. Devuelve los frames escritos.
    pub fn process(&mut self, input: &[f32], out: &mut [f32]) -> usize {
        let frames = input.len() / 2;
        match self.phase {
            Phase::Idle | Phase::Done | Phase::Failed => {
                out[..2 * frames].copy_from_slice(&input[..2 * frames]);
                self.pos += frames as u64;
                frames
            }
            Phase::SearchA => {
                out[..2 * frames].copy_from_slice(&input[..2 * frames]);
                let start = self.pos;
                self.pos += frames as u64;
                let mut mono = std::mem::take(&mut self.mono);
                mono_of(input, &mut mono);
                let hit = self.ma.as_mut().and_then(|m| m.push(&mono));
                self.mono = mono;
                if let Some(q) = hit {
                    let late = self.pos - q;
                    if late as usize > self.max_late {
                        self.finish(Phase::Failed);
                        return frames;
                    }
                    // Lo de este buffer que ya pertenecía a la transición se
                    // sustituye aquí mismo, con 10 ms de crossfade.
                    let in_buf = (self.pos - q.max(start)) as usize;
                    let r0 = late as usize - in_buf;
                    let n = in_buf.min(frames);
                    let off = frames - n;
                    for k in 0..n {
                        let w = (k as f32 / XFADE as f32).min(1.0);
                        for c in 0..2 {
                            let a = out[2 * (off + k) + c];
                            let r = self.rendered[2 * (r0 + k) + c];
                            out[2 * (off + k) + c] = a + w * (r - a);
                        }
                    }
                    self.idx = r0 + n;
                    self.xfade = XFADE.saturating_sub(n);
                    self.ma = None;
                    self.phase = Phase::Play;
                }
                frames
            }
            Phase::Play => {
                let total = self.rendered.len() / 2;
                let n = frames.min(total - self.idx);
                for k in 0..n {
                    for c in 0..2 {
                        let r = self.rendered[2 * (self.idx + k) + c];
                        out[2 * k + c] = if self.xfade > 0 {
                            let w = 1.0 - self.xfade as f32 / XFADE as f32;
                            input[2 * k + c] + w * (r - input[2 * k + c])
                        } else {
                            r
                        };
                    }
                    self.xfade = self.xfade.saturating_sub(1);
                }
                // En el último medio segundo ya se busca B (por si el
                // reproductor no marca el límite de stream).
                if self.idx + n + 22_050 > total {
                    self.feed_b(&input[..2 * frames], self.pos);
                }
                self.idx += n;
                if self.idx >= total {
                    self.phase = Phase::WaitB;
                    // Lo que sobra de este buffer sigue por el puente.
                    let rest = &input[2 * n..2 * frames];
                    let start = self.pos + n as u64;
                    self.pos += frames as u64;
                    let w = self.bridge(rest, start, &mut out[2 * n..]);
                    return n + w;
                }
                self.pos += frames as u64;
                n
            }
            Phase::WaitB => {
                let start = self.pos;
                self.feed_b(&input[..2 * frames], start);
                self.pos += frames as u64;
                self.bridge(&input[..2 * frames], start, out)
            }
        }
    }

    /// Puente hacia B: emite B desde nuestra copia (`cursor`) mientras el
    /// stream real se alinea; cuando se conoce la correspondencia, consume el
    /// stream más deprisa (2:1) hasta alcanzar el cursor y pasa a directo.
    fn bridge(&mut self, input: &[f32], start: u64, out: &mut [f32]) -> usize {
        let frames = input.len() / 2;
        let avail = self.b_head.len() / 2;
        // Sin plantilla (o no apareció) y casi sin copia: cuenta de frames
        // desde el inicio del clip, si se vio el límite.
        if self.map.is_none() && self.cursor + frames + 4096 >= avail {
            match self.b_start {
                Some(b0) => self.map = Some((b0, self.b_clip)),
                None => {
                    self.finish(Phase::Done);
                    out[..2 * frames].copy_from_slice(input);
                    return frames;
                }
            }
        }
        let Some((q, f0)) = self.map else {
            let n = frames.min(avail - self.cursor);
            out[..2 * n].copy_from_slice(&self.b_head[2 * self.cursor..2 * (self.cursor + n)]);
            self.cursor += n;
            return n;
        };
        // Frame de B que trae input[0], y distancia hasta el cursor.
        let bf0 = start as i64 - q as i64 + f0 as i64;
        let d = self.cursor as i64 - bf0;
        if d == 0 {
            out[..2 * frames].copy_from_slice(input);
            self.finish(Phase::Done);
            return frames;
        }
        if d < 0 {
            // El stream va por delante: se completa con nuestra copia y directo.
            let extra = ((-d) as usize).min(MAX_EXTRA).min(avail.saturating_sub(self.cursor));
            out[..2 * extra].copy_from_slice(&self.b_head[2 * self.cursor..2 * (self.cursor + extra)]);
            out[2 * extra..2 * (extra + frames)].copy_from_slice(input);
            self.finish(Phase::Done);
            return extra + frames;
        }
        let d = d as usize;
        if d < frames {
            // El stream alcanza al cursor dentro de este buffer.
            let n = frames - d;
            out[..2 * n].copy_from_slice(&input[2 * d..]);
            self.finish(Phase::Done);
            return n;
        }
        // Stream atrasado: por cada 2 frames de entrada sale 1 de la copia.
        let n = (frames - (frames / 2).min(d)).min(avail - self.cursor);
        out[..2 * n].copy_from_slice(&self.b_head[2 * self.cursor..2 * (self.cursor + n)]);
        self.cursor += n;
        n
    }

    fn feed_b(&mut self, input: &[f32], start: u64) {
        if self.map.is_some() {
            return;
        }
        let mut mono = std::mem::take(&mut self.mono);
        mono_of(input, &mut mono);
        if let Some(m) = self.mb.as_mut() {
            if m.hist.is_empty() && m.next_cand == 0 && m.base == 0 {
                m.base = start;
            }
            if let Some(q) = m.push(&mono) {
                self.map = Some((q, self.tb_start));
            }
        }
        self.mono = mono;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synth::{self, TrackSpec};

    fn song(seed_bpm: f32, secs: f32, f0: f32) -> Vec<f32> {
        let s = synth::track(
            44_100.0,
            &TrackSpec {
                bpm: seed_bpm,
                offset: 0.13,
                secs,
                vocal_phrases: vec![(0.5, secs)],
                vocal_f0: f0,
                bass_root: 50.0,
                chord: vec![f0 * 1.5, f0 * 2.0],
            },
        )
        .sum();
        let mut v = vec![0f32; 2 * s.len()];
        s.write_interleaved(&mut v);
        v
    }

    /// Simula el pipeline: A (con `extra_a` frames de relleno distinto al
    /// nuestro) → fin de stream → flush → B recortado en `clip`.
    fn run(extra_a: isize, clip_err: isize, signal_boundary: bool) {
        let sr = 44_100usize;
        let w = 15 * sr;
        let a = song(120.0, 60.0, 220.0);
        let b = song(126.0, 40.0, 300.0);
        let a_frames = a.len() / 2;
        let tail_start = a_frames - w;
        // "Render": la cola de A tal cual, pero con el último tercio marcado
        // con un valor reconocible.
        let mut rendered = a[2 * tail_start..].to_vec();
        for (i, v) in rendered.iter_mut().enumerate() {
            if i / 2 > 2 * w / 3 {
                *v = 0.123;
            }
        }
        let b_resume = 15 * sr + 777;
        let clip = b_resume - sr * 300 / 1000;
        let mut sp = Splicer::default();
        assert!(sp.arm(
            SpliceSetup {
                rendered,
                a_tail: a[2 * tail_start..].to_vec(),
                b_head: b[..2 * 20 * sr].to_vec(),
                b_resume,
                b_clip_start: clip,
            },
            sr as u32,
        ));

        // Stream del reproductor: A desde 3 s antes de la cola.
        let a_end = (a_frames as isize + extra_a) as usize;
        let mut a_stream: Vec<f32> = a[2 * (tail_start - 3 * sr)..2 * a_frames.min(a_end)].to_vec();
        a_stream.resize(2 * (a_end - (tail_start - 3 * sr)), 0.0);
        let clip_real = (clip as isize + clip_err) as usize;
        let b_stream = &b[2 * clip_real..];

        let mut out_all: Vec<f32> = Vec::new();
        let mut out = vec![0f32; 2 * (1024 + MAX_EXTRA)];
        let mut silent_calls = 0;
        let mut feed = |sp: &mut Splicer, data: &[f32], out_all: &mut Vec<f32>, out: &mut Vec<f32>| {
            for ch in data.chunks(2 * 1024) {
                let n = sp.process(ch, out);
                // El reproductor nunca debe quedarse sin audio.
                if n == 0 {
                    silent_calls += 1;
                }
                out_all.extend_from_slice(&out[..2 * n]);
            }
        };
        feed(&mut sp, &a_stream, &mut out_all, &mut out);
        if signal_boundary {
            let rest = sp.end_of_stream();
            out_all.extend_from_slice(&rest);
            sp.flush();
        }
        feed(&mut sp, &b_stream[..2 * 5 * sr], &mut out_all, &mut out);
        assert_eq!(sp.phase(), Phase::Done, "fase final");
        assert_eq!(silent_calls, 0, "buffers sin salida");

        // 1) Antes de la cola: A intacta.
        let pre = 3 * sr;
        assert!(out_all[..2 * pre].iter().zip(&a[2 * (tail_start - 3 * sr)..]).all(|(x, y)| x == y));
        // 2) La cola dura exactamente W y termina con el render.
        let tail = &out_all[2 * pre..2 * (pre + w)];
        assert!(tail[2 * (w - 10)..].iter().all(|v| *v == 0.123));
        // 3) Justo después viene B exactamente desde b_resume, sin saltos,
        //    durante segundos (puente + stream real).
        let after = &out_all[2 * (pre + w)..];
        let n = after.len().min(2 * 3 * sr);
        assert_eq!(&after[..n], &b[2 * b_resume..2 * b_resume + n]);
    }

    #[test]
    fn exact_splice_with_boundary() {
        run(0, 0, true);
    }

    #[test]
    fn decoder_padding_differences() {
        run(-900, 0, true); // el reproductor recorta relleno: A más corta
        run(1500, 37, true); // A más larga y clip impreciso
    }

    #[test]
    fn without_boundary_signal() {
        run(0, -120, false);
    }
}
