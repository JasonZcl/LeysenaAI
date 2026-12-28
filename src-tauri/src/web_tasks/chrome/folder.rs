//! This single setting belongs to LeysenaAI. Never inspect Chrome's profile
//! to discover a download directory. IPC accepts no file or folder paths.
use crate::{
    store::{err, Result},
    workspace_tools::{ensure_single_link, WorkspaceTools},
    Workspace,
};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
#[cfg(not(feature = "smoke"))]
use tauri_plugin_dialog::DialogExt;
const SETTINGS: &str = "chrome-download-directory.json";
const INVALID: &str = "请通过“Chrome 下载目录”选择 Chrome 实际使用的本机下载文件夹";
const SETTING_ERROR: &str = "无法读取 Chrome 下载目录设置，请重新选择文件夹";

fn file(app: &AppHandle) -> PathBuf {
    app.state::<Workspace>().path.with_file_name(SETTINGS)
}

fn checked(path: &Path) -> Result<PathBuf> {
    #[cfg(windows)]
    {
        // No UNC shares, device paths or network volumes. No file should be
        // accessed merely because a config file contains a remote location.
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return Err(INVALID.into());
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            return Err(INVALID.into());
        };
        // Drive root (X:\). Only removable, fixed and RAM disks are local.
        let drive = [u16::from(letter), 58, 92, 0];
        let kind =
            unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(drive.as_ptr()) };
        if !matches!(kind, 2 | 3 | 6) {
            return Err(INVALID.into());
        }
    }
    WorkspaceTools::new(path).map_err(|_| INVALID)?;
    path.canonicalize().map_err(|_| INVALID.into())
}

fn load(file: &Path, fallback: &Path) -> Result<PathBuf> {
    match fs::symlink_metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => checked(fallback),
        Ok(meta) if meta.is_file() && meta.len() < 8192 => {
            ensure_single_link(file).map_err(|_| SETTING_ERROR)?;
            let value: PathBuf =
                serde_json::from_slice(&fs::read(file).map_err(|_| SETTING_ERROR)?)
                    .map_err(|_| SETTING_ERROR)?;
            checked(&value)
        }
        _ => Err(SETTING_ERROR.into()),
    }
}

fn save(file: &Path, path: &Path) -> Result<()> {
    checked(path)?;
    if file.try_exists().map_err(err)? {
        ensure_single_link(file).map_err(|_| SETTING_ERROR)?;
    }
    let value = serde_json::to_vec(path).map_err(err)?;
    if value.len() >= 8192 {
        return Err(INVALID.into());
    }
    let mut tmp =
        tempfile::NamedTempFile::new_in(file.parent().ok_or(SETTING_ERROR)?).map_err(err)?;
    tmp.write_all(&value).map_err(err)?;
    tmp.persist(file).map_err(|_| SETTING_ERROR)?;
    Ok(())
}

pub(crate) fn current(app: &AppHandle) -> Result<PathBuf> {
    let fallback = app.path().download_dir().map_err(|_| INVALID)?;
    load(&file(app), &fallback)
}

pub(crate) fn display(app: &AppHandle, choose: bool) -> Result<String> {
    if choose {
        #[cfg(feature = "smoke")]
        return Err("测试版不选择个人目录".into());
        #[cfg(not(feature = "smoke"))]
        {
            let mut dialog = app
                .dialog()
                .file()
                .set_title("选择 Chrome 实际保存下载文件的目录");
            if let Ok(path) = current(app) {
                dialog = dialog.set_directory(path);
            }
            if let Some(chosen) = dialog.blocking_pick_folder() {
                let path = chosen.into_path().map_err(|_| INVALID)?;
                let raw = path.to_str().ok_or(INVALID)?;
                save(
                    &file(app),
                    Path::new(raw.strip_prefix(r"\\?\").unwrap_or(raw)),
                )?;
            }
        }
    }
    let path = current(app)?;
    let raw = path.to_str().ok_or(INVALID)?;
    Ok(raw.strip_prefix(r"\\?\").unwrap_or(raw).to_owned())
}

#[cfg(feature = "smoke")]
pub(crate) fn fixture_settings(app: &AppHandle) -> Result<()> {
    // The live driver supplies a directory only, never the name of an archive.
    if let Some(path) = std::env::var_os("LEYSENA_LIVE_DIRECTORY") {
        save(&file(app), Path::new(&path))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directory_preference_is_local_bounded_and_cannot_point_at_a_zip() {
        let tmp = tempfile::tempdir().unwrap();
        let preferences = tmp.path().join(SETTINGS);
        let dir = tmp.path().join("自定义下载");
        fs::create_dir(&dir).unwrap();
        let original = load(&preferences, tmp.path()).unwrap();
        assert_eq!(original, tmp.path().canonicalize().unwrap());
        save(&preferences, &dir).unwrap();
        assert_eq!(
            load(&preferences, tmp.path()).unwrap(),
            dir.canonicalize().unwrap()
        );
        let zip = dir.join("old.zip");
        fs::write(&zip, b"untrusted").unwrap();
        for path in [&zip, Path::new("relative"), Path::new(r"\\network\test")] {
            assert!(save(&preferences, path).is_err());
        }
        assert_eq!(
            load(&preferences, tmp.path()).unwrap(),
            dir.canonicalize().unwrap()
        );
        fs::write(&preferences, b"not json").unwrap();
        assert!(load(&preferences, tmp.path()).is_err());
    }
}
