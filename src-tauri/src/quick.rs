//! 0.26 quick helpers for the island: drag shelf files out to other apps, copy files and text to the
//! clipboard, grab the selected text for Quick translate, a notification when a long job ends, and
//! whether a Lotus window is in front (no notification is needed then).

use tauri::{AppHandle, Manager};

/// A drag out of the island: the files go wherever you drop them (a folder, an email, a chat app).
/// The drag must start on the app's main thread; on Windows it blocks there until you drop.
#[tauri::command]
pub fn shelf_drag(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    let files: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).filter(|p| p.is_file()).collect();
    if files.is_empty() {
        return Err("That file is no longer on the shelf.".into());
    }
    let w = app.get_webview_window("island").ok_or("island window missing")?;
    let icon = include_bytes!("../icons/32x32.png").to_vec();
    app.run_on_main_thread(move || {
        // Linux (GTK) wants the GTK window; Windows and macOS take the window handle.
        #[cfg(target_os = "linux")]
        let target = w.gtk_window();
        #[cfg(not(target_os = "linux"))]
        let target: Result<&tauri::WebviewWindow, tauri::Error> = Ok(&w);
        if let Ok(t) = target {
            let _ = drag::start_drag(&t, drag::DragItem::Files(files), drag::Image::Raw(icon), |_, _| {}, drag::Options::default());
        }
    })
    .map_err(|e| e.to_string())
}

/// Is one of Lotus's own windows in front? (Then a long job ending needs no notification.)
#[tauri::command]
pub fn lotus_focused(app: AppHandle) -> bool {
    ["main", "island"].iter().any(|l| app.get_webview_window(l).and_then(|w| w.is_focused().ok()).unwrap_or(false))
}

/// A system notification ("Work finished · took 12 minutes"). Clicking it is left to the system.
#[tauri::command]
pub fn notify_done(app: AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

/// Puts text on the clipboard (the island's window may not have focus, so the web clipboard can fail).
#[tauri::command]
pub fn clip_set_text(text: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        win::set_text(&text)
    }
    #[cfg(not(windows))]
    {
        let _ = text;
        Err("not supported".into())
    }
}

/// Puts files on the clipboard, so Ctrl+V pastes them in File Explorer, an email or a chat app.
#[tauri::command]
pub fn clip_set_files(paths: Vec<String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        win::set_files(&paths)
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Err("Copying files is Windows only for now. Drag the file out instead.".into())
    }
}

/// Quick translate: copies whatever is selected in the app in front (by pressing Ctrl+C for you, once
/// you have let go of the shortcut keys) and returns it. None when nothing was selected; then the island
/// uses what's already on the clipboard.
#[tauri::command]
pub async fn copy_selection() -> Option<String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(win::copy_selection).await.ok().flatten()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// The DROPFILES block for CF_HDROP: a 20-byte header, then the paths in UTF-16, each ending in a
/// zero, and one more zero at the end.
pub fn drop_files_bytes(paths: &[String]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    out.extend_from_slice(&20u32.to_le_bytes()); // pFiles: where the list starts
    out.extend_from_slice(&0i32.to_le_bytes()); // pt.x
    out.extend_from_slice(&0i32.to_le_bytes()); // pt.y
    out.extend_from_slice(&0u32.to_le_bytes()); // fNC
    out.extend_from_slice(&1u32.to_le_bytes()); // fWide: UTF-16
    for p in paths {
        for u in p.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out.extend_from_slice(&[0, 0]);
    }
    out.extend_from_slice(&[0, 0]);
    out
}

#[cfg(windows)]
mod win {
    use super::drop_files_bytes;
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
    use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardSequenceNumber, OpenClipboard, SetClipboardData};
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::Ole::{CF_HDROP, CF_UNICODETEXT};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    };

    fn open() -> bool {
        for _ in 0..8 {
            if unsafe { OpenClipboard(None) }.is_ok() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        false
    }

    fn put(format: u32, bytes: &[u8]) -> Result<(), String> {
        if !open() {
            return Err("Another app is using the clipboard. Try again.".into());
        }
        let r = unsafe {
            (|| -> Result<(), String> {
                EmptyClipboard().map_err(|e| e.to_string())?;
                let g: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE, bytes.len()).map_err(|e| e.to_string())?;
                let p = GlobalLock(g) as *mut u8;
                if p.is_null() {
                    let _ = GlobalFree(Some(g));
                    return Err("out of memory".into());
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
                let _ = GlobalUnlock(g);
                // From here on the clipboard owns the memory.
                SetClipboardData(format, Some(HANDLE(g.0))).map(|_| ()).map_err(|e| e.to_string())
            })()
        };
        unsafe {
            let _ = CloseClipboard();
        }
        r
    }

    pub fn set_text(text: &str) -> Result<(), String> {
        let mut bytes: Vec<u8> = text.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        bytes.extend_from_slice(&[0, 0]);
        put(CF_UNICODETEXT.0 as u32, &bytes)
    }

    pub fn set_files(paths: &[String]) -> Result<(), String> {
        if paths.is_empty() {
            return Err("No files to copy.".into());
        }
        put(CF_HDROP.0 as u32, &drop_files_bytes(paths))
    }

    fn down(vk: VIRTUAL_KEY) -> bool {
        unsafe { (GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000) != 0 }
    }

    fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, time: 0, dwExtraInfo: 0 } },
        }
    }

    pub fn copy_selection() -> Option<String> {
        // Wait (up to a second) for the shortcut's Ctrl and Alt to be let go, or the app would get Ctrl+Alt+C.
        let until = Instant::now() + Duration::from_millis(1000);
        while [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN].iter().any(|k| down(*k)) {
            if Instant::now() > until {
                return None;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let before = unsafe { GetClipboardSequenceNumber() };
        let c = VIRTUAL_KEY(0x43);
        let inputs = [key(VK_CONTROL, false), key(c, false), key(c, true), key(VK_CONTROL, true)];
        unsafe {
            SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        }
        let until = Instant::now() + Duration::from_millis(450);
        while Instant::now() < until {
            std::thread::sleep(Duration::from_millis(25));
            if unsafe { GetClipboardSequenceNumber() } != before {
                std::thread::sleep(Duration::from_millis(30));
                return crate::media::clip_text_any();
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::drop_files_bytes;

    #[test]
    fn dropfiles_block_is_wide_and_double_zero_terminated() {
        let b = drop_files_bytes(&["C:\\a.txt".into(), "D:\\b".into()]);
        assert_eq!(&b[0..4], &20u32.to_le_bytes());
        assert_eq!(&b[16..20], &1u32.to_le_bytes());
        // "C:\a.txt" (8 chars) + 0, "D:\b" (4) + 0, final 0 → 15 UTF-16 units after the header.
        assert_eq!(b.len(), 20 + 15 * 2);
        assert_eq!(&b[b.len() - 4..], &[0, 0, 0, 0]);
        assert_eq!(&b[20..22], &[b'C', 0]);
    }
}
