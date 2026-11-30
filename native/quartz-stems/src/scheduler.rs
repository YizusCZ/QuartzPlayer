//! Scheduler de pre-cálculo. Máquina de estados pura (sin hilos ni reloj
//! propio): el reproductor la alimenta con su posición cada ~100–250 ms y en
//! cada evento (seek, cambio de cola, pausa). Así es determinista y se prueba
//! sin audio real.
//!
//! ```text
//!            restante ≤ 25 s               render publicado
//!   Idle ───────────────────▶ Pending ────────────────────▶ Ready
//!    ▲  seek atrás / cola cambia │  restante ≤ 15 s sin render  │ restante ≤ 15 s
//!    └──────────(Cancel)─────────┤                              ▼
//!                                └────────▶ Fallback        Mixing
//! ```

use crate::config::EngineConfig;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrackRef {
    pub id: u64,
    pub duration_s: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct PlayerSnapshot {
    pub current: TrackRef,
    pub position_s: f32,
    pub next: Option<TrackRef>,
    /// Velocidad de reproducción (1.0 normal); afecta a la fecha límite real.
    pub speed: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    None,
    /// Encolar el trabajo de pre-cálculo. `deadline_s` = segundos de reloj de
    /// pared disponibles antes de que empiece la transición.
    Submit { a: TrackRef, b: TrackRef, deadline_s: f32 },
    Cancel,
    /// El render está listo: el hilo de audio hará el cambio de fuente en el
    /// frame `A_len − W` (lo hace solo con `RtReader::begin`).
    Arm,
    /// No llegó a tiempo (o no aplica): el reproductor hace crossfade clásico.
    Fallback,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum State {
    Idle,
    Pending { a: TrackRef, b: TrackRef },
    Ready { a: TrackRef, b: TrackRef },
    Done { a: u64 },
}

pub struct Scheduler {
    cfg: EngineConfig,
    state: State,
}

/// Histéresis para no cancelar/reenviar por jitter de posición.
const HYST_S: f32 = 2.0;

impl Scheduler {
    pub fn new(cfg: EngineConfig) -> Self {
        Self { cfg, state: State::Idle }
    }

    pub fn is_idle(&self) -> bool {
        matches!(self.state, State::Idle)
    }

    /// El worker avisa que publicó el render para (a, b).
    pub fn on_ready(&mut self, a: u64, b: u64) {
        if let State::Pending { a: pa, b: pb } = self.state {
            if pa.id == a && pb.id == b {
                self.state = State::Ready { a: pa, b: pb };
            }
        }
    }

    pub fn on_failed(&mut self) {
        if let State::Pending { a, .. } = self.state {
            self.state = State::Done { a: a.id };
        }
    }

    pub fn tick(&mut self, s: &PlayerSnapshot) -> Action {
        let w = self.cfg.window_s;
        let remaining = s.current.duration_s - s.position_s;
        let speed = s.speed.max(0.1);

        match self.state {
            State::Idle => {
                let Some(next) = s.next else { return Action::None };
                if remaining > self.cfg.trigger_s || remaining <= w {
                    return Action::None;
                }
                // Pistas muy cortas: no hay 15 s de A "libres" ni sentido en
                // gastar batería.
                if s.current.duration_s < 2.0 * w + 5.0 || next.duration_s < 2.0 * w {
                    self.state = State::Done { a: s.current.id };
                    return Action::Fallback;
                }
                self.state = State::Pending { a: s.current, b: next };
                // Medio segundo de margen para la entrega al hilo de audio.
                Action::Submit { a: s.current, b: next, deadline_s: (remaining - w) / speed - 0.5 }
            }
            State::Pending { a, b } | State::Ready { a, b } => {
                let stale = a.id != s.current.id
                    || s.next.map(|n| n.id) != Some(b.id)
                    || remaining > self.cfg.trigger_s + HYST_S;
                if stale {
                    self.state = State::Idle;
                    return Action::Cancel;
                }
                if remaining <= w {
                    let ready = matches!(self.state, State::Ready { .. });
                    self.state = State::Done { a: a.id };
                    return if ready { Action::Arm } else { Action::Fallback };
                }
                Action::None
            }
            State::Done { a } => {
                if a != s.current.id || remaining > self.cfg.trigger_s + HYST_S {
                    self.state = State::Idle;
                    return self.tick(s);
                }
                Action::None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(pos: f32, next: u64) -> PlayerSnapshot {
        PlayerSnapshot {
            current: TrackRef { id: 1, duration_s: 200.0 },
            position_s: pos,
            next: Some(TrackRef { id: next, duration_s: 180.0 }),
            speed: 1.0,
        }
    }

    #[test]
    fn happy_path() {
        let mut s = Scheduler::new(EngineConfig::default());
        assert_eq!(s.tick(&snap(100.0, 2)), Action::None);
        match s.tick(&snap(175.1, 2)) {
            Action::Submit { deadline_s, .. } => assert!((deadline_s - 9.4).abs() < 0.01),
            a => panic!("{a:?}"),
        }
        assert_eq!(s.tick(&snap(180.0, 2)), Action::None);
        s.on_ready(1, 2);
        assert_eq!(s.tick(&snap(185.0, 2)), Action::Arm);
        assert_eq!(s.tick(&snap(190.0, 2)), Action::None);
    }

    #[test]
    fn late_render_falls_back_and_queue_change_cancels() {
        let mut s = Scheduler::new(EngineConfig::default());
        assert!(matches!(s.tick(&snap(176.0, 2)), Action::Submit { .. }));
        assert_eq!(s.tick(&snap(186.0, 2)), Action::Fallback);

        let mut s = Scheduler::new(EngineConfig::default());
        assert!(matches!(s.tick(&snap(176.0, 2)), Action::Submit { .. }));
        assert_eq!(s.tick(&snap(177.0, 3)), Action::Cancel);
        assert!(matches!(s.tick(&snap(177.2, 3)), Action::Submit { b: TrackRef { id: 3, .. }, .. }));
        // Seek hacia atrás.
        assert_eq!(s.tick(&snap(120.0, 3)), Action::Cancel);
        assert!(s.is_idle());
    }
}
