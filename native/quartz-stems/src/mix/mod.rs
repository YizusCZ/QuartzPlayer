//! Mezcla inteligente: plan de automatización por stem + render offline.

pub mod plan;
pub mod render;

pub use plan::{plan, TransitionPlan};
pub use render::{render, render_constant_power};
