//! File chooser for the web engine on Linux.
//!
//! The engine's built-in file chooser always opens in "select files" mode. It has
//! no way to pick a folder, so a page's `<input type="file" webkitdirectory>`
//! (what the app's "Add folder" button uses) shows the same dialog as "Add
//! files". The shell shows its own chooser instead, and offers folder selection
//! when the page asked for one. The engine lists the folder's contents itself
//! once it is handed a folder.

use glib::object::Cast as _;
use gtk::prelude::{FileChooserExt, NativeDialogExt, WidgetExt};
use javascriptcore::ValueExt as _;
use tauri::{Runtime, WebviewWindow};
use webkit2gtk::{FileChooserRequest, FileChooserRequestExt, WebView, WebViewExt};

/// Runs in every page before the page's own code. It records whether the file
/// input that is about to open the chooser asks for a folder.
pub const HINT_SCRIPT: &str = r#"
(() => {
  if (window.__ostrifyFileInputHook) return;
  window.__ostrifyFileInputHook = true;
  const record = (input) => {
    try {
      window.__ostrifyWantsFolder = !!(input && input.type === "file" && input.hasAttribute("webkitdirectory"));
    } catch (error) { /* Keep the earlier value. */ }
  };
  const proto = HTMLInputElement.prototype;
  const click = proto.click;
  proto.click = function () { record(this); return click.call(this); };
  if (typeof proto.showPicker === "function") {
    const showPicker = proto.showPicker;
    proto.showPicker = function () { record(this); return showPicker.call(this); };
  }
  document.addEventListener("click", (event) => record(event.target), true);
})();
"#;

/// Reads and clears the folder hint recorded by `HINT_SCRIPT`. The focused
/// element is checked too, for inputs that are opened without `click()`.
const TAKE_HINT_SCRIPT: &str = r#"
(() => {
  const wantsFolder = window.__ostrifyWantsFolder === true;
  window.__ostrifyWantsFolder = false;
  const active = document.activeElement;
  return wantsFolder || !!(active && active.hasAttribute && active.hasAttribute("webkitdirectory"));
})()
"#;

/// Replaces the engine's file chooser with one that can select folders.
pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let installed = window.with_webview(|webview| {
        let webview = webview.inner();
        // Returning `true` stops the engine from opening its files-only dialog.
        webview.connect_run_file_chooser(|webview, request| {
            open_chooser(webview.clone(), request.clone());
            true
        });
    });
    if let Err(error) = installed {
        eprintln!("Failed to set up the file chooser: {error}");
    }
}

/// Asks the page whether the chooser is for a folder, then shows the dialog.
///
/// The page runs in another process, so the answer arrives asynchronously and
/// the dialog is shown once it does.
fn open_chooser(webview: WebView, request: FileChooserRequest) {
    let dialog_webview = webview.clone();
    let dialog_request = request.clone();
    // The newer `evaluate_javascript` needs an async runtime; this older call
    // does the same job through a callback.
    #[allow(deprecated)]
    webview.run_javascript(TAKE_HINT_SCRIPT, None::<&gio::Cancellable>, move |result| {
        let wants_folder = result
            .ok()
            .and_then(|result| result.js_value())
            .is_some_and(|value| value.to_boolean());
        show_dialog(&dialog_webview, &dialog_request, wants_folder);
    });
}

fn show_dialog(webview: &WebView, request: &FileChooserRequest, wants_folder: bool) {
    let parent = webview
        .toplevel()
        .and_then(|toplevel| toplevel.downcast::<gtk::Window>().ok());

    let dialog = if wants_folder {
        gtk::FileChooserNative::builder()
            .title("Select Folder")
            .action(gtk::FileChooserAction::SelectFolder)
            .accept_label("_Open")
            .build()
    } else {
        // Same setup as the engine's own dialog.
        let multiple = request.selects_multiple();
        let dialog = gtk::FileChooserNative::builder()
            .title(if multiple { "Select Files" } else { "Select File" })
            .action(gtk::FileChooserAction::Open)
            .build();
        if let Some(filter) = request.mime_types_filter() {
            dialog.set_filter(&filter);
        }
        dialog.set_select_multiple(multiple);
        if let Some(first) = request.selected_files().first() {
            let _ = dialog.set_file(&gio::File::for_path(first.as_str()));
        }
        dialog
    };
    if let Some(parent) = parent.as_ref() {
        dialog.set_transient_for(Some(parent));
        dialog.set_modal(true);
    }

    // GTK does not keep a dialog alive once it is shown, so the response
    // handler owns it until the dialog is answered. The handler then removes
    // itself, which lets both go.
    let handler = std::sync::Arc::new(std::sync::Mutex::new(None));
    let handler_in_dialog = std::sync::Arc::clone(&handler);
    let request = request.clone();
    let owned = dialog.clone();
    let handler_id = dialog.connect_response(move |dialog, response| {
        dialog.hide();
        if response == gtk::ResponseType::Accept {
            let files: Vec<String> = dialog
                .uris()
                .iter()
                .filter_map(|uri| glib::filename_from_uri(uri.as_str()).ok())
                .map(|(path, _)| path.to_string_lossy().into_owned())
                .collect();
            let names: Vec<&str> = files.iter().map(String::as_str).collect();
            request.select_files(&names);
        } else {
            request.cancel();
        }
        let mut slot = handler_in_dialog.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(handler_id) = slot.take() {
            glib::signal::signal_handler_disconnect(&owned, handler_id);
        }
    });
    *handler
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(handler_id);
    dialog.show();
}
