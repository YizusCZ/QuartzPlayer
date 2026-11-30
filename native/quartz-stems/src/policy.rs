//! Degradación elegante: decide cuánto trabajo hacer según el dispositivo y
//! el rendimiento medido en transiciones anteriores.

use crate::config::EngineConfig;

/// Mismos niveles que `PowerManager.THERMAL_STATUS_*` en Android. En Linux se
/// deriva de `/sys/class/thermal` (ver `ThermalLevel::from_celsius`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum ThermalLevel {
    None = 0,
    Light = 1,
    Moderate = 2,
    Severe = 3,
    Critical = 4,
    Emergency = 5,
    Shutdown = 6,
}

impl ThermalLevel {
    pub fn from_android(v: i32) -> Self {
        match v {
            i32::MIN..=0 => Self::None,
            1 => Self::Light,
            2 => Self::Moderate,
            3 => Self::Severe,
            4 => Self::Critical,
            5 => Self::Emergency,
            _ => Self::Shutdown,
        }
    }

    pub fn from_celsius(c: f32) -> Self {
        match c {
            c if c < 70.0 => Self::None,
            c if c < 80.0 => Self::Light,
            c if c < 88.0 => Self::Moderate,
            _ => Self::Severe,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct DeviceState {
    /// 0..1, `None` en escritorio sin batería.
    pub battery: Option<f32>,
    pub charging: bool,
    pub thermal: ThermalLevel,
    /// Modo ahorro de energía del sistema.
    pub power_saver: bool,
}

impl Default for DeviceState {
    fn default() -> Self {
        Self { battery: None, charging: true, thermal: ThermalLevel::None, power_saver: false }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// Pipeline completo: separación + beat-matching opcional.
    StemAware { beatmatch: bool },
    /// Crossfade de potencia constante sobre las mezclas.
    ConstantPower,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Ok,
    LowBattery,
    PowerSaver,
    Thermal,
    SlowRtf,
    NoModel,
    TrackTooShort,
    Deadline,
    Error,
}

pub struct Policy {
    cfg: EngineConfig,
    /// RTF suavizado (EWMA α = 0,5) de las últimas transiciones.
    rtf_ewma: Option<f32>,
    /// Transiciones restantes en modo degradado tras un RTF malo; luego se
    /// reintenta (el throttling suele ser transitorio).
    cooldown: u32,
}

impl Policy {
    pub fn new(cfg: EngineConfig) -> Self {
        Self { cfg, rtf_ewma: None, cooldown: 0 }
    }

    pub fn decide(&mut self, d: &DeviceState, has_model: bool) -> (Mode, Reason) {
        if !has_model {
            return (Mode::ConstantPower, Reason::NoModel);
        }
        if let Some(b) = d.battery {
            if b < self.cfg.min_battery && !d.charging {
                return (Mode::ConstantPower, Reason::LowBattery);
            }
        }
        if d.power_saver && !d.charging {
            return (Mode::ConstantPower, Reason::PowerSaver);
        }
        if d.thermal >= ThermalLevel::Moderate {
            return (Mode::ConstantPower, Reason::Thermal);
        }
        if self.cooldown > 0 {
            self.cooldown -= 1;
            return (Mode::ConstantPower, Reason::SlowRtf);
        }
        // Con calor ligero se omite el WSOLA (lo más prescindible).
        let beatmatch = d.thermal < ThermalLevel::Light;
        (Mode::StemAware { beatmatch }, Reason::Ok)
    }

    /// Registra el RTF real de una transición completada.
    pub fn record_rtf(&mut self, rtf: f32) {
        let e = match self.rtf_ewma {
            Some(prev) => 0.5 * prev + 0.5 * rtf,
            None => rtf,
        };
        self.rtf_ewma = Some(e);
        if e > self.cfg.max_rtf {
            self.cooldown = 3;
        }
    }

    pub fn rtf(&self) -> Option<f32> {
        self.rtf_ewma
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn degrades() {
        let mut p = Policy::new(EngineConfig::default());
        let mut d = DeviceState { battery: Some(0.10), charging: false, ..Default::default() };
        assert_eq!(p.decide(&d, true).1, Reason::LowBattery);
        d.charging = true;
        assert_eq!(p.decide(&d, true).0, Mode::StemAware { beatmatch: true });
        d.thermal = ThermalLevel::Light;
        assert_eq!(p.decide(&d, true).0, Mode::StemAware { beatmatch: false });
        d.thermal = ThermalLevel::Severe;
        assert_eq!(p.decide(&d, true).1, Reason::Thermal);
        d.thermal = ThermalLevel::None;
        p.record_rtf(0.4);
        for _ in 0..3 {
            assert_eq!(p.decide(&d, true).1, Reason::SlowRtf);
        }
        assert_eq!(p.decide(&d, true).1, Reason::Ok);
    }
}
