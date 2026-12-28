//! Windows UI Automation (MTA worker only). The only supported invocation
//! targets are the verified Stitch project's export controls. No keystrokes,
//! DevTools port, browser profile access, clipboard or extension required.
use super::{active, download::Watch, Action, Controls, Project, Step};
use crate::store::Result;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use windows::{
    core::{BOOL, BSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, HWND, LPARAM},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                COINIT_MULTITHREADED,
            },
            Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
        UI::{
            Accessibility::*,
            WindowsAndMessaging::{
                EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible,
            },
        },
    },
};

type Element = IUIAutomationElement;
const CHROME: &str = "请先打开已登录 Stitch 的 Google Chrome，保留原来的浏览器窗口再重试";
const ACCESS: &str = "Chrome 暂时没有提供可操作的项目页面，请在原窗口显示该 Stitch 标签后重试";
const WRONG: &str =
    "Chrome 已切换页面或项目地址不匹配，已停止操作。请在原窗口选中对应的 Stitch 项目";
const PANEL: &str = "未找到 Stitch 官方导出面板。请确认项目已加载且当前账号可导出";
const TARGET: &str = "Stitch 导出控件已变化或未就绪，已停止操作";
const EXPORT: &[&str] = &["Export", "导出", "匯出"];
const ALL: &[&str] = &[
    "Select All Press Ctrl + A",
    "Select All",
    "全选",
    "全选 按 Ctrl + A",
    "全選",
    "全選 按下 Ctrl + A",
];
const CLOSE: &[&str] = &["Close", "关闭", "關閉"];
const ZIP: &[&str] = &[".zip", "ZIP", "ZIP file"];
const PROJECT_TABS: &[&str] = &["Stitch - Projects", "Stitch - 项目", "Stitch - 專案"];

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn installed() -> Vec<PathBuf> {
    ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .into_iter()
        .filter_map(std::env::var_os)
        .filter_map(|base| {
            PathBuf::from(base)
                .join(r"Google\Chrome\Application\chrome.exe")
                .canonicalize()
                .ok()
        })
        .collect()
}

unsafe extern "system" fn window(hwnd: HWND, param: LPARAM) -> BOOL {
    // EnumWindows is synchronous. This pointer is valid until it returns.
    let list = &mut *(param.0 as *mut Vec<HWND>);
    let mut class = [0u16; 64];
    let count = GetClassNameW(hwnd, &mut class);
    if count > 0
        && IsWindowVisible(hwnd).as_bool()
        && class[..count as usize]
            .iter()
            .copied()
            .eq("Chrome_WidgetWin_1".encode_utf16())
    {
        list.push(hwnd);
    }
    BOOL(1)
}

fn chrome_windows() -> Result<Vec<(HWND, PathBuf)>> {
    let known = installed();
    let mut list = Vec::<HWND>::new();
    unsafe { EnumWindows(Some(window), LPARAM(&mut list as *mut _ as isize)) }
        .map_err(|_| CHROME)?;
    Ok(list
        .into_iter()
        .filter_map(|hwnd| unsafe {
            let mut pid = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut path = [0u16; 1024];
            let mut len = path.len() as u32;
            let read = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(path.as_mut_ptr()),
                &mut len,
            );
            let _ = CloseHandle(process);
            read.ok()?;
            let path = PathBuf::from(String::from_utf16(&path[..len as usize]).ok()?);
            if !path.file_name()?.eq_ignore_ascii_case("chrome.exe") {
                return None;
            }
            let path = path.canonicalize().ok()?;
            known.contains(&path).then_some((hwnd, path))
        })
        .collect())
}

