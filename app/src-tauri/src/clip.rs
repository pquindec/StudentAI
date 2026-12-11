//! Clips de voz cortos para practicar idiomas (Fase 11).
//!
//! - Graba en memoria (máx. 60 s) con el mismo stream de CoreAudio que las clases.
//! - Al parar escribe `practice/clip-<uuid>.wav` (PCM 16 bits mono, 0600) en la carpeta de datos;
//!   el backend lo transcribe y lo borra. Cancelar no escribe nada.
//! - No se puede grabar un clip mientras se graba una clase (un solo uso del micrófono).
//! - Detecta cuándo dejas de hablar (`Vad`): tras empezar a hablar, una pausa de `END_SILENCE`
//!   marca el mensaje como terminado y la app lo envía sola. Si no se oye a nadie en
//!   `NO_SPEECH`, avisa.

use crate::recorder::{self, Shared};
use cpal::SampleFormat;
use cpal::traits::{DeviceTrait, StreamTrait};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const MAX_SECONDS: u64 = 60;
/// Pausa que cuenta como «he terminado de hablar». Generosa: quien aprende un idioma se para a
/// pensar a mitad de frase.
const END_SILENCE: f32 = 2.0;
/// Sin voz en este tiempo desde que se empezó a escuchar: no hay nadie hablando.
const NO_SPEECH: f32 = 10.0;
/// Voz continuada necesaria para dar por empezado el mensaje (evita golpes y clics).
const MIN_SPEECH: f32 = 0.25;
/// Tiempo inicial para medir el ruido de fondo.
const CALIBRATION: f32 = 0.4;

#[derive(Serialize, Clone, Debug)]
pub struct ClipStatus {
    pub active: bool,
    pub elapsed_ms: u64,
    pub level: f32,
    pub heard: bool,
    /// Se alcanzó el máximo: la app debe parar y enviar el clip.
    pub full: bool,
    /// Ya se oyó voz (empezaste a hablar).
    pub speaking: bool,
    /// Dejaste de hablar: la app para y envía.
    pub ended: bool,
    /// No se oyó a nadie en los primeros segundos.
    pub no_speech: bool,
    pub error: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct ClipOut {
    pub clip: String,
    pub duration_ms: u64,
    pub heard: bool,
}

/// Detector de voz por energía con umbral adaptado al ruido de fondo del micrófono.
pub struct Vad {
    rate: f32,
    frames: u64,
    calib_sum: f32,
    calib_n: u32,
    threshold: f32,
    voiced_run: u64,
    started: bool,
    last_voice: u64,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum VadState {
    Waiting,
    Speaking,
    Ended,
    NoSpeech,
}

impl Vad {
    pub fn new(rate: u32) -> Self {
        Self {
            rate: rate.max(1) as f32,
            frames: 0,
            calib_sum: 0.0,
            calib_n: 0,
            threshold: 0.03,
            voiced_run: 0,
            started: false,
            last_voice: 0,
        }
    }

    fn secs(&self, frames: u64) -> f32 {
        frames as f32 / self.rate
    }

    /// Procesa un bloque de muestras mono y devuelve el estado.
    pub fn push(&mut self, block: &[f32]) -> VadState {
        if block.is_empty() {
            return self.state();
        }
        let rms = (block.iter().map(|s| s * s).sum::<f32>() / block.len() as f32).sqrt();
        self.frames += block.len() as u64;
        if self.secs(self.frames) <= CALIBRATION {
            self.calib_sum += rms;
            self.calib_n += 1;
            let noise = self.calib_sum / self.calib_n as f32;
            self.threshold = (noise * 3.0).clamp(0.01, 0.15);
            return VadState::Waiting;
        }
        if rms > self.threshold {
            self.voiced_run += block.len() as u64;
            if self.secs(self.voiced_run) >= MIN_SPEECH {
                self.started = true;
            }
            if self.started {
                self.last_voice = self.frames;
            }
        } else {
            self.voiced_run = 0;
        }
        self.state()
    }

