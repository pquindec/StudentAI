//! Actualizaciones de la app (Fase 10). Solo se consulta GitHub cuando el usuario lo pide
//! («Buscar actualizaciones»): nada sale del Mac por sí solo. Las versiones van firmadas con
//! la clave del autor (`~/.tauri/ai-study-assistant.key`); el plugin rechaza cualquier archivo
//! cuya firma no coincida con la clave pública de `tauri.conf.json`.

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

pub const PROGRESS_EVENT: &str = "updater://progress";

#[derive(Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

#[derive(Clone, Serialize)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

fn message(e: tauri_plugin_updater::Error) -> String {
    log::warn!("actualizador: {e}");
    "No se pudo comprobar la actualización. Revisa tu conexión a internet y reinténtalo.".into()
}

/// Comprueba si hay una versión nueva. `None` si ya está al día.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    let update = app
        .updater()
        .map_err(message)?
        .check()
        .await
        .map_err(message)?;
    Ok(update.map(|u| UpdateInfo {
        current: u.current_version.clone(),
        version: u.version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    }))
}

/// Descarga, verifica la firma, instala y reinicia la app.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    let Some(update) = app
        .updater()
        .map_err(message)?
        .check()
        .await
        .map_err(message)?
    else {
        return Err("Ya tienes la última versión.".into());
    };
    let mut downloaded: u64 = 0;
    let events = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = events.emit(PROGRESS_EVENT, Progress { downloaded, total });
            },
            || log::info!("actualización descargada y verificada"),
        )
        .await
        .map_err(|e| {
            log::error!("actualizador: {e}");
            "No se pudo instalar la actualización (descarga o firma no válida).".to_string()
        })?;
    log::info!("actualización instalada: reiniciando");
    app.restart();
}
