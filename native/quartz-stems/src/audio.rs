//! Tipos de buffer. Todo el procesamiento offline usa estéreo planar
//! (un `Vec<f32>` por canal) porque así lo esperan los modelos y es amigable
//! con la vectorización; el hilo de audio recibe intercalado.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stem {
    Vocals = 0,
    Drums = 1,
    Bass = 2,
    Other = 3,
}

impl Stem {
    pub const ALL: [Stem; 4] = [Stem::Vocals, Stem::Drums, Stem::Bass, Stem::Other];
}

#[derive(Clone, Debug, Default)]
pub struct Stereo {
    pub l: Vec<f32>,
    pub r: Vec<f32>,
}

impl Stereo {
    pub fn zeros(n: usize) -> Self {
        Self { l: vec![0.0; n], r: vec![0.0; n] }
    }

    pub fn from_interleaved(x: &[f32]) -> Self {
        let n = x.len() / 2;
        let mut s = Self::zeros(n);
        for i in 0..n {
            s.l[i] = x[2 * i];
            s.r[i] = x[2 * i + 1];
        }
        s
    }

    pub fn write_interleaved(&self, out: &mut [f32]) {
        for (i, f) in out.chunks_exact_mut(2).enumerate().take(self.len()) {
            f[0] = self.l[i];
            f[1] = self.r[i];
        }
    }

    pub fn len(&self) -> usize {
        self.l.len()
    }

    pub fn is_empty(&self) -> bool {
        self.l.is_empty()
    }

    /// Suma media (L+R)/2, usada para análisis.
    pub fn mid(&self) -> Vec<f32> {
        self.l.iter().zip(&self.r).map(|(a, b)| 0.5 * (a + b)).collect()
    }

    pub fn add_scaled(&mut self, o: &Stereo, g: f32) {
        for (a, b) in self.l.iter_mut().zip(&o.l) {
            *a += g * b;
        }
        for (a, b) in self.r.iter_mut().zip(&o.r) {
            *a += g * b;
        }
    }

    pub fn peak(&self) -> f32 {
        self.l.iter().chain(&self.r).fold(0.0f32, |m, x| m.max(x.abs()))
    }
}

/// Los 4 stems de una ventana, indexados por [`Stem`].
#[derive(Clone, Debug)]
pub struct Stems(pub [Stereo; 4]);

impl Stems {
    pub fn zeros(n: usize) -> Self {
        Self(std::array::from_fn(|_| Stereo::zeros(n)))
    }

    pub fn get(&self, s: Stem) -> &Stereo {
        &self.0[s as usize]
    }

    pub fn get_mut(&mut self, s: Stem) -> &mut Stereo {
        &mut self.0[s as usize]
    }

    pub fn len(&self) -> usize {
        self.0[0].len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn sum(&self) -> Stereo {
        let mut out = Stereo::zeros(self.len());
        for s in &self.0 {
            out.add_scaled(s, 1.0);
        }
        out
    }
}

pub fn db_to_lin(db: f32) -> f32 {
    10f32.powf(db / 20.0)
}

pub fn lin_to_db(x: f32) -> f32 {
    20.0 * x.max(1e-12).log10()
}