fn matches(value: &str, labels: &[&str]) -> bool {
    let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
    labels
        .iter()
        .any(|label| label.eq_ignore_ascii_case(&value))
}
fn enabled(el: &Element) -> bool {
    unsafe { el.CurrentIsEnabled().is_ok_and(|b| b.as_bool()) }
}
fn selected(el: &Element) -> Option<bool> {
    unsafe {
        if let Ok(p) =
            el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
        {
            return p.CurrentIsSelected().ok().map(|b| b.as_bool());
        }
        if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
            return p.CurrentToggleState().ok().map(|v| v == ToggleState_On);
        }
        let p = el
            .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                UIA_LegacyIAccessiblePatternId,
            )
            .ok()?;
        p.CurrentState().ok().map(|s| s & 0x10 != 0)
    }
}
fn invoke(el: &Element, labels: &[&str], radio: bool) -> Result<()> {
    unsafe {
        if !enabled(el)
            || !el
                .CurrentName()
                .is_ok_and(|s| matches(&s.to_string(), labels))
            || !el.CurrentControlType().is_ok_and(|t| {
                t == if radio {
                    UIA_RadioButtonControlTypeId
                } else {
                    UIA_ButtonControlTypeId
                }
            })
        {
            return Err(TARGET.into());
        }
        if radio {
            if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                UIA_SelectionItemPatternId,
            ) {
                return p.Select().map_err(|_| TARGET.into());
            }
        }
        // Never retry a failed invoke with another pattern: it may already
        // have reached the site. The fallback is for unavailable patterns.
        if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
            return p.Invoke().map_err(|_| TARGET.into());
        }
        let p = el
            .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                UIA_LegacyIAccessiblePatternId,
            )
            .map_err(|_| TARGET)?;
        p.DoDefaultAction().map_err(|_| TARGET.into())
    }
}

struct Browser(IUIAutomation2);

impl Browser {
    // A page can contain an ARIA tablist with arbitrary labels. Never
    // activate a web tab masquerading as a Chrome tab, even on an otherwise
    // plausible project title.
    fn native_tab(&self, window: &Element, tab: &Element) -> bool {
        unsafe {
            let Ok(walker) = self.0.RawViewWalker() else {
                return false;
            };
            let mut current = tab.clone();
            for _ in 0..40 {
                let Ok(parent) = walker.GetParentElement(&current) else {
                    return false;
                };
                if self
                    .0
                    .CompareElements(&parent, window)
                    .is_ok_and(|same| same.as_bool())
                {
                    return true;
                }
                if !parent
                    .CurrentControlType()
                    .is_ok_and(|kind| kind != UIA_DocumentControlTypeId)
                {
                    return false;
                }
                current = parent;
            }
        }
        false
    }

    fn has_tabs(&self, root: &Element) -> bool {
        unsafe {
            let Ok(query) = self.0.CreatePropertyCondition(
                UIA_ControlTypePropertyId,
                &UIA_TabItemControlTypeId.0.into(),
            ) else {
                return false;
            };
            root.FindFirst(TreeScope_Descendants, &query)
                .is_ok_and(|tab| self.native_tab(root, &tab))
        }
    }

    fn document(&self, window: &Element) -> Option<Element> {
        unsafe {
            let condition = self
                .0
                .CreatePropertyCondition(
                    UIA_ControlTypePropertyId,
                    &UIA_DocumentControlTypeId.0.into(),
                )
                .ok()?;
            // Only the top document may authorize a project; never trust an
            // iframe or text on a different page claiming the same URL.
            window.FindFirst(TreeScope_Descendants, &condition).ok()
        }
    }

    fn verify(&self, window: &Element, doc: &Element, project: &Project) -> bool {
        let Some(active) = self.document(window) else {
            return false;
        };
        unsafe {
            self.0
                .CompareElements(&active, doc)
                .is_ok_and(|b| b.as_bool())
                && location(doc, project)
        }
    }

