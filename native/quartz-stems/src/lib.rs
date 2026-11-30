//! Motor de transiciones "stem-aware" para Quartz.
//!
//! Flujo: el scheduler detecta `T - 25 s`, el worker decodifica las ventanas
//! `[T_A - 15 s, T_A]` y `[0, 15 s]`, separa ambas en 4 stems (ONNX), analiza
//! (VAD vocal, tempo/fase/downbeats), alinea B a A (WSOLA) y renderiza los 15 s
//! de transición **fuera del hilo de audio**. El hilo de audio sólo cambia de
//! fuente a `T - 15 s` y lee PCM ya mezclado y limitado a -1 dBTP.

pub mod analysis;
pub mod audio;
pub mod config;
pub mod dsp;
pub mod engine;
pub mod ffi;
pub mod mix;
pub mod policy;
pub mod ring;
pub mod scheduler;
pub mod separation;
pub mod splice;
#[doc(hidden)]
pub mod synth;

#[cfg(feature = "decode")]
pub mod decode;
#[cfg(feature = "resample")]
pub mod resample;

pub use audio::{Stem, Stems, Stereo};
pub use config::EngineConfig;
pub use engine::{TransitionEngine, TransitionOutcome};
