//! Biquad de 2º orden (fórmulas RBJ "Audio EQ Cookbook"), forma directa
//! transpuesta II (mejor comportamiento numérico en f32 que la DF-I y
//! sólo 2 estados por canal).

use std::f32::consts::PI;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    LowPass,
    HighPass,
    BandPass,
    /// Campana con ganancia en dB.
    Peak(f32),
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Coefs {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
}

impl Coefs {
    pub fn new(kind: Kind, fs: f32, f0: f32, q: f32) -> Self {
        let f0 = f0.clamp(1.0, 0.49 * fs);
        let w = 2.0 * PI * f0 / fs;
        let (sw, cw) = w.sin_cos();
        let alpha = sw / (2.0 * q);
        let (b0, b1, b2, a0, a1, a2) = match kind {
            Kind::LowPass => {
                let b1 = 1.0 - cw;
                (b1 / 2.0, b1, b1 / 2.0, 1.0 + alpha, -2.0 * cw, 1.0 - alpha)
            }
            Kind::HighPass => {
                let b1 = -(1.0 + cw);
                (-b1 / 2.0, b1, -b1 / 2.0, 1.0 + alpha, -2.0 * cw, 1.0 - alpha)
            }
            Kind::BandPass => (alpha, 0.0, -alpha, 1.0 + alpha, -2.0 * cw, 1.0 - alpha),
            Kind::Peak(db) => {
                let a = 10f32.powf(db / 40.0);
                (
                    1.0 + alpha * a,
                    -2.0 * cw,
                    1.0 - alpha * a,
                    1.0 + alpha / a,
                    -2.0 * cw,
                    1.0 - alpha / a,
                )
            }
        };
        Self { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 }
    }

    /// Respuesta en magnitud |H(e^jw)| a la frecuencia `f` (para pruebas).
    pub fn magnitude(&self, fs: f32, f: f32) -> f32 {
        let w = 2.0 * PI * f / fs;
        let (s1, c1) = w.sin_cos();
        let (s2, c2) = (2.0 * w).sin_cos();
        let nr = self.b0 + self.b1 * c1 + self.b2 * c2;
        let ni = -(self.b1 * s1 + self.b2 * s2);
        let dr = 1.0 + self.a1 * c1 + self.a2 * c2;
        let di = -(self.a1 * s1 + self.a2 * s2);
        ((nr * nr + ni * ni) / (dr * dr + di * di)).sqrt()
    }
}

/// Estado de un canal.
#[derive(Clone, Copy, Debug, Default)]
pub struct Biquad {
    pub c: Coefs,
    z1: f32,
    z2: f32,
}

impl Biquad {
    pub fn new(c: Coefs) -> Self {
        Self { c, z1: 0.0, z2: 0.0 }
    }

    #[inline(always)]
    pub fn tick(&mut self, x: f32) -> f32 {
        let c = &self.c;
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }

    pub fn process(&mut self, buf: &mut [f32]) {
        for x in buf {
            *x = self.tick(*x);
        }
    }

    pub fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }
}

/// Filtro cuyo parámetro se automatiza en el tiempo (barridos HPF/LPF,
/// profundidad del dip de medios). Los coeficientes se recalculan cada
/// `BLOCK` muestras: a 44,1 kHz son 0,36 ms, por debajo de lo audible como
/// "zipper", y evita un `sin/cos/pow` por muestra.
pub struct Automated<F: FnMut(usize) -> (Kind, f32, f32)> {
    fs: f32,
    param: F,
    l: Biquad,
    r: Biquad,
}

const BLOCK: usize = 16;

impl<F: FnMut(usize) -> (Kind, f32, f32)> Automated<F> {
    /// `param(i)` devuelve `(tipo, f0, q)` para la muestra `i`.
    pub fn new(fs: f32, param: F) -> Self {
        Self { fs, param, l: Biquad::default(), r: Biquad::default() }
    }

    pub fn process(&mut self, l: &mut [f32], r: &mut [f32]) {
        let n = l.len().min(r.len());
        let mut i = 0;
        while i < n {
            let (k, f0, q) = (self.param)(i);
            let c = Coefs::new(k, self.fs, f0, q);
            self.l.c = c;
            self.r.c = c;
            let end = (i + BLOCK).min(n);
            for j in i..end {
                l[j] = self.l.tick(l[j]);
                r[j] = self.r.tick(r[j]);
            }
            i = end;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db(x: f32) -> f32 {
        20.0 * x.log10()
    }

    #[test]
    fn rbj_responses() {
        let fs = 44_100.0;
        let lp = Coefs::new(Kind::LowPass, fs, 1000.0, std::f32::consts::FRAC_1_SQRT_2);
        assert!((db(lp.magnitude(fs, 1000.0)) + 3.01).abs() < 0.05);
        assert!(db(lp.magnitude(fs, 10_000.0)) < -38.0); // 12 dB/oct
        let hp = Coefs::new(Kind::HighPass, fs, 400.0, std::f32::consts::FRAC_1_SQRT_2);
        assert!(db(hp.magnitude(fs, 50.0)) < -34.0);
        let pk = Coefs::new(Kind::Peak(-3.0), fs, 1732.0, 0.7);
        assert!((db(pk.magnitude(fs, 1732.0)) + 3.0).abs() < 0.01);
    }

    #[test]
    fn time_domain_matches_magnitude() {
        let fs = 44_100.0;
        let mut f = Biquad::new(Coefs::new(Kind::LowPass, fs, 500.0, 0.707));
        let mut peak = 0f32;
        for i in 0..44_100 {
            let y = f.tick((2.0 * PI * 5000.0 * i as f32 / fs).sin());
            if i > 4410 {
                peak = peak.max(y.abs());
            }
        }
        let expected = f.c.magnitude(fs, 5000.0);
        assert!((peak - expected).abs() < 0.01, "{peak} vs {expected}");
    }
}
