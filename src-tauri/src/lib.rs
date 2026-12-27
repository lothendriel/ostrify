//! Ostrify desktop shell.
//!
//! The shell never bundles the web app. It opens the live site in a window, so
//! every deploy of ostrify.studio314.us reaches every installed copy of the
//! app the next time the app starts or reloads.
//!
//! The page is remote, so it has no access to Tauri's native API. The shell
//! only provides a menu, hands external links to the default browser, and keeps
//! the window on the app.

use tauri::{
    menu::{Menu, MenuItem},
    webview::NewWindowResponse,
    AppHandle,
    Manager,
    Runtime,
    WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

/// The live Ostrify site, opened in the window created in `run`.
const APP_URL: &str = "https://ostrify.studio314.us/";
const APP_HOST: &str = "ostrify.studio314.us";

fn is_app_url(url: &tauri::Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some(APP_HOST)
}

/// Opens a URL in the user's default browser.
fn open_in_browser<R: Runtime>(app: &AppHandle<R>, url: &str) {
    if let Err(error) = app.opener().open_url(url, None::<&str>) {
        eprintln!("Failed to open {url} in the default browser: {error}");
    }
}

#[cfg(target_os = "linux")]
mod file_chooser;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("Ctrl+R"))?;
            let open_in_browser_item =
                MenuItem::with_id(app, "open-in-browser", "Open in Browser", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&reload, &open_in_browser_item])?;

            let navigation_handle = app.handle().clone();
            let new_window_handle = app.handle().clone();
            let reload_id = reload.id().clone();
            let open_in_browser_id = open_in_browser_item.id().clone();

            // The window is created here rather than in tauri.conf.json because
            // the link handling below can only be attached in code.
            let window = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(APP_URL.parse().expect("APP_URL is a valid URL")),
            )
            .title("Ostrify")
            .inner_size(1280.0, 800.0)
            .min_inner_size(360.0, 480.0)
            // The site's dark background, so the window is not white while the
            // page loads.
            .background_color(tauri::webview::Color::from((0x12, 0x12, 0x12)))
            .initialization_script(file_chooser::HINT_SCRIPT)
            .menu(menu)
            .on_menu_event(move |window, event| {
                if event.id() == &reload_id {
                    if let Some(webview) = window.get_webview_window("main") {
                        if let Err(error) = webview.reload() {
                            eprintln!("Failed to reload the app: {error}");
                        }
                    }
                } else if event.id() == &open_in_browser_id {
                    open_in_browser(window.app_handle(), APP_URL);
                }
            })
            .on_navigation(move |url| {
                if is_app_url(&url) {
                    return true;
                }
                // Anything else that is a web page goes to the default browser
                // instead of replacing the app in the window.
                if matches!(url.scheme(), "http" | "https") {
                    open_in_browser(&navigation_handle, url.as_str());
                }
                false
            })
            .on_new_window(move |url, _| {
                // Links with target="_blank" and window.open() calls.
                open_in_browser(&new_window_handle, url.as_str());
                NewWindowResponse::Deny
            })
            .on_document_title_changed(|window, title| {
                let _ = window.set_title(&title);
            })
            .build()?;
            file_chooser::install(&window);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
