//! In-app updates. The web layer calls `update_check` and `update_install`; everything else
//! (endpoint, signature check, installer launch) is done by tauri-plugin-updater.
//!
//! Releases come from https://github.com/filipesilva0/Lotus (the endpoint and public key are in
//! tauri.conf.json; the release workflow signs every build and uploads latest.json).
//!
//! Network: this is the only code that talks to GitHub. It runs only when the user presses
//! "Check for updates" (or has switched on the launch check), and it sends no data beyond the
//! HTTP request itself.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize, Clone)]
pub struct UpdateInfo {
    pub version: String,
    pub current: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

fn updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    app.updater().map_err(|e| e.to_string())
}

/// On Linux only the AppImage can replace itself. Copies installed from the .deb or .rpm belong to
/// the system package manager, so they are told where to get the new package instead.
fn can_self_install() -> Result<(), String> {
    store_copy()?;
    #[cfg(target_os = "linux")]
    if std::env::var_os("APPIMAGE").is_none() {
        return Err("This copy of Lotus was installed from a .deb or .rpm package, which Lotus cannot replace by itself. Download the new package from the Lotus website or the GitHub Releases page and install it over this one.".into());
    }
    Ok(())
}

/// The Microsoft Store copy is updated by the Store; downloading the MSI from GitHub would install a
/// second, separate copy next to it.
pub const STORE_MESSAGE: &str = "This copy of Lotus came from the Microsoft Store, which keeps it up to date. Open the Store's Library to get the newest version.";

fn store_copy() -> Result<(), String> {
    if crate::paths::is_store() {
        return Err(STORE_MESSAGE.into());
    }
    Ok(())
}

/// `Ok(None)` means Lotus is up to date.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    store_copy()?;
    let found = updater(&app)?.check().await.map_err(|e| e.to_string())?;
    Ok(found.map(|u| UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    }))
}

/// Downloads the new installer (progress goes out as `update:progress`), verifies its signature,
/// runs it, and restarts Lotus. On Windows the installer takes over and this process exits; on macOS
/// the .app bundle and on Linux the AppImage are swapped in place, then Lotus restarts. Either way a
/// successful call normally never returns to the web layer.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    can_self_install()?;
    let Some(update) = updater(&app)?.check().await.map_err(|e| e.to_string())? else {
        return Err("Lotus is already up to date.".into());
    };
    install(app, update).await
}

/// Shared by updating and going back: download with progress, stop the core, install, restart.
async fn install(app: AppHandle, update: tauri_plugin_updater::Update) -> Result<(), String> {
    let mut downloaded: u64 = 0;
    let emitter = app.clone();
    let core = app.state::<crate::lotusd::Core>().inner().clone();
    let result = update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = emitter.emit("update:progress", Progress { downloaded, total });
            },
            // Stop the core before the installer runs, so its file is not in use (Windows).
            move || core.stop(),
        )
        .await;
    if let Err(e) = result {
        // Nothing was replaced: bring the core back.
        app.state::<crate::lotusd::Core>().restart(&app);
        return Err(e.to_string());
    }
    app.restart()
}

// ── Going back to the previous version (user, 2026-12-10) ──────────────────────────────────────
//
// "Previous version" is the newest published GitHub release older than the one running. Every
// release carries its own signed latest.json, so going back is the normal updater pointed at that
// release's latest.json, with the version check turned around: it accepts exactly that older
// version. The same signature check as an update applies. The Windows installer allows downgrades
// (bundle.windows.allowDowngrades is on by default, see wix/main.wxs), so the older MSI simply
// replaces the newer one; data in the data folder is kept.
//
// Not offered for the Microsoft Store copy (the Store decides the version) or .deb/.rpm installs
// (the package manager owns them): can_self_install() refuses those, as for updates.

const REPO: &str = "filipesilva0/Lotus";

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PreviousRelease {
    pub version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
    pub url: Option<String>,
}

/// From GitHub's release list (newest first or not), the newest real release older than `current`
/// that has a latest.json to install from. Drafts, pre-releases (engine builds such as zonos3-*) and
/// tags that are not versions are skipped.
pub fn pick_previous(releases: &serde_json::Value, current: &str) -> Option<PreviousRelease> {
    let current = semver::Version::parse(current.trim_start_matches('v')).ok()?;
    let mut best: Option<(semver::Version, PreviousRelease)> = None;
    for r in releases.as_array()? {
        if r["draft"].as_bool() == Some(true) || r["prerelease"].as_bool() == Some(true) {
            continue;
        }
        let Some(tag) = r["tag_name"].as_str() else { continue };
        let Ok(v) = semver::Version::parse(tag.trim_start_matches('v')) else { continue };
        if v >= current || !v.pre.is_empty() {
            continue;
        }
        let has_manifest = r["assets"]
            .as_array()
            .is_some_and(|a| a.iter().any(|x| x["name"].as_str() == Some("latest.json")));
        if !has_manifest {
            continue;
        }
        if best.as_ref().is_some_and(|(b, _)| *b >= v) {
            continue;
        }
        let text = |k: &str| r[k].as_str().map(str::to_string).filter(|s| !s.trim().is_empty());
        best = Some((
            v.clone(),
            PreviousRelease { version: v.to_string(), notes: text("body"), date: text("published_at"), url: text("html_url") },
        ));
    }
    best.map(|(_, p)| p)
}

