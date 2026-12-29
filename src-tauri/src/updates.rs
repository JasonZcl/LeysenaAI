//! Optional checks never use model credentials or a GitHub login.
//! Metadata and packages are pinned to this repository. Release data is not
//! allowed to select shell commands, arbitrary paths or alternate servers.
use crate::store::{err, text, Result};
use reqwest::{Client, Url};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

const API: &str = "https://api.github.com/repos/JasonZcl/LeysenaAI/releases/latest";
const DOWNLOAD: &str = "https://github.com/JasonZcl/LeysenaAI/releases/download";
const NO_RELEASE: &str = "暂时没有可读取的公开版本";
const NETWORK: &str = "无法连接 GitHub，请稍后再试";
const INVALID: &str = "更新信息不完整，未运行安装包";
const CHANGED: &str = "文件大小或 SHA-256 校验不通过，请重新下载";
const LIMIT: u64 = 512 * 1024 * 1024;
const CURRENT: &str = env!("CARGO_PKG_VERSION");
#[derive(Default)]
pub struct Updates(Mutex<Option<Offer>>);
struct Offer {
    version: String,
    url: String,
    name: String,
    size: u64,
    sha: String,
    downloaded: Option<PathBuf>,
}
impl Offer {
    fn info(&self) -> V {
        json!({"state":if self.downloaded.is_some(){"ready"}else{"new"},"version":self.version,"size":self.size,"sha":self.sha})
    }
    fn validate(&self, bytes: u64, hash: Sha256) -> Result<()> {
        let actual: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if bytes != self.size || actual != self.sha {
            return Err(CHANGED.into());
        }
        Ok(())
    }
    fn check_file(&self, path: &Path) -> Result<()> {
        let meta = path.symlink_metadata().map_err(|_| CHANGED)?;
        if !meta.is_file() || crate::workspace_tools::linked(&meta) || meta.len() != self.size {
            return Err(CHANGED.into());
        }
        let mut input = File::open(path).map_err(|_| CHANGED)?;
        crate::workspace_tools::ensure_single_link_file(&input)?;
        let mut buf = [0; 65536];
        let mut hash = Sha256::new();
        let mut bytes = 0;
        loop {
            let n = input.read(&mut buf).map_err(err)?;
            if n == 0 {
                break;
            }
            bytes += n as u64;
            if bytes > self.size {
                return Err(CHANGED.into());
            }
            hash.update(&buf[..n]);
        }
        self.validate(bytes, hash)
    }
}
fn version(tag: &str) -> Result<[u32; 3]> {
    let s = tag.strip_prefix('v').unwrap_or(tag);
    let mut parts = s.split('.');
    let mut out = [0; 3];
    for n in &mut out {
        let part = parts.next().ok_or(INVALID)?;
        *n = part.parse().map_err(|_| INVALID)?;
        if part != n.to_string() {
            return Err(INVALID.into());
        }
    }
    if parts.next().is_some() {
        return Err(INVALID.into());
    }
    Ok(out)
}
fn package_name(v: &str) -> Result<String> {
    let suffix = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "x64-setup.exe",
        ("windows", "aarch64") => "arm64-setup.exe",
        ("macos", "aarch64") => "aarch64.dmg",
        ("macos", "x86_64") => "x64.dmg",
        _ => return Err("当前平台暂无自动更新安装包".into()),
    };
    Ok(format!("LeysenaAI_{v}_{suffix}"))
}
fn latest(data: &V) -> Result<Option<Offer>> {
    if data["draft"] != false || data["prerelease"] != false {
        return Err(INVALID.into());
    }
    let tag = text(data, "tag_name");
    if version(tag)? <= version(CURRENT)? {
        return Ok(None);
    }
    let v = tag.strip_prefix('v').unwrap_or(tag);
    let name = package_name(v)?;
    let url = format!("{DOWNLOAD}/{tag}/{name}");
    let mut assets = data["assets"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .filter(|a| text(a, "name") == name);
    let asset = assets.next().ok_or("新版本暂无适用于本机的安装包")?;
    if assets.next().is_some()
        || text(asset, "browser_download_url") != url
        || asset["state"] != "uploaded"
    {
        return Err(INVALID.into());
    }
    let size = asset["size"]
        .as_u64()
        .filter(|n| (1..=LIMIT).contains(n))
        .ok_or(INVALID)?;
    let sha = text(asset, "digest")
        .strip_prefix("sha256:")
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or(INVALID)?;
    Ok(Some(Offer {
        version: v.into(),
        url,
        name,
        size,
        sha: sha.to_ascii_lowercase(),
        downloaded: None,
    }))
}
fn client() -> Result<Client> {
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("LeysenaAI/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| NETWORK.into())
}
async fn query() -> Result<Option<Offer>> {
    let mut response = client()?
        .get(API)
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    match response.status().as_u16() {
        200 => {}
        404 => return Err(NO_RELEASE.into()),
        403 | 429 => return Err("GitHub 暂时限制了更新检查，请稍后再试".into()),
        _ => return Err(NETWORK.into()),
    }
    let mut raw = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if raw.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(INVALID.into());
        }
        raw.extend_from_slice(&chunk)
    }
    latest(&serde_json::from_slice(&raw).map_err(|_| INVALID)?)
}
fn redirect(value: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| INVALID)?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !matches!(
            url.host_str(),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
        )
    {
        return Err(INVALID.into());
    }
    Ok(url)
}
fn cache(app: &AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_cache_dir().map_err(err)?.join("Updates");
    fs::create_dir_all(&dir).map_err(err)?;
    if crate::workspace_tools::linked(&dir.symlink_metadata().map_err(err)?) {
        return Err(INVALID.into());
    }
    Ok(dir)
}
fn mark_download(path: &Path) -> Result<()> {
    // Preserve OS download warnings. Never pass silent-install parameters.
    #[cfg(windows)]
    {
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        fs::write(stream,b"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://github.com/JasonZcl/LeysenaAI/releases/\r\n").map_err(|_|"无法标记下载来源，请改用浏览器下载")?;
    }
    #[cfg(target_os = "macos")]
    {
        let stamp = format!(
            "0083;{:x};LeysenaAI;{}",
            chrono::Utc::now().timestamp(),
            uuid::Uuid::new_v4()
        );
        let result = std::process::Command::new("/usr/bin/xattr")
            .args(["-w", "com.apple.quarantine", &stamp])
            .arg(path)
            .status()
            .map_err(err)?;
        if !result.success() {
            return Err("无法标记下载来源，请改用浏览器下载".into());
        }
    }
    Ok(())
}
// An interrupted or externally modified package must not prevent a clean
// download. Do not replace, remove or follow any conflicting entry.
fn destination(offer: &Offer, folder: &Path) -> Result<(PathBuf, bool)> {
    for index in 0..8 {
        let path = if index == 0 {
            folder.join(&offer.name)
        } else {
            folder.join(format!("{index}-{}", offer.name))
        };
        match path.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((path, false)),
            Err(e) => return Err(err(e)),
            Ok(_) if offer.check_file(&path).is_ok() => return Ok((path, true)),
            Ok(_) => continue,
        }
    }
    Err(CHANGED.into())
}

