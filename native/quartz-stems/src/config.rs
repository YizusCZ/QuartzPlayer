//! Parámetros del motor. Todos los tiempos en segundos salvo que se indique.

#[derive(Clone, Debug)]
pub struct EngineConfig {
    /// Frecuencia de trabajo de todo el pipeline (modelo, mezcla y salida).
    pub sample_rate: u32,
    /// Duración de la transición y de cada ventana extraída.
    pub window_s: f32,
    /// Momento en que se dispara el pre-cálculo (restante de A).
    pub trigger_s: f32,
    /// RTF máximo aceptado: 30 s de audio deben procesarse en < 7,5 s.
    pub max_rtf: f32,
    /// Por debajo de este nivel de batería (sin cargar) sólo crossfade clásico.
    pub min_battery: f32,
    /// Diferencia relativa de BPM a partir de la cual no se hace beat-matching.
    pub max_tempo_diff: f32,
    /// Techo del limitador true-peak.
    pub ceiling_dbtp: f32,
    /// Chunk de inferencia (muestras por canal) y solapamiento (fracción).
    pub chunk: usize,
    pub overlap: f32,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            sample_rate: 44_100,
            window_s: 15.0,
            trigger_s: 25.0,
            max_rtf: 0.25,
            min_battery: 0.15,
            max_tempo_diff: 0.08,
            ceiling_dbtp: -1.0,
            // 7,8 s es el segmento de entrenamiento de HTDemucs; con 25 % de
            // solapamiento una ventana de 15 s son 3 llamadas al grafo.
            chunk: 343_980,
            overlap: 0.25,
        }
    }
}

impl EngineConfig {
    pub fn window_frames(&self) -> usize {
        (self.window_s * self.sample_rate as f32).round() as usize
    }

    /// Presupuesto de tiempo de pared para separar + analizar + renderizar.
    pub fn budget_s(&self) -> f32 {
        2.0 * self.window_s * self.max_rtf
    }
}
