//! 联网只干一件事：看看 GitHub 上有没有新版本。
//! 不采集任何使用数据，不联网做别的。

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// 发布仓库。仓库根放一个 version.json，App 只读这一个文件。
const REPO: &str = "xiaofang-studio/chapter";

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloads {
    #[serde(default)]
    pub windows: String,
    #[serde(default)]
    pub windows_arm: String,
    #[serde(default)]
    pub linux: String,
    #[serde(default)]
    pub macos: String,
    #[serde(default)]
    pub macos_arm: String,
    #[serde(default)]
    pub android: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub downloads: UpdateDownloads,
}

fn ver_tuple(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches('v');
    let mut it = clean.split(['.', '-', '+']);
    let mut g = || {
        it.next()
            .and_then(|s| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().ok())
            .unwrap_or(0)
    };
    (g(), g(), g())
}

/// 服务端版本比本机新才算更新。
fn is_newer(latest: &str, current: &str) -> bool {
    ver_tuple(latest) > ver_tuple(current)
}

fn fetch_json(url: &str) -> Result<UpdateInfo, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("Chapter-UpdateChecker")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(url).send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let text = resp.text().map_err(|e| e.to_string())?;
    serde_json::from_str::<UpdateInfo>(&text).map_err(|e| e.to_string())
}

/// GitHub 在国内经常直连不通，按顺序试：jsDelivr CDN → gh 镜像 → 原始地址。
fn sources() -> Vec<String> {
    vec![
        format!("https://cdn.jsdelivr.net/gh/{REPO}@main/version.json"),
        format!("https://ghfast.top/https://raw.githubusercontent.com/{REPO}/main/version.json"),
        format!("https://raw.githubusercontent.com/{REPO}/main/version.json"),
    ]
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Option<UpdateInfo> {
    let current = app.package_info().version.to_string();
    let list = sources();
    let info = tauri::async_runtime::spawn_blocking(move || {
        for url in list {
            if let Ok(info) = fetch_json(&url) {
                return Some(info);
            }
        }
        None
    })
    .await
    .ok()
    .flatten();

    match info {
        Some(mut i) if !i.version.trim().is_empty() && is_newer(&i.version, &current) => {
            i.notes = i.notes.trim().to_string();
            Some(i)
        }
        _ => None,
    }
}

/// 忽略某个版本：存下来，这个版本不再提醒（更高版本还会提醒）。
fn ignore_file(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("update-ignored.txt"))
}

#[tauri::command]
pub fn update_ignore(app: AppHandle, version: String) {
    if let Some(p) = ignore_file(&app) {
        let _ = std::fs::write(p, version.trim());
    }
}

#[tauri::command]
pub fn update_ignored(app: AppHandle) -> String {
    ignore_file(&app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .unwrap_or_default()
        .trim()
        .to_string()
}

/// 桌面端：下到临时目录，返回落盘路径；由前端决定什么时候启动安装。
#[tauri::command]
pub async fn update_download(app: AppHandle, url: String) -> Result<String, String> {
    if url.trim().is_empty() {
        return Err("这个版本还没有对应平台的安装包".into());
    }
    let name = url
        .split('?')
        .next()
        .unwrap_or("chapter-update")
        .rsplit('/')
        .next()
        .unwrap_or("chapter-update")
        .to_string();
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("updates");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let out = dir.join(&name);

    let path = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(1800))
            .user_agent("Chapter-Updater")
            .build()
            .map_err(|e| e.to_string())?;
        let mut resp = client.get(&url).send().map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("下载失败：HTTP {}", resp.status()));
        }
        let mut file = std::fs::File::create(&out).map_err(|e| e.to_string())?;
        let mut buf = [0u8; 65536];
        loop {
            let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            std::io::Write::write_all(&mut file, &buf[..n]).map_err(|e| e.to_string())?;
        }
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(path)
}

/// 桌面端：启动下载好的安装包，然后自己退出，让安装器接管。
#[tauri::command]
pub fn update_install(app: AppHandle, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("安装包不见了，重新下载一次".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new(&p)
            .spawn()
            .map_err(|e| format!("打不开安装包：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("打不开安装包：{e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("打不开安装包：{e}"))?;
    }
    app.exit(0);
    Ok(())
}