async fn fetch(offer: &Offer, folder: &Path) -> Result<PathBuf> {
    let (path, existing) = destination(offer, folder)?;
    if existing {
        mark_download(&path)?;
        return Ok(path);
    }
    let http = client()?;
    let mut url = Url::parse(&offer.url).map_err(|_| INVALID)?;
    for _ in 0..3 {
        let response = http
            .get(url.clone())
            .timeout(Duration::from_secs(240))
            .send()
            .await
            .map_err(|_| NETWORK)?;
        if response.status().is_redirection() {
            url = redirect(
                response
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .ok_or(INVALID)?,
            )?;
            continue;
        }
        save_response(offer, &path, response).await?;
        return Ok(path);
    }
    Err(NETWORK.into())
}

async fn save_response(offer: &Offer, path: &Path, mut response: reqwest::Response) -> Result<()> {
    if response.status() != 200 || response.content_length().is_some_and(|n| n != offer.size) {
        return Err(CHANGED.into());
    }
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or(INVALID)?).map_err(err)?;
    let mut hash = Sha256::new();
    let mut bytes = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        bytes += chunk.len() as u64;
        if bytes > offer.size {
            return Err(CHANGED.into());
        }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(err)?;
    }
    offer.validate(bytes, hash)?;
    file.as_file().sync_all().map_err(err)?;
    mark_download(file.path())?;
    file.persist_noclobber(path).map_err(err)?;
    offer.check_file(path)
}