/// Looks up the previous version on GitHub. `Ok(None)`: there is no older release to go back to.
/// Network: one request to the GitHub API, only when the user presses the button.
#[tauri::command]
pub async fn rollback_check(app: AppHandle) -> Result<Option<PreviousRelease>, String> {
    can_self_install()?;
    let current = app.package_info().version.to_string();
    let client = tauri_plugin_http::reqwest::Client::builder()
        .user_agent("Lotus (previous version lookup started by the user)")
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(format!("https://api.github.com/repos/{REPO}/releases?per_page=50"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("error sending request: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub answered with status code {}", resp.status().as_u16()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    let list: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    Ok(pick_previous(&list, &current))
}

/// Downloads `version` from its GitHub release, checks its signature, installs it over this copy and
/// restarts. Like update_install, success normally never returns.
#[tauri::command]
pub async fn rollback_install(app: AppHandle, version: String) -> Result<(), String> {
    can_self_install()?;
    let target = semver::Version::parse(version.trim_start_matches('v')).map_err(|_| format!("\"{version}\" is not a version number."))?;
    let current = semver::Version::parse(&app.package_info().version.to_string()).map_err(|e| e.to_string())?;
    if target >= current {
        return Err(format!("{target} is not older than the version you have ({current})."));
    }
    let url = tauri::Url::parse(&format!("https://github.com/{REPO}/releases/download/v{target}/latest.json"))
        .map_err(|e| e.to_string())?;
    let wanted = target.clone();
    let found = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        // Normally only a newer version counts as an update; here only the one asked for does.
        .version_comparator(move |_current, remote| remote.version == wanted)
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let Some(update) = found else {
        return Err(format!("Lotus {target} could not be found on GitHub."));
    };
    install(app, update).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rel(tag: &str, draft: bool, pre: bool, manifest: bool) -> serde_json::Value {
        let assets = if manifest { json!([{ "name": "Lotus-windows-x64.msi" }, { "name": "latest.json" }]) } else { json!([{ "name": "Lotus-windows-x64.msi" }]) };
        json!({ "tag_name": tag, "draft": draft, "prerelease": pre, "assets": assets, "body": format!("notes {tag}"), "published_at": "2026-12-07T18:33:18Z", "html_url": format!("https://x/{tag}") })
    }

    #[test]
    fn picks_newest_older_release() {
        // Real shape on 2026-12-10: a stray draft v0.5.0 first, 0.45.0 never published, an engine pre-release.
        let list = json!([
            rel("v0.5.0", true, false, true),
            rel("v0.46.0", false, false, true),
            rel("v0.44.0", false, false, true),
            rel("v0.43.0", false, false, true),
            rel("zonos3-aaa1a98", false, true, false),
            rel("v0.42.0", false, false, true),
        ]);
        let p = pick_previous(&list, "0.46.0").unwrap();
        assert_eq!(p.version, "0.44.0");
        assert_eq!(p.notes.as_deref(), Some("notes v0.44.0"));
        assert_eq!(pick_previous(&list, "0.44.0").unwrap().version, "0.43.0");
        // A newer build than any release (a dev build) goes back to the newest release.
        assert_eq!(pick_previous(&list, "0.47.0").unwrap().version, "0.46.0");
    }

    #[test]
    fn skips_releases_without_manifest_and_handles_none() {
        let list = json!([rel("v0.46.0", false, false, true), rel("v0.44.0", false, false, false), rel("v0.43.0", false, false, true)]);
        assert_eq!(pick_previous(&list, "0.46.0").unwrap().version, "0.43.0");
        assert_eq!(pick_previous(&list, "0.43.0"), None);
        assert_eq!(pick_previous(&json!([]), "0.46.0"), None);
        assert_eq!(pick_previous(&list, "not a version"), None);
    }

    #[test]
    fn orders_by_version_not_list_order() {
        let list = json!([rel("v0.9.5", false, false, true), rel("v0.21.6", false, false, true), rel("v0.21.5", false, false, true)]);
        assert_eq!(pick_previous(&list, "0.22.0").unwrap().version, "0.21.6");
    }
}