    pub fn state(&self) -> VadState {
        if self.started {
            if self.secs(self.frames - self.last_voice) >= END_SILENCE {
                VadState::Ended
            } else {
                VadState::Speaking
            }
        } else if self.secs(self.frames) >= NO_SPEECH {
            VadState::NoSpeech
        } else {
            VadState::Waiting
        }
    }
}

/// Estado del detector compartido con los comandos.
#[derive(Default)]
struct VadFlags {
    speaking: AtomicBool,
    ended: AtomicBool,
    no_speech: AtomicBool,
}

struct Active {
    stop: mpsc::Sender<()>,
    shared: Arc<Shared>,
    vad: Arc<VadFlags>,
    thread: JoinHandle<Result<(Vec<f32>, u32), String>>,
    started: Instant,
}

pub struct Clips {
    dir: PathBuf,
    active: Mutex<Option<Active>>,
}

/// Graba hasta que llega la orden de parar o se alcanza el máximo; devuelve las muestras.
fn run(
    device: cpal::Device,
    shared: Arc<Shared>,
    flags: Arc<VadFlags>,
    stop: mpsc::Receiver<()>,
    ready: mpsc::Sender<Result<(), String>>,
) -> Result<(Vec<f32>, u32), String> {
    let setup = (|| -> Result<_, String> {
        let supported = device
            .default_input_config()
            .map_err(|e| format!("El micrófono no ofrece una configuración válida: {e}"))?;
        let config = supported.config();
        let rate = config.sample_rate;
        let (tx, rx) = mpsc::sync_channel::<Vec<f32>>(1024);
        let stream = match supported.sample_format() {
            SampleFormat::F32 => recorder::build_stream::<f32>(&device, config, tx, shared.clone()),
            SampleFormat::I16 => recorder::build_stream::<i16>(&device, config, tx, shared.clone()),
            SampleFormat::I32 => recorder::build_stream::<i32>(&device, config, tx, shared.clone()),
            SampleFormat::U16 => recorder::build_stream::<u16>(&device, config, tx, shared.clone()),
            other => Err(format!("Formato de micrófono no compatible: {other}")),
        }?;
        stream
            .play()
            .map_err(|e| format!("No se pudo iniciar la grabación: {e}"))?;
        Ok((stream, rx, rate))
    })();
    let (stream, rx, rate) = match setup {
        Ok(v) => {
            let _ = ready.send(Ok(()));
            v
        }
        Err(e) => {
            let _ = ready.send(Err(e.clone()));
            return Err(e);
        }
    };
    let max = (MAX_SECONDS * rate as u64) as usize;
    let mut samples: Vec<f32> = Vec::with_capacity(max.min(rate as usize * 15));
    let mut vad = Vad::new(rate);
    loop {
        match stop.try_recv() {
            Ok(()) | Err(TryRecvError::Disconnected) => break,
            Err(TryRecvError::Empty) => {}
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(block) => {
                let room = max.saturating_sub(samples.len());
                samples.extend_from_slice(&block[..block.len().min(room)]);
                shared.frames.store(samples.len() as u64, Ordering::Relaxed);
                let state = vad.push(&block);
                flags
                    .speaking
                    .store(state != VadState::Waiting, Ordering::Relaxed);
                flags
                    .ended
                    .store(state == VadState::Ended, Ordering::Relaxed);
                flags
                    .no_speech
                    .store(state == VadState::NoSpeech, Ordering::Relaxed);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    drop(stream);
    Ok((samples, rate))
}

fn write_wav(path: &Path, samples: &[f32], rate: u32) -> Result<(), String> {
    let mut data = recorder::wav_header(rate, samples.len() as u64 * 2);
    data.reserve(samples.len() * 2);
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
        data.extend_from_slice(&v.to_le_bytes());
    }
    recorder::write_private(path, &data).map_err(|e| e.to_string())?;
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())
}

impl Clips {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            active: Mutex::new(None),
        }
    }

    pub fn status(&self) -> ClipStatus {
        let guard = self.active.lock().expect("clip lock");
        match guard.as_ref() {
            None => ClipStatus {
                active: false,
                elapsed_ms: 0,
                level: 0.0,
                heard: false,
                full: false,
                speaking: false,
                ended: false,
                no_speech: false,
                error: None,
            },
            Some(a) => {
                let elapsed = a.started.elapsed().as_millis() as u64;
                let peak = a.shared.peak.swap(0, Ordering::Relaxed);
                ClipStatus {
                    active: true,
                    elapsed_ms: elapsed,
                    level: f32::from_bits(peak).min(1.0),
                    heard: a.shared.heard.load(Ordering::Relaxed),
                    full: elapsed >= MAX_SECONDS * 1000,
                    speaking: a.vad.speaking.load(Ordering::Relaxed),
                    ended: a.vad.ended.load(Ordering::Relaxed),
                    no_speech: a.vad.no_speech.load(Ordering::Relaxed),
                    error: a.shared.error.lock().expect("error lock").clone(),
                }
            }
        }
    }

    pub fn start(&self, device_id: Option<&str>) -> Result<ClipStatus, String> {
        {
            let guard = self.active.lock().expect("clip lock");
            if guard.is_some() {
                return Err("Ya se está grabando un mensaje".into());
            }
        }
        let host = cpal::default_host();
        let device = recorder::find_device(&host, device_id)?;
        let shared = Arc::new(Shared::default());
        let vad = Arc::new(VadFlags::default());
        let (stop_tx, stop_rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let (s2, v2) = (shared.clone(), vad.clone());
        let thread = std::thread::Builder::new()
            .name("clip".into())
            .spawn(move || run(device, s2, v2, stop_rx, ready_tx))
            .map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                let _ = thread.join();
                return Err(e);
            }
            Err(_) => {
                let _ = stop_tx.send(());
                return Err("El micrófono no respondió".into());
            }
        }
        *self.active.lock().expect("clip lock") = Some(Active {
            stop: stop_tx,
            shared,
            vad,
            thread,
            started: Instant::now(),
        });
        Ok(self.status())
    }

