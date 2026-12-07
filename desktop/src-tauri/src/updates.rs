use crate::{backend, trusted_local};
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

const BASE: Option<&str> = option_env!("VELVET_UPDATE_BASE_URL");
const KEY: Option<&str> = option_env!("VELVET_UPDATE_PUBLIC_KEY");
const NO_FEED: &str = "В этой сборке закрытый канал обновлений не настроен.";

#[derive(Default)]
pub struct UpdaterState(Mutex<Status>);

struct Status {
    channel: String,
    phase: &'static str,
    message: String,
    candidate: Option<Update>,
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
            bytes: 0,
            total: None,
        }
    }
}

impl Status {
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

fn endpoint(base: &str, channel: &str) -> Option<Url> {
    if !matches!(channel, "stable" | "test") {
        return None;
    }
    let url = Url::parse(&format!(
        "{}/{channel}/windows-x86_64",
        base.trim_end_matches('/')
    ))
    .ok()?;
    (url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn same_origin(base: &Url, package: &Url) -> bool {
    base.origin() == package.origin()
        && package.username().is_empty()
        && package.password().is_none()
        && package.query().is_none()
        && package.fragment().is_none()
}

fn enabled() -> bool {
    cfg!(windows)
        && BASE.and_then(|base| endpoint(base, "stable")).is_some()
        && KEY.is_some_and(|key| !key.trim().is_empty())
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
fn write_credentials(channel: &str, token: Option<String>) -> Result<(), String> {
    if let Some(token) = token {
        credential("access")?
            .set_password(&token)
            .map_err(|_| "Не удалось сохранить код доступа в Windows.".to_owned())?;
    }
    credential("channel")?
        .set_password(channel)
        .map_err(|_| "Не удалось сохранить канал обновлений.".to_owned())
}

#[cfg(not(windows))]
fn write_credentials(_: &str, _: Option<String>) -> Result<(), String> {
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
            .map(|candidate| candidate.version.clone()),
        notes: status
            .candidate
            .as_ref()
            .and_then(|candidate| candidate.body.clone()),
        channel: status.channel.clone(),
        phase: status.phase,
        message: if enabled() {
            status.message.clone()
        } else {
            NO_FEED.into()
        },
        received: status.bytes,
        total: status.total,
        configured: enabled(),
    })
}

#[tauri::command]
pub fn configure_updates(
    window: WebviewWindow,
    state: State<'_, UpdaterState>,
    channel: String,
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
        return Err("Проверьте код доступа к обновлениям.".into());
    }
    write_credentials(&channel, token)?;
    status.channel = channel;
    status.candidate = None;
    status.phase = "idle";
    status.message.clear();
    Ok(())
}

pub fn check_on_start(app: AppHandle) {
    if !enabled() {
        return;
    }
    if let Some(channel) =
        read_credential("channel").filter(|value| matches!(value.as_str(), "stable" | "test"))
    {
        app.state::<UpdaterState>().0.lock().unwrap().channel = channel;
    }
    let _ = check(app);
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
        let Some(token) = read_credential("access") else {
            status.message = "Введите код доступа для проверки обновлений.".into();
            return Ok(());
        };
        status.phase = "checking";
        status.message = "Проверяем обновления…".into();
        status.candidate = None;
        (status.channel.clone(), token)
    };
    tauri::async_runtime::spawn(async move {
        let result = fetch_update(&app, &channel, &token).await;
        let shared = app.state::<UpdaterState>();
        let mut status = shared.0.lock().unwrap();
        match result {
            Ok(Some(update)) => {
                status.candidate = Some(update);
                status.phase = "available";
                status.message =
                    "Доступно подписанное обновление. Подпись проверяется при скачивании.".into();
            }
            Ok(None) => {
                status.phase = "current";
                status.message = "В выбранном канале нет более новой версии.".into();
            }
            Err(message) => {
                status.phase = "error";
                status.message = message.into();
            }
        }
    });
    Ok(())
}

