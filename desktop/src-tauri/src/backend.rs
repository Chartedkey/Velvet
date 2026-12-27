use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};
use tokio::{sync::oneshot, time::timeout};
use url::Url;

pub const STOP_TIMEOUT: &str = "За 90 с сервер не подтвердил остановку. Установка отменена. Дождитесь завершения процесса перед повтором.";

#[derive(Default)]
pub struct Backend {
    child: Mutex<Option<CommandChild>>,
    halt: Mutex<Option<oneshot::Sender<Result<(), &'static str>>>>,
}

impl Backend {
    pub fn updater_event(&self, event: &'static str) {
        if let Some(child) = self.child.lock().unwrap().as_mut() {
            let _ = child.write(format!("updater {event}\n").as_bytes());
        }
    }

    pub fn kill(&self) {
        if let Some(child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
        }
    }

    fn result(&self, result: Result<(), &'static str>) {
        if let Some(waiter) = self.halt.lock().unwrap().take() {
            let _ = waiter.send(result);
        }
    }
}

fn localhost_url(line: &str) -> Option<Url> {
    let url = Url::parse(line.trim().strip_prefix("VELVET_URL=")?).ok()?;
    (url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

#[derive(serde::Deserialize)]
struct StorageFailure {
    message: String,
    missing: bool,
}

fn show_error(window: &WebviewWindow, reason: &str) {
    startup_error(window, reason, false);
}

fn startup_error(window: &WebviewWindow, reason: &str, missing: bool) {
    if let Ok(mut url) = Url::parse(&format!("{}/starting.html", crate::local_origin())) {
        url.query_pairs_mut().append_pair("error", reason);
        if missing {
            url.query_pairs_mut().append_pair("missing", "1");
        }
        let _ = window.navigate(url);
    }
}

pub fn start(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(_) => {
            show_error(&window, "Не удалось определить каталог приложения.");
            return;
        }
    };
    let Some(core) = exe.parent() else {
        return;
    };
    let pid = std::process::id().to_string();
    let command = app.shell().sidecar("velvet-backend");
    let Ok((mut events, child)) = command.and_then(|command| {
        command
            .args([
                std::ffi::OsStr::new("--parent-pid"),
                pid.as_ref(),
                std::ffi::OsStr::new("--desktop-core"),
                core.as_os_str(),
            ])
            .env("PYTHONIOENCODING", "utf-8")
            .spawn()
    }) else {
        show_error(&window, "Не удалось запустить локальный сервер Velvet.");
        return;
    };
    *app.state::<Backend>().child.lock().unwrap() = Some(child);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = handle.state::<Backend>();
        let mut ready = false;
        let mut stopped = false;
        let mut reason = None;
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    let output = String::from_utf8_lossy(&line);
                    let line = output.trim();
                    if let Some(url) = localhost_url(line) {
                        let _ = window.navigate(url);
                    } else if line == "VELVET_UPDATE=busy" {
                        state.result(Err(
                            "Дождитесь завершения активных задач и повторите обновление.",
                        ));
                    } else if line == "VELVET_UPDATE=backup-error" {
                        state.result(Err("Не удалось создать резервную копию. Проверьте доступ и место в папке Backups."));
                    } else if line == "VELVET_UPDATE=ready" {
                        ready = true;
                        crate::updates::install_message(
                            &handle,
                            "копия",
                            "Копия готова. Закрываем базу и движки…",
                        );
                        if let Ok(url) = Url::parse(&format!(
                            "{}/starting.html?updating=1",
                            crate::local_origin()
                        )) {
                            let _ = window.navigate(url);
                        }
                    } else if line == "VELVET_STOPPED" && ready {
                        stopped = true;
                        crate::updates::install_message(
                            &handle,
                            "освобождение хранилища",
                            "Хранилище освобождено. Ждём выхода сервера…",
                        );
                    } else if line == "VELVET_OPEN_UPDATES" {
                        crate::open_updates(&handle);
                    } else if let Some(message) = line.strip_prefix("VELVET_STORAGE_ERROR=") {
                        reason = serde_json::from_str::<StorageFailure>(message).ok();
                    }
                }
                CommandEvent::Terminated(payload) => {
                    state.child.lock().unwrap().take();
                    if stopped && payload.code == Some(0) {
                        let waiter = state.halt.lock().unwrap().take();
                        if !waiter.is_some_and(|sender| sender.send(Ok(())).is_ok()) {
                            // Late clean exit after the installer timed out. Restore the local UI.
                            start(&handle);
                        }
                    } else {
                        state.result(Err("Не удалось подтвердить остановку базы Velvet."));
                        if let Some(failure) = reason {
                            startup_error(&window, &failure.message, failure.missing);
                        } else {
                            show_error(&window, "Локальный сервер завершился.");
                        }
                    }
                    return;
                }
                CommandEvent::Error(_) => {}
                _ => {}
            }
        }
        state.child.lock().unwrap().take();
        state.result(Err("Управляющий канал сервера закрыт."));
    });
}

pub async fn stop_for_update(app: &AppHandle) -> Result<(), &'static str> {
    let state = app.state::<Backend>();
    let (send, receive) = oneshot::channel();
    {
        let mut waiting = state.halt.lock().unwrap();
        if waiting.is_some() {
            return Err("Остановка сервера уже запрошена.");
        }
        let mut running = state.child.lock().unwrap();
        let child = running.as_mut().ok_or("Локальный сервер ещё не запущен.")?;
        child
            .write(b"prepare-update\n")
            .map_err(|_| "Управляющий канал сервера недоступен.")?;
        *waiting = Some(send);
    }
    match timeout(Duration::from_secs(90), receive).await {
        Ok(Ok(result)) => result,
        _ => {
            state.halt.lock().unwrap().take();
            Err(STOP_TIMEOUT)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::localhost_url;

    #[test]
    fn sidecar_url_is_restricted_to_loopback() {
        assert!(localhost_url("VELVET_URL=http://127.0.0.1:49152\n").is_some());
        assert!(localhost_url("VELVET_URL=https://example.com:49152").is_none());
        assert!(localhost_url("VELVET_URL=http://127.0.0.1").is_none());
        assert!(localhost_url("VELVET_URL=http://user@127.0.0.1:49152").is_none());
    }
}
