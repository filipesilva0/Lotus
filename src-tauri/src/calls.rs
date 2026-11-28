//! 0.25: noticing a call or video call, so the island can offer to write it down live.
//! Windows keeps a record of which apps are using the microphone right now (the same record behind
//! the microphone icon in the taskbar): under ConsentStore\microphone, an app whose LastUsedTimeStop
//! is 0 has the microphone open. We only read it, and only look for apps people make calls with.
//! Nothing is recorded here; the island asks first (src/island/calls.ts).

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CallNow {
    /// "Zoom", "Teams", "your browser", …
    pub app: String,
    /// When the app opened the microphone (Windows file time), so one call is offered once.
    pub since: u64,
}

/// The call app a microphone record belongs to, by its registry key name: a packaged app's name
/// ("MSTeams_8wekyb3d8bbwe") or a program's path with `#` for `\\` ("C:#Program Files#Zoom#bin#Zoom.exe").
/// None for apps that aren't for calls, and for Lotus itself (its own dictation and voice calls).
pub fn call_app(key: &str) -> Option<&'static str> {
    let k = key.to_lowercase();
    let file = k.rsplit(['#', '\\', '/']).next().unwrap_or(&k);
    if k.contains("lotus") {
        return None;
    }
    let apps: [(&[&str], &str); 13] = [
        (&["zoom"], "Zoom"),
        (&["msteams", "ms-teams", "teams.exe", "microsoftteams"], "Teams"),
        (&["discord"], "Discord"),
        (&["slack"], "Slack"),
        (&["skype"], "Skype"),
        (&["whatsapp"], "WhatsApp"),
        (&["telegram"], "Telegram"),
        (&["signal"], "Signal"),
        (&["webex", "atmgr", "ciscocollab"], "Webex"),
        (&["gotomeeting", "g2mstart", "goto.exe"], "GoTo"),
        (&["ringcentral"], "RingCentral"),
        (&["facebook.messenger", "messenger.exe"], "Messenger"),
        (&["chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe", "arc.exe"], "your browser"),
    ];
    for (needles, name) in apps {
        if needles.iter().any(|n| if n.ends_with(".exe") { file == *n } else { k.contains(n) }) {
            return Some(name);
        }
    }
    None
}

/// The call that is on now, if any (the one that opened the microphone most recently).
#[tauri::command]
pub async fn call_detect() -> Option<CallNow> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(win::now).await.ok().flatten()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(windows)]
mod win {
    use super::{call_app, CallNow};
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    const MIC: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

    fn in_use(key: &RegKey) -> Option<u64> {
        let start: u64 = key.get_value("LastUsedTimeStart").ok()?;
        let stop: u64 = key.get_value("LastUsedTimeStop").ok()?;
        (start != 0 && stop == 0).then_some(start)
    }

    pub fn now() -> Option<CallNow> {
        let root = RegKey::predef(HKEY_CURRENT_USER).open_subkey(MIC).ok()?;
        let mut best: Option<CallNow> = None;
        let mut look = |parent: &RegKey, name: &str| {
            let Some(app) = call_app(name) else { return };
            let Ok(k) = parent.open_subkey(name) else { return };
            if let Some(since) = in_use(&k) {
                if best.as_ref().is_none_or(|b| since > b.since) {
                    best = Some(CallNow { app: app.to_string(), since });
                }
            }
        };
        for name in root.enum_keys().flatten() {
            if name == "NonPackaged" {
                continue;
            }
            look(&root, &name);
        }
        if let Ok(np) = root.open_subkey("NonPackaged") {
            for name in np.enum_keys().flatten() {
                look(&np, &name);
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    use super::call_app;

    #[test]
    fn call_apps_by_their_microphone_record() {
        assert_eq!(call_app("C:#Users#Ana#AppData#Roaming#Zoom#bin#Zoom.exe"), Some("Zoom"));
        assert_eq!(call_app("MSTeams_8wekyb3d8bbwe"), Some("Teams"));
        assert_eq!(call_app("C:#Program Files#Google#Chrome#Application#chrome.exe"), Some("your browser"));
        assert_eq!(call_app("5319275A.WhatsAppDesktop_cv1g1gvanyjgm"), Some("WhatsApp"));
        assert_eq!(call_app("C:#Users#Ana#AppData#Local#Discord#app-1.0.9#Discord.exe"), Some("Discord"));
        // Lotus itself, and apps that aren't for calls.
        assert_eq!(call_app("C:#Program Files#Lotus#lotus.exe"), None);
        assert_eq!(call_app("Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe"), None);
        assert_eq!(call_app("C:#Program Files#Audacity#Audacity.exe"), None);
        // "chrome.exe" must be the program itself, not a folder name.
        assert_eq!(call_app("C:#chrome.exe-tools#recorder.exe"), None);
    }
}
