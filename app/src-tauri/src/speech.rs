//! Voz del tutor de idiomas (Fase 11) con las voces de macOS (`/usr/bin/say`), sin red.
//!
//! - El texto va por stdin (`-f -`), nunca como argumento: no se interpreta como opción.
//! - La voz solo puede ser una de las instaladas en inglés (o la del sistema), y la velocidad
//!   está acotada.
//! - Una sola locución a la vez; `stop` la corta. Listar voces tiene tiempo máximo: si el
//!   servicio de voz no responde, se ofrecen las voces habituales de macOS.

use serde::Serialize;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::{Child, Command};

const SAY: &str = "/usr/bin/say";
const MAX_CHARS: usize = 2000;
const LIST_TIMEOUT: Duration = Duration::from_secs(6);
const SPEAK_TIMEOUT: Duration = Duration::from_secs(120);
/// Voces en inglés que trae macOS (si no se pueden listar).
const FALLBACK: &[(&str, &str)] = &[
    ("Samantha", "en_US"),
    ("Daniel", "en_GB"),
    ("Karen", "en_AU"),
    ("Moira", "en_IE"),
    ("Tessa", "en_ZA"),
];

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Voice {
    pub name: String,
    pub locale: String,
}

#[derive(Default)]
pub struct Speech {
    child: Mutex<Option<Child>>,
    voices: Mutex<Option<Vec<Voice>>>,
}

/// Una línea de `say -v ?`: «Eddy (English (US))   en_US    # Hello! My name is Eddy.»
fn parse_line(line: &str) -> Option<Voice> {
    let left = line.split('#').next()?.trim_end();
    let (name, locale) = left.rsplit_once(char::is_whitespace)?;
    let (name, locale) = (name.trim(), locale.trim());
    if name.is_empty() || !locale.starts_with("en_") {
        return None;
    }
    Some(Voice {
        name: name.to_string(),
        locale: locale.to_string(),
    })
}

pub fn parse_voices(out: &str) -> Vec<Voice> {
    out.lines().filter_map(parse_line).collect()
}

fn fallback() -> Vec<Voice> {
    FALLBACK
        .iter()
        .map(|(n, l)| Voice {
            name: n.to_string(),
            locale: l.to_string(),
        })
        .collect()
}

impl Speech {
    pub async fn voices(&self) -> Vec<Voice> {
        if let Some(v) = self.voices.lock().expect("voices lock").clone() {
            return v;
        }
        let run = Command::new(SAY)
            .args(["-v", "?"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output();
        let listed = match tokio::time::timeout(LIST_TIMEOUT, run).await {
            Ok(Ok(out)) if out.status.success() => {
                parse_voices(&String::from_utf8_lossy(&out.stdout))
            }
            _ => {
                log::warn!("no se pudieron listar las voces de macOS: se usan las habituales");
                Vec::new()
            }
        };
        if listed.is_empty() {
            return fallback(); // sin guardar: se reintenta la próxima vez
        }
        *self.voices.lock().expect("voices lock") = Some(listed.clone());
        listed
    }

    pub fn stop(&self) {
        if let Some(mut c) = self.child.lock().expect("speech lock").take() {
            let _ = c.start_kill();
        }
    }

    /// Lee el texto en voz alta y espera a que termine. Devuelve `true` si se interrumpió.
    pub async fn speak(&self, text: &str, voice: Option<&str>, rate: u32) -> Result<bool, String> {
        let text = text.trim();
        if text.is_empty() {
            return Ok(false);
        }
        let text: String = text.chars().take(MAX_CHARS).collect();
        let rate = rate.clamp(90, 300);
        let mut cmd = Command::new(SAY);
        if let Some(v) = voice {
            if !self.voices().await.iter().any(|x| x.name == v) {
                return Err("Esa voz no está instalada".into());
            }
            cmd.arg("-v").arg(v);
        }
        cmd.arg("-r").arg(rate.to_string()).args(["-f", "-"]);
        self.stop(); // una locución a la vez
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("No se pudo usar la voz de macOS: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .await
                .map_err(|e| e.to_string())?;
        } // al soltar stdin, `say` sabe que el texto terminó
        let pid = child.id();
        *self.child.lock().expect("speech lock") = Some(child);
        let started = std::time::Instant::now();
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let mut guard = self.child.lock().expect("speech lock");
            let Some(c) = guard.as_mut() else {
                return Ok(true); // `stop` se la llevó
            };
            if c.id() != pid {
                return Ok(true); // empezó otra locución
            }
            match c.try_wait() {
                Ok(Some(status)) => {
                    guard.take();
                    return if status.success() {
                        Ok(false)
                    } else {
                        Err("La voz de macOS no pudo leer el texto".into())
                    };
                }
                Ok(None) if started.elapsed() > SPEAK_TIMEOUT => {
                    let _ = c.start_kill();
                    guard.take();
                    return Err("La voz de macOS no respondió".into());
                }
                Ok(None) => {}
                Err(e) => return Err(e.to_string()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_english_voices_only() {
        let out = "Albert              en_US    # Hello! My name is Albert.\n\
                   Eddy (English (UK)) en_GB    # Hello! My name is Eddy.\n\
                   Mónica              es_ES    # ¡Hola! Me llamo Mónica.\n\
                   basura\n";
        assert_eq!(
            parse_voices(out),
            vec![
                Voice {
                    name: "Albert".into(),
                    locale: "en_US".into()
                },
                Voice {
                    name: "Eddy (English (UK))".into(),
                    locale: "en_GB".into()
                },
            ]
        );
        assert_eq!(fallback().len(), FALLBACK.len());
    }
}
