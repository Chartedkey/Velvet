//! Maintenance is isolated from the HTTP UI. Only bundled, local pages can
//! start a fixed action. File selection stays inside the Windows helper.
use crate::trusted_local;
use std::{path::Path, process::Command};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub fn open(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("support") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "support", WebviewUrl::App("support.html".into()))
        .title("Velvet · Диагностика")
        .inner_size(600.0, 360.0)
        .on_navigation(|url| trusted_local(url, "/support.html"))
        .build();
}

fn run(core: &Path, action: &str) -> Result<String, String> {
    let mut command = Command::new(core.join("velvet-backend.exe"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let result = command
        .arg("--desktop-core")
        .arg(core)
        .args(["--support", action])
        .output()
        .map_err(|_| "Не удалось запустить velvet-backend.exe. Проверьте папку Core.")?;
    if !result.status.success() {
        return Err("Не удалось выполнить операцию. Проверьте установку Velvet.".into());
    }
    serde_json::from_slice(&result.stdout)
        .map_err(|_| "Не удалось прочитать ответ службы диагностики.".into())
}

#[tauri::command]
pub async fn maintenance(window: WebviewWindow, action: String) -> Result<String, String> {
    let url = window.url().map_err(|_| "Недоступное окно.")?;
    let startup = window.label() == "main" && trusted_local(&url, "/starting.html");
    let support = window.label() == "support" && trusted_local(&url, "/support.html");
    match action.as_str() {
        "collect" if startup || support => (),
        "new" | "find" | "restore"
            if startup && url.query_pairs().any(|(k, v)| k == "missing" && v == "1") => {}

        "close" if startup => {
            window.app_handle().exit(0);
            return Ok(String::new());
        }
        _ => return Err("Действие недоступно.".into()),
    }
    let exe = std::env::current_exe().map_err(|_| "Не удалось найти Velvet.")?;
    tauri::async_runtime::spawn_blocking(move || {
        run(exe.parent().ok_or("Не удалось найти Core.")?, &action)
    })
    .await
    .map_err(|_| "Служба диагностики недоступна.")?
}
