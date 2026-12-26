#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod github_releases;
mod support;
mod updates;

use tauri::{
    menu::{Menu, MenuItem},
    Manager, RunEvent, WebviewUrl, WebviewWindowBuilder,
};
use url::Url;

fn local_origin() -> &'static str {
    if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    }
}

fn open_updates(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("updates") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "updates", WebviewUrl::App("updates.html".into()))
        .title("Velvet · Обновления")
        .inner_size(590.0, 665.0)
        .on_navigation(|url| trusted_local(url, "/updates.html"))
        .build();
}

fn trusted_local(url: &Url, path: &str) -> bool {
    let Ok(origin) = Url::parse(local_origin()) else {
        return false;
    };
    url.scheme() == origin.scheme()
        && url.host_str() == origin.host_str()
        && url.port() == origin.port()
        && url.path() == path
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(backend::Backend::default())
        .manage(updates::UpdaterState::default())
        .invoke_handler(tauri::generate_handler![
            support::maintenance,
            updates::update_status,
            updates::configure_updates,
            updates::remove_token,
            updates::check_now,
            updates::install_update,
        ])
        .setup(|app| {
            let item = MenuItem::with_id(app, "updates", "Обновления…", true, None::<&str>)?;
            let logs = MenuItem::with_id(app, "support", "Собрать журналы", true, None::<&str>)?;
            app.set_menu(Menu::with_items(app, &[&item, &logs])?)?;
            app.on_menu_event(|app, event| {
                if event.id().as_ref() == "updates" {
                    open_updates(app);
                } else if event.id().as_ref() == "support" {
                    support::open(app);
                }
            });
            backend::start(app.handle());
            updates::check_on_start(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not initialize Velvet")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                app.state::<backend::Backend>().kill();
            }
        });
}
