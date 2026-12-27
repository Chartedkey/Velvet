use crate::{
    backend,
    github_releases::{GitHub, Package},
    trusted_local,
};
use serde::Serialize;
use std::{sync::Mutex, time::Instant};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};

const KEY: Option<&str> = option_env!("VELVET_UPDATE_PUBLIC_KEY");
const NO_FEED: &str = "В этой сборке нет открытого ключа для проверки обновлений.";

#[derive(Default)]
pub struct UpdaterState(Mutex<Status>);

struct Status {
    channel: String,
    phase: &'static str,
    message: String,
    candidate: Option<Package>,
    install_started: Option<Instant>,
    checkpoints: Vec<String>,
    automatic: bool,
    has_token: bool,
    bytes: u64,
    total: Option<u64>,
}

impl Default for Status {
    fn default() -> Self {
        Self {
            channel: "stable".into(),
            phase: "idle",
            message: String::new(),
            candidate: None,
            install_started: None,
            checkpoints: Vec::new(),
            automatic: true,
            has_token: false,
            bytes: 0,
            total: None,
        }
    }
}

impl Status {
    fn progress(&self) -> String {
        if let Some(started) = self.install_started.filter(|_| self.phase == "installing") {
            let mut steps = self.checkpoints.clone();
            steps.push(format!("прошло {} с", started.elapsed().as_secs()));
            return format!("{} · {}", self.message, steps.join(" · "));
        }
        self.message.clone()
    }

    fn busy(&self) -> bool {
        matches!(self.phase, "checking" | "downloading" | "installing")
    }
}

#[derive(Serialize)]
pub struct UpdateStatus {
    installed: String,
    available: Option<String>,
    notes: Option<String>,
    channel: String,
    phase: &'static str,
    message: String,
    received: u64,
    total: Option<u64>,
    configured: bool,
    automatic: bool,
    has_token: bool,
}

fn trusted(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "updates"
        && window
            .url()
            .is_ok_and(|url| trusted_local(&url, "/updates.html"))
    {
        Ok(())
    } else {
        Err("Панель обновлений доступна только в Velvet.".into())
    }
}

fn enabled() -> bool {
    cfg!(windows) && KEY.is_some_and(|key| !key.trim().is_empty())
}

#[cfg(windows)]
fn credential(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("app.chartedkey.velvet.updates", name)
        .map_err(|_| "Хранилище учётных данных Windows недоступно.".into())
}

#[cfg(windows)]
fn read_credential(name: &str) -> Option<String> {
    credential(name).ok()?.get_password().ok()
}

#[cfg(not(windows))]
fn read_credential(_: &str) -> Option<String> {
    None
}

#[cfg(windows)]
fn write_credentials(channel: &str, automatic: bool, token: Option<String>) -> Result<(), String> {
    if let Some(token) = token {
        credential("github-pat")?
            .set_password(&token)
            .map_err(|_| "Не удалось сохранить GitHub Token в Windows.".to_owned())?;
    }
    credential("channel")?
        .set_password(channel)
        .map_err(|_| "Не удалось сохранить канал обновлений.".to_owned())?;
    credential("automatic")?
        .set_password(if automatic { "on" } else { "off" })
        .map_err(|_| "Не удалось сохранить автообновление.".to_owned())
}

#[cfg(not(windows))]
fn write_credentials(_: &str, _: bool, _: Option<String>) -> Result<(), String> {
    Err(NO_FEED.into())
}

#[tauri::command]
pub fn update_status(
    window: WebviewWindow,
    state: State<'_, UpdaterState>,
) -> Result<UpdateStatus, String> {
    trusted(&window)?;
    let status = state.0.lock().unwrap();
    Ok(UpdateStatus {
        installed: window.app_handle().package_info().version.to_string(),
        available: status
            .candidate
            .as_ref()
            .map(|candidate| candidate.version.to_string()),
        notes: status
            .candidate
            .as_ref()
            .and_then(|candidate| candidate.notes.clone()),
        channel: status.channel.clone(),
        phase: status.phase,
        message: if enabled() {
            status.progress()
        } else {
            NO_FEED.into()
        },
        received: status.bytes,
        total: status.total,
        configured: enabled(),
        automatic: status.automatic,
        has_token: status.has_token,
    })
}

