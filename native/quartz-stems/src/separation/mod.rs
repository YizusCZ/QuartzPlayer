//! Separación en 4 stems por chunks con overlap-add.
//!
//! El driver [`separate`] es independiente del backend: trocea la ventana en
//! chunks del tamaño fijo que pide el modelo (formas estáticas → NNAPI/QNN
//! pueden compilar el grafo una sola vez), pondera cada salida con una
//! ventana de Hann y normaliza por la suma de pesos. Así los bordes de cada
//! chunk (donde el modelo ve contexto truncado y suele producir artefactos)
//! pesan casi cero y no hay clics en las uniones.
//!
//! Al final se inyecta el residuo `mezcla − Σ stems` en `other`: con todas
//! las ganancias a 1 la suma de stems reconstruye la pista **exacta**, de
//! modo que la mezcla inteligente no altera el sonido fuera de los tramos
//! donde realmente se reequilibran stems.

#[cfg(feature = "onnx")]
pub mod onnx;
#[cfg(feature = "onnx")]
pub mod spleeter;
#[cfg(feature = "onnx")]
pub mod stft;

use crate::audio::{Stem, Stems, Stereo};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug)]
pub enum SepError {
    Cancelled,
    Backend(String),
}

impl std::fmt::Display for SepError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SepError::Cancelled => write!(f, "cancelado"),
            SepError::Backend(e) => write!(f, "backend: {e}"),
        }
    }
}

impl std::error::Error for SepError {}

pub trait Separator: Send {
    /// Muestras por canal que el grafo espera en cada llamada.
    fn chunk_len(&self) -> usize;
    /// Separa exactamente `chunk_len()` muestras por canal.
    fn separate_chunk(&mut self, mix: &Stereo) -> Result<Stems, SepError>;
    fn name(&self) -> &str;
    /// El backend procesa la señal completa de una vez (sin chunks ni OLA).
    fn whole_signal(&self) -> bool {
        false
    }
}

pub struct Progress<'a> {
    pub cancel: &'a AtomicBool,
    /// Llamado tras cada chunk con (hechos, total). Si devuelve `false` se
    /// aborta (p. ej. el RTF proyectado ya no llega a la fecha límite).
    pub on_chunk: &'a mut dyn FnMut(usize, usize) -> bool,
}

fn hann(n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * (i as f32 + 0.5) / n as f32).cos())
        .collect()
}

pub fn separate(
    sep: &mut dyn Separator,
    mix: &Stereo,
    overlap: f32,
    progress: Progress<'_>,
) -> Result<Stems, SepError> {
    let n = mix.len();
    if sep.whole_signal() {
        if progress.cancel.load(Ordering::Relaxed) {
            return Err(SepError::Cancelled);
        }
        let mut out = sep.separate_chunk(mix)?;
        add_residual(&mut out, mix);
        (progress.on_chunk)(1, 1);
        return Ok(out);
    }
    let c = sep.chunk_len();
    let hop = ((c as f32 * (1.0 - overlap)) as usize).max(1);
    let pad = c - hop; // cada muestra real queda lejos de un borde de chunk
    let total = n + 2 * pad;
    let starts: Vec<usize> = (0..).map(|k| k * hop).take_while(|&s| s < total - pad).collect();

    let w = hann(c);
    let mut out = Stems::zeros(n);
    let mut wsum = vec![0f32; n];
    let mut buf = Stereo::zeros(c);

    for (k, &s) in starts.iter().enumerate() {
        if progress.cancel.load(Ordering::Relaxed) {
            return Err(SepError::Cancelled);
        }
        // Copia del chunk con relleno de ceros fuera de la ventana real.
        for j in 0..c {
            let src = (s + j) as isize - pad as isize;
            let (l, r) = if src >= 0 && (src as usize) < n {
                (mix.l[src as usize], mix.r[src as usize])
            } else {
                (0.0, 0.0)
            };
            buf.l[j] = l;
            buf.r[j] = r;
        }
        let stems = sep.separate_chunk(&buf)?;
        for j in 0..c {
            let dst = (s + j) as isize - pad as isize;
            if dst < 0 || dst as usize >= n {
                continue;
            }
            let d = dst as usize;
            wsum[d] += w[j];
            for st in 0..4 {
                out.0[st].l[d] += w[j] * stems.0[st].l[j];
                out.0[st].r[d] += w[j] * stems.0[st].r[j];
            }
        }
        if !(progress.on_chunk)(k + 1, starts.len()) {
            return Err(SepError::Cancelled);
        }
    }

    for d in 0..n {
        let g = 1.0 / wsum[d].max(1e-4);
        for st in out.0.iter_mut() {
            st.l[d] *= g;
            st.r[d] *= g;
        }
    }

    add_residual(&mut out, mix);
    Ok(out)
}

