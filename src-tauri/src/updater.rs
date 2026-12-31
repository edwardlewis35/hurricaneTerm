//! The webview can request a version, never supply a URL, signature or installer.
use super::{PtyState, TransferState};
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterBuilder, UpdaterExt};
use tokio::sync::Mutex;

struct Pending {
    update: Update,
    bytes: Option<Vec<u8>>,
}

// A single in-memory package per process. Reject concurrent commands instead of
// queuing a stale install behind another check or download.
#[derive(Default)]
pub struct UpdateState(Mutex<Option<Pending>>);

#[derive(Serialize)]
pub struct Offer {
    version: String,
    notes: String,
}

#[derive(Serialize)]
pub struct Progress {
    received: u64,
    total: Option<u64>,
}

fn explain(error: Error) -> String {
    match error {
        Error::ReleaseNotFound => "暂时无法获取正式版更新清单，请稍后重试。".into(),
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => "本次发布没有适用于当前系统的安装包。".into(),
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion =>
            "更新包签名或版本验证失败，已阻止安装。请稍后重新检查更新。".into(),
        Error::Reqwest(_) | Error::Network(_) => "无法连接到 GitHub，请检查网络后重试。".into(),
        Error::AuthenticationFailed => "未获得安装权限，请重试。".into(),
        other => format!("更新失败（{other}）"),
    }
}

fn check_source(version: &str, url: &tauri::Url, signature: &str) -> Result<(), String> {
    let prefix = format!("https://github.com/edwardlewis35/hurricaneTerm/releases/download/v{version}/");
    if !url.as_str().starts_with(&prefix) || signature.trim().is_empty() {
        return Err("更新清单中的下载地址或签名无效。".into());
    }
    Ok(())
}

const BUSY: &str = "正在处理更新，请稍后再试。";
const STALE: &str = "更新信息已失效，请重新检查。";

fn stable_updater(builder: UpdaterBuilder) -> UpdaterBuilder {
    builder.version_comparator(|current, release| {
        release.version.pre.is_empty() && release.version > current
    })
}

#[tauri::command]
pub async fn app_update_check(
    app: AppHandle, state: State<'_, UpdateState>,
) -> Result<Option<Offer>, String> {
    let mut pending = state.0.try_lock().map_err(|_| BUSY)?;
    let configured = app.config().plugins.0.get("updater")
        .and_then(|cfg| cfg["pubkey"].as_str()).is_some_and(|key| !key.trim().is_empty());
    if !configured {
        return Err("此构建没有配置更新公钥，请使用已启用更新的正式版。".into());
    }
    let updater = stable_updater(app.updater_builder())
        .timeout(Duration::from_secs(20))
        .build().map_err(explain)?;
    let Some(mut update) = updater.check().await.map_err(explain)? else {
        *pending = None;
        return Ok(None);
    };
    check_source(&update.version, &update.download_url, &update.signature)?;
    update.timeout = Some(Duration::from_secs(600));
    let offer = Offer {
        version: update.version.clone(),
        notes: update.body.as_deref().unwrap_or_default().chars().take(4096).collect(),
    };
    *pending = Some(Pending { update, bytes: None });
    Ok(Some(offer))
}

#[tauri::command]
pub async fn app_update_download(
    state: State<'_, UpdateState>, version: String, progress: Channel<Progress>,
) -> Result<(), String> {
    let mut pending = state.0.try_lock().map_err(|_| BUSY)?;
    let item = pending.as_mut().filter(|p| p.update.version == version).ok_or(STALE)?;
    if item.bytes.is_some() { return Ok(()); }
    let mut received = 0;
    let mut last = Instant::now();
    let bytes = item.update.download(|len, total| {
        received += len as u64;
        if last.elapsed() >= Duration::from_millis(120) || Some(received) == total {
            let _ = progress.send(Progress { received, total });
            last = Instant::now();
        }
    }, || {}).await.map_err(explain)?;
    // download() verifies both signature and version before returning.
    item.bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn app_update_install(
    app: AppHandle, state: State<'_, UpdateState>, version: String,
    transfers: State<'_, TransferState>, sessions: State<'_, PtyState>,
) -> Result<(), String> {
    let pending = state.0.try_lock().map_err(|_| BUSY)?;
    let item = pending.as_ref().filter(|p| p.update.version == version).ok_or(STALE)?;
    let bytes = item.bytes.as_deref().ok_or("请先下载并验证更新包。")?;
    if !transfers.0.lock().map_err(|_| BUSY)?.is_empty()
        || sessions.0.lock().map_err(|_| BUSY)?.values().any(|entry| entry.gate.is_busy())
    {
        return Err("仍有文件传输，请在传输完成或取消后安装。".into());
    }
    // install() verifies again. Windows exits into the installer, which
    // relaunches the app. Other platforms return here after replacing the app.
    item.update.install(bytes).map_err(explain)?;
    app.restart()
}

#[cfg(test)]
#[path = "updater_tests.rs"]
mod tests;