#[tauri::command]
pub fn configure_updates(
    window: WebviewWindow,
    state: State<'_, UpdaterState>,
    channel: String,
    automatic: bool,
    token: Option<String>,
) -> Result<(), String> {
    trusted(&window)?;
    if !enabled() || !matches!(channel.as_str(), "stable" | "test") {
        return Err(NO_FEED.into());
    }
    let mut status = state.0.lock().unwrap();
    if status.busy() {
        return Err("Дождитесь окончания операции.".into());
    }
    let token = token.filter(|value| !value.is_empty());
    if token.as_ref().is_some_and(|value| {
        value.len() < 32
            || value.len() > 256
            || !value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    }) {
        return Err("Проверьте формат GitHub Token.".into());
    }
    let supplied_token = token.is_some();
    write_credentials(&channel, automatic, token)?;
    status.has_token |= supplied_token;
    status.automatic = automatic;
    status.channel = channel;
    status.candidate = None;
    status.phase = "idle";
    status.message.clear();
    Ok(())
}

#[tauri::command]
pub fn remove_token(window: WebviewWindow, state: State<'_, UpdaterState>) -> Result<(), String> {
    trusted(&window)?;
    let mut status = state.0.lock().unwrap();
    if status.busy() {
        return Err("Дождитесь окончания операции.".into());
    }
    #[cfg(windows)]
    match credential("github-pat")?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(_) => return Err("Не удалось удалить токен из Windows.".into()),
    }
    status.candidate = None;
    status.phase = "idle";
    status.has_token = false;
    status.message = "GitHub Token удалён.".into();
    Ok(())
}

pub fn check_on_start(app: AppHandle) {
    if !enabled() {
        return;
    }
    let automatic = read_credential("automatic").as_deref() != Some("off");
    {
        let state = app.state::<UpdaterState>();
        let mut status = state.0.lock().unwrap();
        status.automatic = automatic;
        status.has_token = read_credential("github-pat").is_some();
        if let Some(channel) =
            read_credential("channel").filter(|value| matches!(value.as_str(), "stable" | "test"))
        {
            status.channel = channel;
        }
    }
    if automatic {
        let _ = check(app);
    }
}

#[tauri::command]
pub fn check_now(window: WebviewWindow) -> Result<(), String> {
    trusted(&window)?;
    check(window.app_handle().clone())
}