/// Residuo → other (reconstrucción perfecta con ganancias unitarias).
fn add_residual(out: &mut Stems, mix: &Stereo) {
    let sum = out.sum();
    let other = out.get_mut(Stem::Other);
    for d in 0..mix.len().min(sum.len()) {
        other.l[d] += mix.l[d] - sum.l[d];
        other.r[d] += mix.r[d] - sum.r[d];
    }
}

/// Backend trivial (todo a `other`): pruebas y modo degradado.
pub struct PassThrough {
    pub chunk: usize,
}

impl Separator for PassThrough {
    fn chunk_len(&self) -> usize {
        self.chunk
    }
    fn separate_chunk(&mut self, mix: &Stereo) -> Result<Stems, SepError> {
        let mut s = Stems::zeros(mix.len());
        *s.get_mut(Stem::Other) = mix.clone();
        Ok(s)
    }
    fn name(&self) -> &str {
        "passthrough"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::Stem;
    use std::sync::atomic::AtomicBool;

    /// Separador "imperfecto" que reparte con ganancias distintas por chunk:
    /// sirve para comprobar que el OLA no deja discontinuidades.
    struct Wobbly {
        k: usize,
    }
    impl Separator for Wobbly {
        fn chunk_len(&self) -> usize {
            4096
        }
        fn separate_chunk(&mut self, mix: &Stereo) -> Result<Stems, SepError> {
            self.k += 1;
            let g = if self.k % 2 == 0 { 0.7 } else { 0.4 };
            let mut s = Stems::zeros(mix.len());
            let mut v = mix.clone();
            v.l.iter_mut().for_each(|x| *x *= g);
            v.r.iter_mut().for_each(|x| *x *= g);
            *s.get_mut(Stem::Vocals) = v;
            Ok(s)
        }
        fn name(&self) -> &str {
            "wobbly"
        }
    }

    #[test]
    fn overlap_add_reconstructs_and_is_smooth() {
        let n = 50_000;
        let x: Vec<f32> = (0..n).map(|i| (i as f32 * 0.013).sin() * 0.5).collect();
        let mix = Stereo { l: x.clone(), r: x.clone() };
        let cancel = AtomicBool::new(false);
        let mut calls = 0;
        let mut cb = |_: usize, _: usize| {
            calls += 1;
            true
        };
        let st = separate(&mut Wobbly { k: 0 }, &mix, 0.25, Progress { cancel: &cancel, on_chunk: &mut cb }).unwrap();
        // 1) Reconstrucción exacta gracias al residuo.
        let sum = st.sum();
        let err = sum.l.iter().zip(&x).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
        assert!(err < 1e-5);
        // 2) La ganancia efectiva del stem vocal varía suavemente (sin saltos
        //    de chunk): derivada de la ganancia acotada.
        let v = &st.get(Stem::Vocals).l;
        let max_step = (1..n)
            .filter(|&i| x[i].abs() > 0.3 && x[i - 1].abs() > 0.3)
            .map(|i| (v[i] / x[i] - v[i - 1] / x[i - 1]).abs())
            .fold(0.0, f32::max);
        assert!(max_step < 0.003, "salto de ganancia {max_step}");
        assert!(calls >= 15);
    }
}
