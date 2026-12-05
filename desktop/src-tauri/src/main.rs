#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::{Manager, RunEvent, WebviewWindow};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use url::Url;

struct Backend(Mutex<Option<CommandChild>>);

fn localhost_url(line: &[u8]) -> Option<Url> {
    let output = std::str::from_utf8(line).ok()?;
    let value = output.trim().strip_prefix("VELVET_URL=")?;
    let url = Url::parse(value).ok()?;
    if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some() {
        Some(url)
    } else {
        None
    }
}

fn show_error(window: &WebviewWindow) {
    let origin = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };
    if let Ok(url) = Url::parse(&format!("{origin}/starting.html?error=1")) {
        let _ = window.navigate(url);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(Backend(Mutex::new(None)))
        .setup(|app| {
            let Some(window) = app.get_webview_window("main") else {
                return Ok(());
            };
            let command = app.shell().sidecar("velvet-backend");
            let Ok((mut events, child)) = command.and_then(|command| {
                command.args(["--parent-pid".to_string(), std::process::id().to_string()]).spawn()
            }) else {
                show_error(&window);
                return Ok(());
            };
            *app.state::<Backend>().0.lock().unwrap() = Some(child);
            tauri::async_runtime::spawn(async move {
                while let Some(event) = events.recv().await {
                    match event {
                        CommandEvent::Stdout(line) => {
                            if let Some(url) = localhost_url(&line) {
                                let _ = window.navigate(url);
                            }
                        }
                        CommandEvent::Terminated(_) | CommandEvent::Error(_) => {
                            show_error(&window);
                            break;
                        }
                        _ => {}
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not initialize Velvet")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                if let Some(child) = app.state::<Backend>().0.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::localhost_url;

    #[test]
    fn sidecar_url_is_restricted_to_loopback() {
        assert!(localhost_url(b"VELVET_URL=http://127.0.0.1:49152\n").is_some());
        assert!(localhost_url(b"VELVET_URL=https://example.com:49152").is_none());
        assert!(localhost_url(b"VELVET_URL=http://127.0.0.1").is_none());
    }
}
