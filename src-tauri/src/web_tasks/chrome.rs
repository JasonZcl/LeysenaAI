//! Explicit, narrowly scoped hand-off to the user's logged-in Chrome.
//! Never expose a generic Chrome command, profile, URL or selector to a model.
use crate::store::Result;
use std::fs::File;
use tokio_util::sync::CancellationToken;

#[cfg(windows)]
mod desktop;
#[cfg(any(windows, test))]
mod download;
pub(crate) mod folder;

const INVALID: &str = "请提供单个有效的 Stitch 项目链接";
#[cfg(all(windows, not(feature = "smoke")))]
pub(crate) fn open_link(url: &tauri::Url) -> Result<()> {
    desktop::open_link(url)
}
const STOPPED: &str = "已停止 Chrome 导出。已交给 Chrome 的下载可能仍会在浏览器中完成";

pub(crate) struct Project(String);
impl Project {
    pub(crate) fn new(id: &str) -> Result<Self> {
        if !(1..=32).contains(&id.len()) || !id.bytes().all(|c| c.is_ascii_digit()) {
            return Err(INVALID.into());
        }
        Ok(Self(id.to_owned()))
    }

    #[cfg(any(windows, test))]
    fn url(&self) -> String {
        format!("https://stitch.google.com/projects/{}", self.0)
    }

    pub(crate) fn matches(&self, candidate: &str) -> bool {
        let Ok(url) = tauri::Url::parse(candidate) else {
            return false;
        };
        url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && matches!(
                url.host_str(),
                Some("stitch.google.com" | "stitch.withgoogle.com")
            )
            && url.path().trim_end_matches('/') == format!("/projects/{}", self.0)
            && !candidate.chars().any(|ch| ch.is_control() || ch == '\\')
    }
}

#[cfg(any(windows, test))]
fn active(stop: &CancellationToken) -> Result<()> {
    if stop.is_cancelled() {
        Err(STOPPED.into())
    } else {
        Ok(())
    }
}

#[cfg(any(windows, test))]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum Step {
    #[default]
    Open,
    All,
    Format,
    Download,
}
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq)]
enum Action {
    Wait,
    Open,
    SelectAll,
    Zip,
    Export,
}
#[cfg(any(windows, test))]
#[derive(Default, Clone, Copy, PartialEq, Eq)]
struct Controls {
    header: bool,
    panel: bool,
    all: bool,
    zip: Option<bool>,
    submit: bool,
}

#[cfg(any(windows, test))]
impl Step {
    // An already selected subset is indistinguishable from all pages.
    // Commit only after OUR Select All and positive ZIP selection.
    fn advance(&mut self, view: &Controls) -> Result<Action> {
        if !view.panel {
            if *self == Self::Open && view.header {
                *self = Self::All;
                return Ok(Action::Open);
            }
            return Ok(Action::Wait);
        }
        if matches!(self, Self::Open | Self::All) {
            if view.zip.is_some() && !view.all {
                return Err("Stitch 已有选中项，无法确认范围。请在 Chrome 里按 Esc 清除选择后重试，未导出部分页面".into());
            }
            if view.all {
                *self = Self::Format;
                return Ok(Action::SelectAll);
            }
        } else if !view.all {
            match view.zip {
                Some(false) if *self == Self::Format => {
                    *self = Self::Download;
                    return Ok(Action::Zip);
                }
                Some(true) if view.submit => return Ok(Action::Export),
                _ => {}
            }
        }
        Ok(Action::Wait)
    }
}

pub(super) async fn download(
    project: Project,
    folder: std::path::PathBuf,
    stop: &CancellationToken,
    update: impl Fn(String),
) -> Result<File> {
    #[cfg(not(windows))]
    {
        let _ = (project.0, folder, stop, update);
        Err("当前仅 Windows 桌面版支持已登录的 Chrome 导出".into())
    }
    #[cfg(windows)]
    {
        use std::sync::Mutex;
        static SINGLE: Mutex<()> = Mutex::new(());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let token = stop.clone();
        let task = tauri::async_runtime::spawn_blocking(move || {
            let _lock = SINGLE
                .try_lock()
                .map_err(|_| "另一个 Chrome 导出正在进行，请等待完成")?;
            active(&token)?;
            #[cfg(feature = "smoke")]
            if std::env::var("LEYSENA_SMOKE_INTERACTIVE").as_deref() != Ok("1")
                && !(std::env::var("LEYSENA_SMOKE_PREVIEW").as_deref() == Ok("stitch-live")
                    && std::env::var("LEYSENA_LIVE_PROJECT").as_deref() == Ok(project.0.as_str()))
            {
                return Err("自动回归测试不会操作真实 Chrome".into());
            }
            let watch = desktop::export(&project, &folder, &token, |status| {
                let _ = tx.send(status.to_owned());
            })?;
            let _ = tx.send("Stitch 已全选并提交 ZIP，等待 Chrome 完成本次新下载".into());
            watch.wait(&token, |seconds| {
                let _ = tx.send(format!(
                    "等待 Chrome 完成本次新下载 · 已等 {seconds} 秒。若出现另存为提示，请保存到所选下载目录"
                ));
            })
        });
        while let Some(status) = rx.recv().await {
            update(status)
        }
        task.await.map_err(|_| "Chrome 导出未完成")?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_is_bound_to_an_exact_https_document() {
        for id in [
            "",
            " 123",
            "12/3",
            "-123",
            "123#",
            "１２３",
            "000000000000000000000000000000001",
        ] {
            assert!(Project::new(id).is_err())
        }
        let project = Project::new("123").unwrap();
        assert!(project.matches(&project.url()));
        assert!(project.matches("https://stitch.withgoogle.com/projects/123/?mode=design#one"));
        for url in [
            "https://stitch.google.com/projects/1234",
            "https://stitch.google.com/projects/123/draft",
            "https://stitch.google.com.evil.test/projects/123",
            "https://example.com/?p=https://stitch.google.com/projects/123",
            "https://other@stitch.google.com/projects/123",
            "http://stitch.google.com/projects/123",
            "https://stitch.google.com:8443/projects/123",
            "https://accounts.google.com/projects/123",
        ] {
            assert!(!project.matches(url), "{url}");
        }
    }
    #[test]
    fn no_repeated_click_or_download_of_a_subset_or_other_format() {
        let mut step = Step::default();
        let mut c = Controls {
            header: true,
            ..Default::default()
        };
        assert_eq!(step.advance(&c).unwrap(), Action::Open);
        assert_eq!(step.advance(&c).unwrap(), Action::Wait);
        c.panel = true;
        c.all = true;
        assert_eq!(step.advance(&c).unwrap(), Action::SelectAll);
        assert_eq!(step.advance(&c).unwrap(), Action::Wait);
        c.all = false;
        c.zip = Some(false);
        c.submit = true;
        assert_eq!(step.advance(&c).unwrap(), Action::Zip);
        assert_eq!(step.advance(&c).unwrap(), Action::Wait);
        c.zip = Some(true);
        c.submit = false;
        assert_eq!(step.advance(&c).unwrap(), Action::Wait);
        c.submit = true;
        assert_eq!(step.advance(&c).unwrap(), Action::Export);
        assert!(Step::Open.advance(&c).is_err());
        assert!(Step::All.advance(&c).is_err());
    }
}
