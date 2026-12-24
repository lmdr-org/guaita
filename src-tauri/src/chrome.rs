//! The parts of the frame CSS cannot reach.
//!
//! Everything inside the webview repaints itself from the `.dark` class on
//! `<html>`. The frame around it does not: on desktop the title bar is drawn
//! by the window manager, which reads the *system* theme and would keep a dark
//! bar around an application that has switched to light.
//!
//! Android has the same problem in a sharper form — the status bar and the
//! gesture bar are the system's — but it is solved on the other side, through
//! the `AndroidSystemBars` bridge that `MainActivity` hands to the webview. One
//! boolean in one direction needs no `jni` crate and no Rust command, and it
//! keeps the mobile path out of a target this machine cannot compile.

use tauri::{AppHandle, Manager};

/// Repaints the window frame to match the theme chosen inside the webview.
#[allow(unused_variables)]
#[tauri::command]
pub fn set_native_theme(app: AppHandle, dark: bool) -> Result<(), String> {
    // Called once at startup, before anything is guaranteed to exist, and again
    // from the toolbox popup, which has no frame of its own. Neither is a
    // failure worth reporting to a user who only changed a colour.
    #[cfg(desktop)]
    {
        use tauri::Theme;
        let Some(window) = app.get_webview_window("main") else {
            return Ok(());
        };
        window
            .set_theme(Some(if dark { Theme::Dark } else { Theme::Light }))
            .map_err(|e| format!("cannot set the window theme: {e}"))?;
    }

    Ok(())
}
