//! Bind an export to a new Chrome download. A previous archive, an overwrite,
//! a partial download or two concurrent candidates are never a success.
use crate::{store::Result, workspace_tools::ensure_single_link_file};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};
use tokio_util::sync::CancellationToken;

const FOLDER: &str = "无法检查 Chrome 下载目录，请确认该目录存在且可访问";
const INVALID: &str = "新下载的文件不是可验证的 Stitch 网页包，已保留原文件";
const COLLISION: &str = "同时出现多个新 Stitch 下载，为避免混用，本次未导入任何文件";
const WAIT: &str =
    "未找到本次新下载的 Stitch ZIP。请确认 Chrome 已完成下载，并检查“下载目录”是否与 Chrome 设置一致。未使用旧文件";
const MAX: u64 = 100 * 1024 * 1024;

pub(super) struct Watch {
    dir: PathBuf,
    prior: HashSet<String>,
    since: SystemTime,
    stable: Option<(PathBuf, u64, SystemTime)>,
}

fn entries(dir: &Path) -> Result<Vec<(String, PathBuf)>> {
    let mut found = Vec::new();
    for file in fs::read_dir(dir).map_err(|_| FOLDER)? {
        let file = file.map_err(|_| FOLDER)?;
        let Some(name) = file.file_name().to_str().map(str::to_ascii_lowercase) else {
            continue;
        };
        if !name.ends_with(".zip")
            || !["stitch_", "stitch-", "stitch ", "stitch.", "stitch("]
                .iter()
                .any(|p| name.starts_with(p))
        {
            continue;
        }
        found.push((name, file.path()));
    }
    Ok(found)
}

impl Watch {
    pub(super) fn arm(dir: &Path) -> Result<Self> {
        let dir = dir.canonicalize().map_err(|_| FOLDER)?;
        // Only compare directory entries. Never open pre-existing archives.
        let prior = entries(&dir)?.into_iter().map(|(name, _)| name).collect();
        Ok(Self {
            dir,
            prior,
            since: SystemTime::now(),
            stable: None,
        })
    }

    fn next(&mut self) -> Result<Option<File>> {
        let mut candidates = entries(&self.dir)?
            .into_iter()
            .filter(|(name, _)| !self.prior.contains(name));
        let Some((_, path)) = candidates.next() else {
            self.stable = None;
            return Ok(None);
        };
        if candidates.next().is_some() {
            return Err(COLLISION.into());
        }
        let meta = fs::symlink_metadata(&path).map_err(|_| INVALID)?;
        if !meta.is_file()
            || meta.created().map_err(|_| INVALID)? < self.since
            || meta.modified().map_err(|_| INVALID)? < self.since
            || meta.len() > MAX
        {
            return Err(INVALID.into());
        }
        let sample = (
            path.clone(),
            meta.len(),
            meta.modified().map_err(|_| INVALID)?,
        );
        if self.stable.as_ref() != Some(&sample) || meta.len() == 0 {
            self.stable = Some(sample);
            return Ok(None);
        }
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // FILE_SHARE_READ only, FILE_FLAG_OPEN_REPARSE_POINT. Keep this
            // handle through the copy so a path swap can't change the input.
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
            };
            options
                .share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        }
        let mut file = match options.open(&path) {
            Ok(file) => file,
            Err(_) => return Ok(None), // Chrome or the virus scanner has it open.
        };
        let current = file.metadata().map_err(|_| INVALID)?;
        if !current.is_file()
            || current.len() != sample.1
            || current.modified().ok() != Some(sample.2)
            || current.created().ok() != meta.created().ok()
        {
            return Err(INVALID.into());
        }
        ensure_single_link_file(&file).map_err(|_| INVALID)?;
        verify_archive(&mut file)?;
        Ok(Some(file))
    }

    pub(super) fn wait(mut self, stop: &CancellationToken, progress: impl Fn(u64)) -> Result<File> {
        let start = Instant::now();
        let mut update_at = 15;
        while start.elapsed() < Duration::from_secs(210) {
            super::active(stop)?;
            if let Some(file) = self.next()? {
                super::active(stop)?;
                return Ok(file);
            }
            let seconds = start.elapsed().as_secs();
            if seconds >= update_at {
                progress(seconds);
                update_at = seconds + 15;
            }
            std::thread::sleep(Duration::from_millis(450));
        }
        Err(WAIT.into())
    }
}

fn verify_archive(file: &mut File) -> Result<()> {
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).map_err(|_| INVALID)?;
    if &magic != b"PK\x03\x04" {
        return Err(INVALID.into());
    }
    file.rewind().map_err(|_| INVALID)?;
    {
        let archive = zip::ZipArchive::new(BufReader::new(&mut *file)).map_err(|_| INVALID)?;
        if archive.len() > 4096
            || !archive
                .file_names()
                .any(|p| p.is_ok_and(|name| name.ends_with("/code.html")))
        {
            return Err(INVALID.into());
        }
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| INVALID)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn write(path: &Path, entry: &str) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        zip.start_file(entry, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"<title>local</title>").unwrap();
        zip.finish().unwrap();
    }
    #[test]
    fn only_new_complete_unambiguous_stitch_downloads_qualify() {
        let dir = tempfile::tempdir().unwrap();
        let prev = dir.path().join("stitch_example.zip");
        fs::write(&prev, b"do not open").unwrap();
        let mut watch = Watch::arm(dir.path()).unwrap();
        // Model a real download later than the Windows file timestamp tick.
        watch.since -= Duration::from_millis(100);
        fs::write(&prev, b"even if overwritten").unwrap();
        fs::write(
            dir.path().join("stitch_example (1).zip.crdownload"),
            b"partial",
        )
        .unwrap();
        write(&dir.path().join("other.zip"), "screen/code.html");
        assert!(watch.next().unwrap().is_none());
        let path = dir.path().join("stitch_example (1).zip");
        write(&path, "screen/code.html");
        assert!(watch.next().unwrap().is_none());
        let mut f = watch.next().unwrap().unwrap();
        let mut magic = [0; 4];
        f.read_exact(&mut magic).unwrap();
        assert_eq!(&magic, b"PK\x03\x04");
        drop(f);
        write(
            &dir.path().join("stitch_example (2).zip"),
            "screen/code.html",
        );
        assert_eq!(watch.next().unwrap_err(), COLLISION);
        assert_eq!(fs::read(prev).unwrap(), b"even if overwritten");
    }
    #[test]
    fn rejects_renamed_old_files_unrelated_contents_and_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("stitch_a.zip");
        let mut watch = Watch::arm(dir.path()).unwrap();
        // Model a real download later than the Windows file timestamp tick.
        watch.since -= Duration::from_millis(100);
        write(&dest, "index.html");
        assert!(watch.next().unwrap().is_none());
        assert_eq!(watch.next().unwrap_err(), INVALID);
        watch.since = SystemTime::now() + Duration::from_secs(1);
        assert_eq!(watch.next().unwrap_err(), INVALID);
        let stop = CancellationToken::new();
        stop.cancel();
        assert!(watch
            .wait(&stop, |_| panic!("cancelled"))
            .unwrap_err()
            .contains("停止"));
    }
}