    // Use a cache request so a large design doesn't require one cross-process
    // round trip for every page element. Never collect form values or text.
    fn elements(
        &self,
        root: &Element,
        kinds: &[UIA_CONTROLTYPE_ID],
        labels: &[&str],
    ) -> Result<Vec<(String, Element)>> {
        unsafe {
            let mut filter: Option<IUIAutomationCondition> = None;
            for &kind in kinds {
                let next = self
                    .0
                    .CreatePropertyCondition(UIA_ControlTypePropertyId, &kind.0.into())
                    .map_err(|_| ACCESS)?;
                filter = Some(match filter {
                    None => next,
                    Some(prev) => self.0.CreateOrCondition(&prev, &next).map_err(|_| ACCESS)?,
                });
            }
            let mut filter = filter.ok_or(ACCESS)?;
            // Restrict the provider's result set before requesting names. The
            // client never receives titles of unrelated Chrome tabs.
            if kinds == [UIA_TabItemControlTypeId] {
                let mut names: Option<IUIAutomationCondition> = None;
                for &label in labels {
                    let exact = self
                        .0
                        .CreatePropertyConditionEx(
                            UIA_NamePropertyId,
                            &label.into(),
                            PropertyConditionFlags_IgnoreCase,
                        )
                        .map_err(|_| ACCESS)?;
                    names = Some(match names {
                        None => exact,
                        Some(prev) => self
                            .0
                            .CreateOrCondition(&prev, &exact)
                            .map_err(|_| ACCESS)?,
                    });
                }
                filter = self
                    .0
                    .CreateAndCondition(&filter, &names.ok_or(ACCESS)?)
                    .map_err(|_| ACCESS)?;
            }
            let req = self.0.CreateCacheRequest().map_err(|_| ACCESS)?;
            req.AddProperty(UIA_NamePropertyId).map_err(|_| ACCESS)?;
            let found = root
                .FindAllBuildCache(TreeScope_Descendants, &filter, &req)
                .map_err(|_| ACCESS)?;
            let count = found.Length().map_err(|_| ACCESS)?;
            if count > 5000 {
                return Err(ACCESS.into());
            }
            let mut out = Vec::new();
            for i in 0..count {
                let Ok(el) = found.GetElement(i) else {
                    continue;
                };
                let Ok(name) = el.CachedName() else { continue };
                let name = name.to_string();
                if matches(&name, labels) {
                    out.push((name, el))
                }
            }
            Ok(out)
        }
    }

    fn locate(
        &self,
        project: &Project,
        stop: &CancellationToken,
        progress: &impl Fn(&'static str),
    ) -> Result<(Element, Element)> {
        let windows = chrome_windows()?;
        #[cfg(feature = "smoke")]
        eprintln!("Chrome: {} verified window(s)", windows.len());
        if windows.is_empty() {
            return Err(CHROME.into());
        }
        let mut roots = Vec::new();
        for (hwnd, exe) in &windows {
            active(stop)?;
            let Ok(root) = (unsafe { self.0.ElementFromHandle(*hwnd) }) else {
                continue;
            };
            let doc = self.document(&root);
            #[cfg(feature = "smoke")]
            eprintln!(
                "Chrome: active document available={}, project matches={}",
                doc.is_some(),
                doc.as_ref().is_some_and(|d| location(d, project))
            );
            if let Some(doc) = doc.filter(|d| location(d, project)) {
                return Ok((root, doc));
            }
            if self.has_tabs(&root) {
                roots.push((root, exe));
            }
        }
        if roots.is_empty() {
            return Err(ACCESS.into());
        }
        // A tab title can only be used to reveal the tab. Verify its full
        // document URL again before interacting with anything inside it.
        let mut tabs = Vec::new();
        for (root, _) in &roots {
            for (_, tab) in self.elements(root, &[UIA_TabItemControlTypeId], PROJECT_TABS)? {
                if self.native_tab(root, &tab) {
                    tabs.push((root, tab))
                }
            }
        }
        active(stop)?;
        #[cfg(feature = "smoke")]
        eprintln!("Chrome: {} named Stitch tab(s)", tabs.len());
        if tabs.len() > 1 {
            return Err("有多个 Stitch 标签，请先在 Chrome 中选中目标项目".into());
        }
        if let Some((root, tab)) = tabs.pop() {
            if selected(&tab) == Some(true)
                || !self.native_tab(root, &tab)
                || !unsafe { tab.CurrentName() }
                    .is_ok_and(|n| matches(&n.to_string(), PROJECT_TABS))
            {
                return Err(WRONG.into());
            }
            progress("正在复用 Chrome 中的 Stitch 标签并核对项目");
            unsafe {
                tab.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                    UIA_SelectionItemPatternId,
                )
                .and_then(|p| p.Select())
                .map_err(|_| ACCESS)?;
            }
        } else {
            #[cfg(feature = "smoke")]
            if std::env::var("LEYSENA_SMOKE_PREVIEW").as_deref() == Ok("stitch-live") {
                return Err("实测仅复用已有的 Chrome 项目标签，本次没有新建标签".into());
            }
            if roots.len() != 1 {
                return Err(
                    "请在需要使用的 Chrome 窗口中选中该 Stitch 项目，避免使用错误的账号".into(),
                );
            }
            progress("正在原 Chrome 窗口打开项目，只请求一个标签页");
            open(roots[0].1, &project.url())?;
        }
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(32) {
            active(stop)?;
            for (root, _) in &roots {
                if let Some(doc) = self.document(root).filter(|d| location(d, project)) {
                    return Ok((root.clone(), doc));
                }
            }
            std::thread::sleep(Duration::from_millis(450));
        }
        Err(WRONG.into())
    }
}