    fn take(&self) -> Result<(Vec<f32>, u32, bool), String> {
        let active = self
            .active
            .lock()
            .expect("clip lock")
            .take()
            .ok_or("No hay ningún mensaje grabándose")?;
        let _ = active.stop.send(());
        let heard = active.shared.heard.load(Ordering::Relaxed);
        let (samples, rate) = active
            .thread
            .join()
            .map_err(|_| "La grabación se interrumpió".to_string())??;
        Ok((samples, rate, heard))
    }

    /// Para y guarda el clip para que el backend lo transcriba.
    pub fn stop(&self) -> Result<ClipOut, String> {
        let (samples, rate, heard) = self.take()?;
        let duration_ms = samples.len() as u64 * 1000 / rate.max(1) as u64;
        if duration_ms < 300 {
            return Err("El mensaje es demasiado corto".into());
        }
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        recorder::set_private(&self.dir);
        let clip = format!("clip-{}.wav", recorder::new_id()?);
        write_wav(&self.dir.join(&clip), &samples, rate)?;
        Ok(ClipOut {
            clip,
            duration_ms,
            heard,
        })
    }

    /// Para sin guardar nada.
    pub fn cancel(&self) {
        let _ = self.take();
    }

    pub fn is_active(&self) -> bool {
        self.active.lock().expect("clip lock").is_some()
    }

    /// Al abrir la app: borra lo que quedó de mensajes anteriores (audio sin transcribir tras un
    /// cierre brusco, o restos de whisper como `clip-….json`).
    pub fn sweep(&self) {
        if let Ok(entries) = fs::read_dir(&self.dir) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.starts_with("clip-") {
                    let _ = fs::remove_file(e.path());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_wav_is_private_pcm16() {
        let dir = std::env::temp_dir().join(format!("clip-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("clip-x.wav");
        write_wav(&p, &[0.0, 0.5, -1.0, 2.0], 16000).unwrap();
        let r = hound::WavReader::open(&p).unwrap();
        let spec = r.spec();
        assert_eq!(
            (spec.channels, spec.sample_rate, spec.bits_per_sample),
            (1, 16000, 16)
        );
        let s: Vec<i16> = r.into_samples().map(|x| x.unwrap()).collect();
        assert_eq!(s, vec![0, 16383, -32767, 32767]);
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&p).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let rest = dir.join("clip-x.16k.json");
        fs::write(&rest, "{}").unwrap();
        let other = dir.join("nota.txt");
        fs::write(&other, "x").unwrap();
        let clips = Clips::new(dir.clone());
        clips.sweep();
        assert!(!p.exists() && !rest.exists());
        assert!(other.exists()); // solo toca lo suyo
        fs::remove_dir_all(dir).unwrap();
    }

    const RATE: u32 = 16000;

    /// Alimenta el detector con `secs` segundos de una señal de amplitud `amp` en bloques de 10 ms.
    fn feed(vad: &mut Vad, secs: f32, amp: f32) -> VadState {
        let block: Vec<f32> = (0..RATE / 100)
            .map(|i| if i % 2 == 0 { amp } else { -amp })
            .collect();
        let mut state = vad.state();
        for _ in 0..(secs * 100.0).round() as usize {
            state = vad.push(&block);
        }
        state
    }

    #[test]
    fn vad_detects_end_of_speech_after_a_pause() {
        let mut vad = Vad::new(RATE);
        assert_eq!(feed(&mut vad, 0.5, 0.005), VadState::Waiting); // ruido de fondo
        assert_eq!(feed(&mut vad, 1.5, 0.2), VadState::Speaking);
        // Una pausa corta para pensar no corta el mensaje.
        assert_eq!(feed(&mut vad, 1.0, 0.005), VadState::Speaking);
        assert_eq!(feed(&mut vad, 1.0, 0.2), VadState::Speaking);
        // Una pausa larga sí.
        assert_eq!(feed(&mut vad, 2.1, 0.005), VadState::Ended);
    }

    #[test]
    fn vad_ignores_clicks_and_reports_silence() {
        let mut vad = Vad::new(RATE);
        feed(&mut vad, 0.5, 0.005);
        // Un golpe de 0,1 s no cuenta como voz.
        feed(&mut vad, 0.1, 0.5);
        assert_eq!(feed(&mut vad, 3.0, 0.005), VadState::Waiting);
        assert_eq!(feed(&mut vad, 7.0, 0.005), VadState::NoSpeech);
    }

    #[test]
    fn vad_adapts_to_a_noisy_room() {
        let mut vad = Vad::new(RATE);
        // Sala ruidosa: el ruido constante no se toma por voz…
        feed(&mut vad, 0.5, 0.03);
        assert_eq!(feed(&mut vad, 2.0, 0.03), VadState::Waiting);
        // …pero hablar más fuerte que el ruido sí.
        assert_eq!(feed(&mut vad, 1.0, 0.3), VadState::Speaking);
    }
}