fn check(app: AppHandle) -> Result<(), String> {
    if !enabled() {
        return Err(NO_FEED.into());
    }
    let state = app.state::<UpdaterState>();
    let (channel, token) = {
        let mut status = state.0.lock().unwrap();
        if status.busy() {
            return Err("Дождитесь окончания операции.".into());
        }
        status.phase = "checking";
        status.message = "Проверяем GitHub Releases…".into();
        status.candidate = None;
        (status.channel.clone(), read_credential("github-pat"))
    };
    tauri::async_runtime::spawn(async move {
        app.state::<backend::Backend>().updater_event("checking ok");
        let result = match GitHub::new() {
            Ok(github) => {
                github
                    .check(&channel, &app.package_info().version, token.as_deref())
                    .await
            }
            Err(error) => Err(error),
        };
        let shared = app.state::<UpdaterState>();
        let mut status = shared.0.lock().unwrap();
        match result {
            Ok(Some(update)) => {
                status.candidate = Some(update);
                app.state::<backend::Backend>()
                    .updater_event("available ok");
                status.phase = "available";
                status.message =
                    "Доступно обновление. Подпись будет проверена при скачивании.".into();
            }
            Ok(None) => {
                app.state::<backend::Backend>().updater_event("current ok");
                status.phase = "current";
                status.message = "В выбранном канале нет более новой версии.".into();
            }
            Err(message) => {
                app.state::<backend::Backend>().updater_event("check error");
                status.phase = "error";
                status.message = message.into();
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn install_update(window: WebviewWindow) -> Result<(), String> {
    trusted(&window)?;
    let app = window.app_handle().clone();
    let candidate = {
        let shared = app.state::<UpdaterState>();
        let mut status = shared.0.lock().unwrap();
        if status.busy() {
            return Err("Дождитесь окончания операции.".into());
        }
        let candidate = status
            .candidate
            .clone()
            .ok_or("Сначала проверьте наличие обновлений.")?;
        status.phase = "downloading";
        status.message = "Скачиваем пакет и проверяем подпись…".into();
        status.bytes = 0;
        status.total = None;
        candidate
    };
    tauri::async_runtime::spawn(async move {
        app.state::<backend::Backend>().updater_event("download ok");
        let result = perform_install(&app, candidate).await;
        if let Err(message) = result {
            app.state::<backend::Backend>()
                .updater_event("install error");
            let shared = app.state::<UpdaterState>();
            let mut status = shared.0.lock().unwrap();
            status.message = if status.phase == "installing" && message == backend::STOP_TIMEOUT {
                format!("{} Последнее состояние — {}", message, status.progress())
            } else {
                message.into()
            };
            status.phase = "error";
        }
    });
    Ok(())
}

fn restore_for_install<R: tauri::Runtime>(
    app: &AppHandle<R>,
    github: &GitHub,
    key: &str,
    manifest: serde_json::Value,
) -> Result<Update, &'static str> {
    app.updater_builder()
        .endpoints(vec![github.release_endpoint()])
        .map_err(|_| NO_FEED)?
        .pubkey(key.trim())
        .build()
        .map_err(|_| NO_FEED)?
        .restore_update(manifest)
        .map_err(|_| "Некорректные данные обновления.")?
        .ok_or("Релиз больше не является обновлением.")
}

pub fn install_message(app: &AppHandle, checkpoint: &str, message: &str) {
    let shared = app.state::<UpdaterState>();
    let mut status = shared.0.lock().unwrap();
    if let Some(started) = status
        .install_started
        .filter(|_| status.phase == "installing")
    {
        status.checkpoints.push(format!(
            "{} {:.1} с",
            checkpoint,
            started.elapsed().as_secs_f32()
        ));
        status.message = message.into();
    }
}

async fn perform_install(app: &AppHandle, package: Package) -> Result<(), &'static str> {
    let shared = app.state::<UpdaterState>();
    let github = GitHub::new()?;
    let update = restore_for_install(
        app,
        &github,
        KEY.ok_or(NO_FEED)?,
        serde_json::json!({
            "version": package.version.to_string(), "notes": package.notes,
            "url": package.url.as_str(), "signature": package.signature,
        }),
    )?;
    let token = read_credential("github-pat");
    let bytes = github
        .download(&package, token.as_deref(), |size, total| {
            let mut status = shared.0.lock().unwrap();
            status.bytes += size as u64;
            status.total = Some(total);
        })
        .await?;
    update
        .verify(&bytes)
        .map_err(|_| "Не удалось подтвердить подпись пакета.")?;
    {
        let mut status = shared.0.lock().unwrap();
        status.phase = "installing";
        status.checkpoints.clear();
        status.install_started = Some(Instant::now());
        status.message = "Проверяем активные задачи и создаём резервную копию…".into();
    }
    backend::stop_for_update(app).await?;
    install_message(app, "выход сервера", "Запускаем проверенный установщик…");
    let installed =
        tauri::async_runtime::spawn_blocking(move || update.install(bytes).is_ok()).await;
    if !matches!(installed, Ok(true)) {
        backend::start(app);
        return Err("Установка не запустилась. Velvet снова запускает локальный сервер.");
    }
    Ok(())
}

#[cfg(all(test, windows))]
#[test]
fn official_updater_verifies_restored_package_and_bound_version() {
    use std::{fs, path::Path};
    use tauri::test::{mock_builder, mock_context, noop_assets};

    let fixture = std::env::var("VELVET_CI_SIGNATURE_FIXTURE")
        .expect("Build-Windows prepares the ephemeral signature fixture");
    let fixture = Path::new(&fixture);
    let public = fs::read_to_string(fixture.join("ephemeral.key.pub")).unwrap();
    let signature = fs::read_to_string(fixture.join("package.bin.sig")).unwrap();
    let original = fs::read(fixture.join("package.bin")).unwrap();
    let mut context = mock_context(noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({ "pubkey": "", "requireSignedVersion": true }),
    );
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let github = GitHub::new().unwrap();
    for (announced, signature, bytes, valid) in [
        ("9.0.1", signature.trim(), original.as_slice(), true),
        ("9.0.1", "", original.as_slice(), false),
        (
            "9.0.1",
            signature.trim(),
            b"modified installer".as_slice(),
            false,
        ),
        ("9.0.2", signature.trim(), original.as_slice(), false),
    ] {
        let manifest = serde_json::json!({
            "version": announced, "url": "https://api.github.com/repos/Chartedkey/Velvet/releases/assets/1",
            "signature": signature,
        });
        let update = restore_for_install(app.handle(), &github, &public, manifest).unwrap();
        assert_eq!(update.verify(bytes).is_ok(), valid);
    }
}