async fn fetch_update(
    app: &AppHandle,
    channel: &str,
    token: &str,
) -> Result<Option<Update>, &'static str> {
    let url = BASE
        .and_then(|base| endpoint(base, channel))
        .ok_or(NO_FEED)?;
    let connection_error = "Не удалось проверить обновления. Проверьте код доступа и соединение.";
    let updater = app
        .updater_builder()
        .endpoints(vec![url.clone()])
        .map_err(|_| NO_FEED)?
        .pubkey(KEY.ok_or(NO_FEED)?.trim())
        .header("Authorization", format!("Bearer {token}"))
        .map_err(|_| connection_error)?
        .timeout(Duration::from_secs(60))
        .configure_client(|client| client.redirect(reqwest::redirect::Policy::none()))
        .build()
        .map_err(|_| connection_error)?;
    let candidate = updater.check().await.map_err(|_| connection_error)?;
    if let Some(update) = &candidate {
        if !same_origin(&url, &update.download_url) {
            return Err("Адрес пакета не принадлежит серверу обновлений.");
        }
        if update.signature.trim().is_empty() {
            return Err("Подпись пакета отсутствует.");
        }
    }
    Ok(candidate)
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
        let result = perform_install(&app, candidate).await;
        if let Err(message) = result {
            let shared = app.state::<UpdaterState>();
            let mut status = shared.0.lock().unwrap();
            status.phase = "error";
            status.message = message.into();
        }
    });
    Ok(())
}

async fn perform_install(app: &AppHandle, update: Update) -> Result<(), &'static str> {
    let shared = app.state::<UpdaterState>();
    let bytes = update
        .download(
            |size, total| {
                let mut status = shared.0.lock().unwrap();
                status.bytes += size as u64;
                status.total = total;
            },
            || {},
        )
        .await
        .map_err(|_| "Не удалось загрузить пакет или подтвердить его подпись.")?;
    {
        let mut status = shared.0.lock().unwrap();
        status.phase = "installing";
        status.message = "Останавливаем Velvet и запускаем установщик…".into();
    }
    backend::stop_for_update(app).await?;
    if update.install(bytes).is_err() {
        backend::start(app);
        return Err("Установка не запустилась. Velvet снова запускает локальный сервер.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{endpoint, same_origin};
    use url::Url;

    #[test]
    fn only_https_channels_and_same_origin_packages() {
        let base = "https://updates.example.org";
        let stable = endpoint(base, "stable").unwrap();
        assert_eq!(stable.path(), "/stable/windows-x86_64");
        assert!(endpoint(base, "test").is_some());
        assert!(endpoint(base, "../secrets").is_none());
        assert!(endpoint("http://updates.example.org", "stable").is_none());
        assert!(same_origin(
            &stable,
            &Url::parse("https://updates.example.org/assets/12").unwrap()
        ));
        assert!(!same_origin(
            &stable,
            &Url::parse("https://other.example.org/assets/12").unwrap()
        ));
    }
}

#[cfg(all(test, windows))]
#[test]
fn official_downloader_rejects_unsigned_and_modified_bytes() {
    use std::{
        fs,
        io::{Read, Write},
        net::TcpListener,
    };
    use tauri::test::{mock_builder, mock_context, noop_assets};

    let fixture = std::env::var("VELVET_CI_SIGNATURE_FIXTURE")
        .expect("Build-Windows prepares the ephemeral signature fixture");
    let fixture = std::path::Path::new(&fixture);
    let public = fs::read_to_string(fixture.join("ephemeral.key.pub")).unwrap();
    let signature = fs::read_to_string(fixture.join("package.bin.sig")).unwrap();
    let original = fs::read(fixture.join("package.bin")).unwrap();

    let mut context = mock_context(noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({
            "pubkey": public.trim(), "requireSignedVersion": true,
            "dangerousInsecureTransportProtocol": true
        }),
    );
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    tauri::async_runtime::block_on(async {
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
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let manifest = serde_json::json!({
                "version": announced, "url": format!("{origin}/asset"), "signature": signature,
            })
            .to_string();
            let asset = bytes.to_vec();
            let server = std::thread::spawn(move || {
                for (body, kind) in [
                    (manifest.as_bytes(), "application/json"),
                    (&asset, "application/octet-stream"),
                ] {
                    let (mut client, _) = listener.accept().unwrap();
                    client
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut received = [0; 4096];
                    let _ = client.read(&mut received).unwrap();
                    write!(client, "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                    client.write_all(body).unwrap();
                }
            });
            let app_update = app
                .updater_builder()
                .endpoints(vec![Url::parse(&origin).unwrap()])
                .unwrap()
                .timeout(Duration::from_secs(5))
                .no_proxy()
                .build()
                .unwrap()
                .check()
                .await
                .unwrap()
                .unwrap();
            assert_eq!(app_update.download(|_, _| {}, || {}).await.is_ok(), valid);
            server.join().unwrap();
        }
    });
}