fn location(doc: &Element, project: &Project) -> bool {
    unsafe {
        [
            UIA_ValueValuePropertyId,
            UIA_LegacyIAccessibleValuePropertyId,
        ]
        .into_iter()
        .any(|id| {
            doc.GetCurrentPropertyValue(id)
                .ok()
                .and_then(|v| BSTR::try_from(&v).ok())
                .is_some_and(|s| project.matches(&s.to_string()))
        })
    }
}

fn open(exe: &std::path::Path, url: &str) -> Result<()> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new(exe)
        .arg(url)
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|_| CHROME)?;
    Ok(())
}

// An ordinary URL hand-off must never enumerate page controls. Only use
// the executable of an existing verified Chrome instance.
#[cfg(not(feature = "smoke"))]
pub(super) fn open_link(url: &tauri::Url) -> Result<()> {
    let windows = chrome_windows()?;
    let (_, exe) = windows.first().ok_or("请先打开已登录的 Google Chrome")?;
    if windows.iter().any(|(_, path)| path != exe) {
        return Err("有多个不同版本的 Chrome 正在运行，无法确定目标浏览器".into());
    }
    open(exe, url.as_str())
}

#[derive(Default)]
struct Panel {
    header: Option<Element>,
    all: Option<Element>,
    zip: Option<Element>,
    submit: Option<Element>,
}

impl Panel {
    fn read(browser: &Browser, doc: &Element) -> Result<Self> {
        let regions = browser.elements(
            doc,
            &[
                UIA_GroupControlTypeId,
                UIA_PaneControlTypeId,
                UIA_CustomControlTypeId,
            ],
            EXPORT,
        )?;
        let mut panel = None;
        for (_, region) in regions {
            let buttons = browser.elements(
                &region,
                &[UIA_ButtonControlTypeId],
                &[CLOSE, EXPORT, ALL].concat(),
            )?;
            let one = |labels: &[&str]| -> Result<Option<Element>> {
                let mut targets = buttons.iter().filter(|(name, _)| matches(name, labels));
                let first = targets.next().map(|(_, el)| el.clone());
                if targets.next().is_some() {
                    return Err(TARGET.into());
                }
                Ok(first)
            };
            if one(CLOSE)?.is_none() {
                continue;
            }
            let submit = one(EXPORT)?;
            if submit.is_none() {
                continue;
            }
            let mut formats = browser.elements(&region, &[UIA_RadioButtonControlTypeId], ZIP)?;
            if panel.is_some() || formats.len() > 1 {
                return Err(TARGET.into());
            }
            panel = Some(Self {
                header: None,
                all: one(ALL)?,
                zip: formats.pop().map(|(_, el)| el),
                submit,
            });
        }
        if let Some(panel) = panel {
            return Ok(panel);
        }
        let mut headers = browser.elements(doc, &[UIA_ButtonControlTypeId], EXPORT)?;
        if headers.len() > 1 {
            return Err(PANEL.into());
        }
        Ok(Self {
            header: headers.pop().map(|(_, el)| el),
            ..Default::default()
        })
    }