pub async fn handle(app: &AppHandle, a: &V) -> Result<V> {
    let updates = app.state::<Updates>();
    let mut slot = updates.0.try_lock().map_err(|_| "已在检查或下载更新")?;
    let op = text(a, "op");
    if op == "updateStatus" {
        return Ok(slot.as_ref().map(Offer::info).unwrap_or(V::Null));
    }
    if cfg!(feature = "smoke") {
        return Err(NO_RELEASE.into());
    }
    if op == "checkUpdate" {
        *slot = None;
        let Some(mut candidate) = query().await? else {
            return Ok(json!({"state":"current","version":CURRENT}));
        };
        if let Ok((path, true)) = cache(app).and_then(|folder| destination(&candidate, &folder)) {
            candidate.downloaded = Some(path);
        }
        *slot = Some(candidate);
    }
    let offer = slot.as_mut().ok_or("请先检查更新")?;
    if op != "checkUpdate" && text(a, "version") != offer.version {
        return Err("更新版本已变化，请重新检查".into());
    }
    if op == "downloadUpdate" {
        offer.downloaded = Some(fetch(offer, &cache(app)?).await?);
    }
    if op == "installUpdate" {
        if a["confirmed"] != true {
            return Err("请确认安装更新".into());
        }
        let path = offer.downloaded.as_ref().ok_or("请先下载更新")?;
        // The path comes only from destination(), never from the UI.
        if path.parent() != Some(cache(app)?.as_path()) {
            return Err(INVALID.into());
        }
        offer.check_file(path)?;
        mark_download(path)?;
        if !app
            .state::<crate::Workspace>()
            .active
            .lock()
            .map_err(err)?
            .is_empty()
            || crate::web_tasks::local::has_imports(app)?
        {
            return Err("请等待任务完成后再安装".into());
        }
        open::that_detached(path).map_err(err)?;
    }
    Ok(offer.info())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn release() -> V {
        let name = package_name("99.10.0").unwrap();
        json!({"tag_name":"v99.10.0","draft":false,"prerelease":false,
        "assets":[{"name":name,"state":"uploaded","size":3,"digest":"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","browser_download_url":format!("{DOWNLOAD}/v99.10.0/{name}")}]})
    }
    #[test]
    fn compares_versions_numerically_and_ignores_old_release() {
        assert!(version("v0.10.0").unwrap() > version("0.9.99").unwrap());
        for v in ["v01.2.3", "1.0", "-1.0.0", "a", "1.0.3-beta", "0.0.0/other"] {
            assert!(version(v).is_err())
        }
        let mut v = json!({"draft":false,"prerelease":false});
        v["tag_name"] = CURRENT.into();
        assert!(latest(&v).unwrap().is_none());
    }
    #[test]
    fn a_damaged_cache_is_preserved_and_a_verified_download_is_reusable() {
        if package_name(CURRENT).is_err() {
            return;
        }
        let folder = tempfile::tempdir().unwrap();
        let offer = latest(&release()).unwrap().unwrap();
        let (path, existing) = destination(&offer, folder.path()).unwrap();
        assert!(!existing);
        fs::write(&path, b"xyz").unwrap();
        let (retry, existing) = destination(&offer, folder.path()).unwrap();
        assert!(!existing);
        assert_ne!(retry, path);
        let mut file = tempfile::NamedTempFile::new_in(folder.path()).unwrap();
        file.write_all(b"abc").unwrap();
        file.as_file().sync_all().unwrap();
        mark_download(file.path()).unwrap();
        file.persist_noclobber(&retry).unwrap();
        assert_eq!(
            destination(&offer, folder.path()).unwrap(),
            (retry.clone(), true)
        );
        assert_eq!(fs::read(path).unwrap(), b"xyz");
        #[cfg(windows)]
        {
            let mut stream = retry.as_os_str().to_owned();
            stream.push(":Zone.Identifier");
            assert!(fs::read_to_string(&stream).unwrap().contains("ZoneId=3"));
        }
    }
    #[test]
    fn checks_bytes_again_before_use() {
        if package_name(CURRENT).is_err() {
            return;
        }
        let offer = latest(&release()).unwrap().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("fixture");
        fs::write(&path, b"abc").unwrap();
        offer.check_file(&path).unwrap();
        for data in ["abd", "ab", "abcd"] {
            fs::write(&path, data).unwrap();
            assert!(offer.check_file(&path).is_err());
        }
    }
    #[tokio::test]
    async fn downloads_publish_only_complete_verified_payloads_and_never_overwrite() {
        if package_name(CURRENT).is_err() {
            return;
        }
        let offer = latest(&release()).unwrap().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let (path, _) = destination(&offer, tmp.path()).unwrap();
        let fake = |status: u16, body: &'static str| {
            reqwest::Response::from(
                tauri::http::Response::builder()
                    .status(status)
                    .body(body)
                    .unwrap(),
            )
        };
        for response in [
            fake(401, "abc"),
            fake(206, "abc"),
            fake(200, "ab"),
            fake(200, "abcd"),
            fake(200, "bad"),
        ] {
            assert!(save_response(&offer, &path, response).await.is_err());
            assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 0);
        }
        save_response(&offer, &path, fake(200, "abc"))
            .await
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        fs::write(&path, b"old").unwrap();
        assert!(save_response(&offer, &path, fake(200, "abc"))
            .await
            .is_err());
        assert_eq!(fs::read(path).unwrap(), b"old");
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
    }
    #[test]
    fn requires_known_release_host_size_and_digest() {
        assert!(redirect("https://release-assets.githubusercontent.com/download?nonce=1").is_ok());
        for url in [
            "http://objects.githubusercontent.com/data",
            "https://example.org",
            "https://other.invalid@objects.githubusercontent.com/data",
            "https://objects.githubusercontent.com:8123/file",
        ] {
            assert!(redirect(url).is_err())
        }
        if package_name(CURRENT).is_err() {
            return;
        }
        for (key, bad) in [
            ("digest", V::Null),
            ("name", "other.exe".into()),
            ("browser_download_url", "https://invalid.example/".into()),
            ("state", "draft".into()),
            ("size", json!(LIMIT + 1)),
        ] {
            let mut input = release();
            input["assets"][0][key] = bad;
            assert!(latest(&input).is_err());
        }
        let mut input = release();
        input["prerelease"] = true.into();
        assert!(latest(&input).is_err());
    }
}
