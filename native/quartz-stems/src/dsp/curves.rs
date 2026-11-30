//! Envolventes de ganancia. Todas reciben `p ∈ [0, 1]` (ya recortado) y
//! devuelven ganancia lineal.

use std::f32::consts::FRAC_PI_2;

/// Progreso normalizado de `t` dentro de `[t0, t1]`.
#[inline]
pub fn progress(t: f32, t0: f32, t1: f32) -> f32 {
    if t1 <= t0 {
        return if t >= t1 { 1.0 } else { 0.0 };
    }
    ((t - t0) / (t1 - t0)).clamp(0.0, 1.0)
}

/// Curva S de derivada nula en los extremos: evita "esquinas" audibles.
#[inline]
pub fn smoothstep(p: f32) -> f32 {
    p * p * (3.0 - 2.0 * p)
}

/// Fade-in de potencia constante (sin), -3 dB en el punto medio:
/// `fade_in(p)² + fade_out(p)² = 1` → la suma de dos señales incorreladas
/// mantiene la energía.
#[inline]
pub fn eq_power_in(p: f32) -> f32 {
    (FRAC_PI_2 * p).sin()
}

#[inline]
pub fn eq_power_out(p: f32) -> f32 {
    (FRAC_PI_2 * p).cos()
}

/// Interpolación exponencial entre dos frecuencias (barridos de filtro
/// perceptualmente lineales: cada octava dura lo mismo).
#[inline]
pub fn exp_sweep(f_start: f32, f_end: f32, p: f32) -> f32 {
    f_start * (f_end / f_start).powf(p)
}

/// Seguidor de envolvente de un polo con ataque/relajación distintos,
/// expresados en segundos para una tasa `rate` (Hz) de actualización.
pub struct Follower {
    att: f32,
    rel: f32,
    pub y: f32,
}

impl Follower {
    pub fn new(rate: f32, attack_s: f32, release_s: f32) -> Self {
        let c = |t: f32| if t <= 0.0 { 0.0 } else { (-1.0 / (t * rate)).exp() };
        Self { att: c(attack_s), rel: c(release_s), y: 0.0 }
    }

    #[inline]
    pub fn tick(&mut self, x: f32) -> f32 {
        let a = if x > self.y { self.att } else { self.rel };
        self.y = x + a * (self.y - x);
        self.y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_power_is_constant() {
        for i in 0..=100 {
            let p = i as f32 / 100.0;
            let e = eq_power_in(p).powi(2) + eq_power_out(p).powi(2);
            assert!((e - 1.0).abs() < 1e-5);
        }
    }

    #[test]
    fn sweep_endpoints() {
        assert!((exp_sweep(400.0, 20.0, 0.0) - 400.0).abs() < 1e-3);
        assert!((exp_sweep(400.0, 20.0, 1.0) - 20.0).abs() < 1e-3);
        // Punto medio geométrico
        assert!((exp_sweep(400.0, 20.0, 0.5) - (400.0f32 * 20.0).sqrt()).abs() < 0.01);
    }
}