    fn state(&self) -> Controls {
        Controls {
            header: self.header.as_ref().is_some_and(enabled),
            panel: self.submit.is_some(),
            all: self.all.as_ref().is_some_and(enabled),
            zip: self.zip.as_ref().and_then(selected),
            submit: self.submit.as_ref().is_some_and(enabled),
        }
    }
}

pub(super) fn export(
    project: &Project,
    downloads: &std::path::Path,
    stop: &CancellationToken,
    progress: impl Fn(&'static str),
) -> Result<Watch> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }.map_err(|_| ACCESS)?;
    let _apartment = Apartment;
    let browser = unsafe {
        let ui: IUIAutomation2 =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).map_err(|_| ACCESS)?;
        ui.SetConnectionTimeout(2500).map_err(|_| ACCESS)?;
        ui.SetTransactionTimeout(6500).map_err(|_| ACCESS)?;
        Browser(ui)
    };
    progress("正在查找已登录的 Chrome 并核对 Stitch 项目");
    let (window, doc) = browser.locate(project, stop, &progress)?;
    progress("已核对 Chrome 项目，正在查找 Stitch 官方导出入口");
    let mut step = Step::default();
    let mut start = Instant::now();
    #[cfg(feature = "smoke")]
    let mut previous = None;
    while start.elapsed() < Duration::from_secs(75) {
        active(stop)?;
        if !browser.verify(&window, &doc, project) {
            return Err(WRONG.into());
        }
        let panel = Panel::read(&browser, &doc)?;
        let state = panel.state();
        #[cfg(feature = "smoke")]
        if previous != Some((step, state)) {
            previous = Some((step, state));
            eprintln!(
                "Chrome: stage={step:?} export={} panel={} all={} zip={:?} submit={}",
                state.header, state.panel, state.all, state.zip, state.submit
            );
        }
        let action = step.advance(&state)?;
        if action != Action::Wait {
            active(stop)?;
            if !browser.verify(&window, &doc, project) {
                return Err(WRONG.into());
            }
            start = Instant::now();
        }
        match action {
            Action::Wait => {}
            Action::Open => {
                progress("正在打开当前项目的导出面板");
                invoke(panel.header.as_ref().ok_or(TARGET)?, EXPORT, false)?;
            }
            Action::SelectAll => {
                progress("正在 Stitch 导出面板全选，并检查 ZIP 格式");
                invoke(panel.all.as_ref().ok_or(TARGET)?, ALL, false)?;
            }
            Action::Zip => invoke(panel.zip.as_ref().ok_or(TARGET)?, ZIP, true)?,
            Action::Export => {
                let watch = Watch::arm(downloads)?;
                active(stop)?;
                if !browser.verify(&window, &doc, project)
                    || panel.zip.as_ref().and_then(selected) != Some(true)
                {
                    return Err(TARGET.into());
                }
                active(stop)?;
                invoke(panel.submit.as_ref().ok_or(TARGET)?, EXPORT, false)?;
                return Ok(watch);
            }
        }
        std::thread::sleep(Duration::from_millis(350));
    }
    Err(match step {
        Step::Open => PANEL,
        Step::All => "未找到 Stitch 导出面板中的全选控件，未下载任何文件",
        _ => "无法确认 Stitch 已全选且使用 ZIP 格式，未下载任何文件",
    }
    .into())
}
