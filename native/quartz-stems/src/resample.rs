//! Resampling de alta calidad (Rubato `FftFixedIn`), con el retardo del
//! filtro compensado: la salida queda alineada a la muestra con la entrada.

use crate::audio::Stereo;
use rubato::{FftFixedIn, Resampler};

/// Resampling FFT (Rubato `FftFixedIn`): sin aliasing audible y ~50× tiempo
/// real por núcleo; se compensa el retardo del filtro.
pub fn resample(x: Stereo, sr_in: u32, sr_out: u32) -> Result<Stereo, String> {
    let chunk = 1024;
    let mut rs = FftFixedIn::<f32>::new(sr_in as usize, sr_out as usize, chunk, 2, 2).map_err(|e| e.to_string())?;
    let delay = rs.output_delay();
    let expected = (x.len() as u64 * sr_out as u64 / sr_in as u64) as usize;
    let mut out = Stereo::zeros(0);
    let mut pos = 0;
    while pos < x.len() {
        let need = rs.input_frames_next();
        let end = (pos + need).min(x.len());
        let block = [x.l[pos..end].to_vec(), x.r[pos..end].to_vec()];
        let y = if end - pos == need {
            rs.process(&block, None)
        } else {
            rs.process_partial(Some(&block), None)
        }
        .map_err(|e| e.to_string())?;
        out.l.extend_from_slice(&y[0]);
        out.r.extend_from_slice(&y[1]);
        pos = end;
    }
    // Vaciar la cola del filtro.
    while out.len() < expected + delay {
        let y = rs.process_partial::<Vec<f32>>(None, None).map_err(|e| e.to_string())?;
        if y[0].is_empty() {
            break;
        }
        out.l.extend_from_slice(&y[0]);
        out.r.extend_from_slice(&y[1]);
    }
    let end = (delay + expected).min(out.len());
    Ok(Stereo { l: out.l[delay..end].to_vec(), r: out.r[delay..end].to_vec() })
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_is_aligned() {
        let x: Vec<f32> = (0..48_000).map(|i| (i as f32 * 0.02).sin() * 0.5).collect();
        let s = Stereo { l: x.clone(), r: x.clone() };
        let y = resample(resample(s, 48_000, 44_100).unwrap(), 44_100, 48_000).unwrap();
        assert!((y.len() as i64 - 48_000).abs() <= 2);
        let err = (2000..46_000).map(|i| (y.l[i] - x[i]).abs()).fold(0.0, f32::max);
        assert!(err < 2e-3, "error {err}");
    }
}
