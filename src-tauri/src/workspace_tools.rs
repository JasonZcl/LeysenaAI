//! Project-scoped file operations and an explicitly approved terminal. The
//! terminal's working directory is not a sandbox; its approval lives in agent.rs.
use crate::store::{err, text, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as V};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

pub(crate) const FILE_LIMIT: usize = 512 * 1024;
const OUTPUT_LIMIT: usize = 64 * 1024;
const FILE_COUNT: usize = 5000;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Change {
    pub path: String,
    pub before: Option<String>,
    pub after: Option<String>,
}

pub struct WorkspaceTools {
    root: PathBuf,
    observed: HashMap<String, Observed>,
    aliases: HashMap<String, String>,
}

struct Observed {
    body: String,
    ranges: Vec<(usize, usize)>,
}

impl Observed {
    fn record(&mut self, start: usize, end: usize) {
        self.ranges.push((start, end));
        self.ranges.sort_unstable();
        let mut merged: Vec<(usize, usize)> = Vec::new();
        for &(start, end) in &self.ranges {
            if let Some(last) = merged.last_mut().filter(|last| start <= last.1) {
                last.1 = last.1.max(end);
            } else {
                merged.push((start, end));
            }
        }
        self.ranges = merged;
    }

    fn covers(&self, start: usize, end: usize) -> bool {
        self.ranges.iter().any(|&(a, b)| a <= start && end <= b)
    }

    fn complete(&self) -> bool {
        self.covers(0, self.body.len())
    }
}

fn path_key(path: &Path) -> String {
    let value = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        value.to_lowercase()
    } else {
        value
    }
}

pub(crate) fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

pub(crate) fn ensure_single_link_file(file: &fs::File) -> Result<()> {
    let meta = file.metadata().map_err(err)?;
    if !meta.is_file() || linked(&meta) {
        return Err("仅支持普通项目文件".into());
    }
    #[cfg(windows)]
    let links = {
        use std::{ffi::c_void, os::windows::io::AsRawHandle};
        #[repr(C)]
        #[derive(Default)]
        struct FileInformation {
            attributes: u32,
            times: [[u32; 2]; 3],
            volume_serial: u32,
            size: [u32; 2],
            links: u32,
            index: [u32; 2],
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandle(
                file: *mut c_void,
                information: *mut FileInformation,
            ) -> i32;
        }
        let mut information = FileInformation::default();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0 {
            return Err(err(std::io::Error::last_os_error()));
        }
        u64::from(information.links)
    };
    #[cfg(unix)]
    let links = {
        use std::os::unix::fs::MetadataExt;
        meta.nlink()
    };
    #[cfg(not(any(windows, unix)))]
    return Err("当前平台无法验证文件硬链接".into());
    #[cfg(any(windows, unix))]
    if links != 1 {
        return Err("不处理具有多个硬链接的项目文件".into());
    }
    Ok(())
}

pub(crate) fn ensure_single_link(path: &Path) -> Result<()> {
    if linked(&fs::symlink_metadata(path).map_err(err)?) {
        return Err("不处理符号链接或连接点".into());
    }
    ensure_single_link_file(&fs::File::open(path).map_err(err)?)
}

fn check_root(root: &Path) -> Result<PathBuf> {
    if !root.is_absolute() || root.parent().is_none() {
        return Err("请选择具体项目目录".into());
    }
    // Check every existing component, including ancestors of the project.
    let mut cursor = PathBuf::new();
    for component in root.components() {
        cursor.push(component);
        if matches!(
            component,
            std::path::Component::Prefix(_) | std::path::Component::RootDir
        ) {
            continue;
        }
        if linked(&fs::symlink_metadata(&cursor).map_err(err)?) {
            return Err("项目路径不能经过符号链接或连接点".into());
        }
    }
    let canonical = root.canonicalize().map_err(err)?;
    if !canonical.is_dir() {
        return Err("项目目录不存在".into());
    }
    Ok(canonical)
}

// Both project tools and the selected-file editor pass lowercase names here.
// Only exact UI component filenames are exempt, never a parent directory,
// environment-qualified configuration, backup, or compound extension.
pub(crate) fn protected_settings_path(lower: &str, is_file: bool) -> bool {
    if !lower.contains("appsettings.") {
        return false;
    }
    let (parent, leaf) = lower.rsplit_once('/').unwrap_or(("", lower));
    !is_file
        || parent.contains("appsettings.")
        || !matches!(
            leaf,
            "appsettings.tsx" | "appsettings.jsx" | "appsettings.vue" | "appsettings.svelte"
        )
}

fn component_allowed(part: &str, is_file: bool) -> bool {
    let lower = part.to_lowercase();
    let base = lower.split('.').next().unwrap_or("");
    if part.is_empty()
        || matches!(part, "." | "..")
        || part.ends_with(['.', ' '])
        || part
            .chars()
            .any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
        || matches!(base, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
        || ["com", "lpt"].iter().any(|prefix| {
            lower.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix.split('.').next().unwrap_or(""),
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
        || matches!(
            lower.as_str(),
            "node_modules"
                | "target"
                | "vendor"
                | "build"
                | "dist"
                | "out"
                | "bin"
                | "obj"
                | "__pycache__"
                | "coverage"
                | "packages"
                | "credentials"
                | "secrets"
                | "venv"
        )
        || lower.starts_with(".env")
        || protected_settings_path(&lower, is_file)
        || [
            "credential",
            "private_key",
            "private-key",
            "service-account",
            "service_account",
            "secrets.",
            "password",
            "id_rsa",
            "id_ed25519",
            "id_ecdsa",
        ]
        .iter()
        .any(|p| lower.contains(p))
        || matches!(
            lower.as_str(),
            "auth.json" | "token.json" | "tokens.json" | "config.json.bak"
        )
        || [".pem", ".key", ".pfx", ".p12", ".keystore", ".kdbx"]
            .iter()
            .any(|ext| lower.ends_with(ext))
    {
        return false;
    }
    !lower.starts_with('.')
        || matches!(
            lower.as_str(),
            ".github"
                | ".vscode"
                | ".gitignore"
                | ".gitattributes"
                | ".gitmodules"
                | ".editorconfig"
                | ".dockerignore"
                | ".prettierrc"
                | ".prettierignore"
                | ".prettierrc.json"
                | ".prettierrc.yaml"
                | ".prettierrc.yml"
                | ".eslintrc"
                | ".eslintrc.json"
                | ".eslintrc.js"
                | ".eslintrc.cjs"
                | ".eslintignore"
                | ".stylelintrc"
                | ".browserslistrc"
                | ".nvmrc"
                | ".python-version"
                | ".tool-versions"
        )
}

pub(crate) fn relative(name: &str, allow_root: bool) -> Result<&str> {
    if allow_root && matches!(name, "" | ".") {
        return Ok("");
    }
    if name.len() > 1024
        || !name
            .rsplit('/')
            .enumerate()
            .all(|(index, part)| component_allowed(part, index == 0))
    {
        return Err("路径无效，或属于凭据、链接、依赖及构建目录".into());
    }
    Ok(name)
}

pub(crate) fn resolve(root: &Path, name: &str, allow_root: bool) -> Result<PathBuf> {
    if check_root(root)? != root {
        return Err("项目目录已变更".into());
    }
    let name = relative(name, allow_root)?;
    let mut path = root.to_owned();
    for part in name.split('/').filter(|x| !x.is_empty()) {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                let canonical = path.canonicalize().map_err(err)?;
                if linked(&meta) || !canonical.starts_with(root) {
                    return Err("不处理符号链接、连接点或项目外文件".into());
                }
                // Windows 8.3 aliases must not bypass the protected-name policy.
                if !canonical
                    .strip_prefix(root)
                    .map_err(err)?
                    .components()
                    .rev()
                    .enumerate()
                    .all(|(index, part)| {
                        part.as_os_str().to_str().is_some_and(|name| {
                            component_allowed(name, index == 0 && meta.is_file())
                        })
                    })
                {
                    return Err("文件实际路径属于凭据、依赖或构建目录".into());
                }
                path = canonical;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(err(error)),
        }
    }
    Ok(path)
}

pub(crate) fn contents(root: &Path, name: &str) -> Result<Option<String>> {
    let path = resolve(root, name, false)?;
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(err(error)),
    };
    if !meta.is_file() || meta.len() > FILE_LIMIT as u64 {
        return Err("仅支持 512 KiB 内的 UTF-8 项目文件".into());
    }
    let file = fs::File::open(path).map_err(err)?;
    ensure_single_link_file(&file)?;
    let mut bytes = Vec::new();
    file.take((FILE_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > FILE_LIMIT || bytes.contains(&0) {
        return Err("文件过大或包含二进制数据".into());
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "文件不是 UTF-8 文本".into())
}

fn valid_content(content: &str) -> Result<()> {
    if content.len() > FILE_LIMIT || content.contains('\0') {
        return Err("文件内容超过 512 KiB 或包含二进制数据".into());
    }
    Ok(())
}

fn clip(value: &str, limit: usize) -> &str {
    let mut end = value.len().min(limit);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

impl WorkspaceTools {
    pub fn new(root: &Path) -> Result<Self> {
        Ok(Self {
            root: check_root(root)?,
            observed: HashMap::new(),
            aliases: HashMap::new(),
        })
    }

    fn observation_key(&self, path: &str) -> Result<String> {
        let actual = path_key(&resolve(&self.root, path, false)?);
        if self.observed.contains_key(&actual) {
            return Ok(actual);
        }
        Ok(self
            .aliases
            .get(&path_key(Path::new(path)))
            .cloned()
            .unwrap_or(actual))
    }

    fn observation(&self, path: &str) -> Result<Option<&Observed>> {
        Ok(self.observed.get(&self.observation_key(path)?))
    }

    fn files(&self, directory: &str) -> Result<(Vec<String>, bool)> {
        let dir = resolve(&self.root, directory, true)?;
        if !dir.is_dir() {
            return Err("请选择项目内目录".into());
        }
        let mut files = Vec::new();
        let mut stack = vec![(dir, relative(directory, true)?.to_owned(), 0usize)];
        let mut visited = 0usize;
        let mut truncated = false;
        while let Some((dir, prefix, depth)) = stack.pop() {
            if resolve(&self.root, &prefix, true)? != dir {
                return Err("扫描期间项目目录发生变化".into());
            }
            for entry in fs::read_dir(dir).map_err(err)? {
                visited += 1;
                if visited > 35_000 || files.len() >= FILE_COUNT {
                    truncated = true;
                    break;
                }
                let entry = entry.map_err(err)?;
                let name = entry.file_name().to_string_lossy().to_string();
                if !component_allowed(&name, entry.file_type().map_err(err)?.is_file()) {
                    continue;
                }
                let path = if prefix.is_empty() {
                    name
                } else {
                    format!("{prefix}/{name}")
                };
                let meta = fs::symlink_metadata(entry.path()).map_err(err)?;
                if linked(&meta) {
                    continue;
                }
                if meta.is_dir() {
                    if depth < 24 {
                        stack.push((entry.path(), path, depth + 1));
                    } else {
                        truncated = true;
                    }
                } else if meta.is_file()
                    && meta.len() <= FILE_LIMIT as u64
                    && ensure_single_link(&entry.path()).is_ok()
                {
                    files.push(path);
                }
            }
            if visited > 35_000 || files.len() >= FILE_COUNT {
                break;
            }
        }
        files.sort();
        Ok((files, truncated))
    }

    pub fn query(&mut self, action: &V) -> Result<V> {
        let path = text(action, "path");
        match text(action, "tool") {
            "list_files" => {
                let (files, mut truncated) = self.files(path)?;
                let mut used = 0;
                let files = files
                    .into_iter()
                    .take_while(|p| {
                        used += p.len() + 4;
                        if used > OUTPUT_LIMIT {
                            truncated = true;
                            false
                        } else {
                            true
                        }
                    })
                    .collect::<Vec<_>>();
                Ok(json!({"files":files,"truncated":truncated}))
            }
            "read_file" => {
                let body = contents(&self.root, path)?.ok_or("文件不存在")?;
                let start = action["start_line"].as_u64().unwrap_or(1).max(1) as usize;
                let max = action["max_lines"].as_u64().unwrap_or(200).clamp(1, 1000) as usize;
                // Keep the exact bytes, including CRLF and the final newline, so
                // a copied snippet can be used by replace_text without guessing.
                let lines = body.split_inclusive('\n').collect::<Vec<_>>();
                let total = lines.len();
                let begin: usize = lines.iter().take(start - 1).map(|line| line.len()).sum();
                let selected_len: usize = lines
                    .iter()
                    .skip(start - 1)
                    .take(max)
                    .map(|line| line.len())
                    .sum();
                let result = clip(&body[begin..begin + selected_len], OUTPUT_LIMIT);
                let end = begin + result.len();
                let truncated = end < body.len();
                let key = path_key(&resolve(&self.root, path, false)?);
                self.aliases.insert(path_key(Path::new(path)), key.clone());
                let observed = self.observed.entry(key).or_insert_with(|| Observed {
                    body: body.clone(),
                    ranges: Vec::new(),
                });
                if observed.body != body {
                    observed.body = body.clone();
                    observed.ranges.clear();
                }
                observed.record(begin, end);
                let fully_read = observed.complete();
                let read_bytes: usize = observed.ranges.iter().map(|(a, b)| b - a).sum();
                let next_start_line = if truncated {
                    let mut offset = 0;
                    lines
                        .iter()
                        .position(|line| {
                            offset += line.len();
                            offset > end
                        })
                        .map(|index| index + 1)
                } else {
                    None
                };
                let value = json!({"path":path,"start_line":start,"total_lines":total,"content":result,"truncated":truncated,
                    "fully_read":fully_read,"read_bytes":read_bytes,"total_bytes":body.len(),"next_start_line":next_start_line});
                Ok(value)
            }
            "search" => {
                let needle = text(action, "query");
                if needle.is_empty() || needle.len() > 4096 {
                    return Err("请输入不超过 4096 字节的搜索文本".into());
                }
                let target = resolve(&self.root, path, true)?;
                let (files, mut truncated) = if target.is_file() {
                    (vec![path.to_owned()], false)
                } else {
                    self.files(path)?
                };
                let mut matches = Vec::new();
                let mut used = 0;
                let mut bytes = 0;
                'files: for path in files {
                    let Ok(Some(body)) = contents(&self.root, &path) else {
                        continue;
                    };
                    bytes += body.len();
                    if bytes > 16 * 1024 * 1024 {
                        truncated = true;
                        break;
                    }
                    for (line, value) in body.lines().enumerate() {
                        if value.contains(needle) {
                            let item = json!({"path":path,"line":line+1,"text":clip(value,2000)});
                            used += item.to_string().len();
                            if matches.len() >= 200 || used > OUTPUT_LIMIT {
                                truncated = true;
                                break 'files;
                            }
                            matches.push(item);
                        }
                    }
                }
                Ok(json!({"matches":matches,"truncated":truncated}))
            }
            _ => Err("未知项目读取工具".into()),
        }
    }

    fn before(&self, path: &str) -> Result<Option<String>> {
        let current = contents(&self.root, path)?;
        let observed = self.observation(path)?;
        if let Some(body) = &current {
            if !observed.is_some_and(|seen| &seen.body == body) {
                return Err(format!("请先 read_file 读取 {path}；文件可能已在外部修改"));
            }
        } else if observed.is_some() {
            return Err(format!("{path} 已在读取后被删除，请先确认项目文件变化"));
        }
        Ok(current)
    }

    pub fn plan(&mut self, action: &V) -> Result<Vec<Change>> {
        let path = text(action, "path");
        let before = self.before(path)?;
        if before.is_some()
            && matches!(
                text(action, "tool"),
                "write_file" | "delete_file" | "move_file"
            )
            && !self.observation(path)?.is_some_and(Observed::complete)
        {
            return Err("文件尚未完整读取，请分段 read_file 读完后再覆盖、删除或移动；局部修改可用 replace_text".into());
        }
        let after = match text(action, "tool") {
            "write_file" => Some(
                action["content"]
                    .as_str()
                    .ok_or("缺少文件内容")?
                    .to_string(),
            ),
            "replace_text" => {
                let old = action["old"]
                    .as_str()
                    .filter(|x| !x.is_empty())
                    .ok_or("替换内容不能为空")?;
                let new = action["new"].as_str().ok_or("缺少替换后的内容")?;
                let source = before.as_ref().ok_or("文件不存在")?;
                let crlf = source.contains("\r\n")
                    && source
                        .split("\r\n")
                        .all(|part| !part.contains(['\r', '\n']));
                let matched_old =
                    if crlf && !source.contains(old) && old.contains('\n') && !old.contains('\r') {
                        old.replace('\n', "\r\n")
                    } else {
                        old.to_owned()
                    };
                if source.matches(matched_old.as_str()).count() != 1 {
                    return Err("待替换文本必须在文件中恰好出现一次，请扩大上下文".into());
                }
                let start = source.find(matched_old.as_str()).unwrap();
                if !self
                    .observation(path)?
                    .is_some_and(|seen| seen.covers(start, start + matched_old.len()))
                {
                    return Err("待替换文本尚未完整读取，请先 read_file 读取对应片段".into());
                }
                let replacement = if crlf {
                    new.replace("\r\n", "\n").replace('\n', "\r\n")
                } else {
                    new.to_owned()
                };
                Some(source.replacen(matched_old.as_str(), &replacement, 1))
            }
            "delete_file" => {
                if before.is_none() {
                    return Err("文件不存在".into());
                }
                None
            }
            "move_file" => {
                let to = text(action, "to");
                relative(to, false)?;
                let body = before.as_ref().ok_or("文件不存在")?;
                if contents(&self.root, to)?.is_some() || path.eq_ignore_ascii_case(to) {
                    return Err("目标文件已存在或与原路径相同".into());
                }
                return Ok(vec![
                    Change {
                        path: to.into(),
                        before: None,
                        after: Some(body.clone()),
                    },
                    Change {
                        path: path.into(),
                        before,
                        after: None,
                    },
                ]);
            }
            _ => return Err("未知项目修改工具".into()),
        };
        if let Some(body) = &after {
            valid_content(body)?;
        }
        Ok(vec![Change {
            path: path.into(),
            before,
            after,
        }])
    }

    pub fn apply(&mut self, changes: &[Change]) -> Result<()> {
        let keys = changes
            .iter()
            .map(|change| self.observation_key(&change.path))
            .collect::<Result<Vec<_>>>()?;
        apply_changes(&self.root, changes)?;
        for (change, key) in changes.iter().zip(keys) {
            if let Some(body) = &change.after {
                // A partial read never becomes complete merely because a local
                // replacement succeeded. Re-read that new version to accumulate
                // coverage again; full rewrites and new files remain fully known.
                let complete = change.before.is_none()
                    || self.observed.get(&key).is_some_and(Observed::complete);
                self.observed.insert(
                    key.clone(),
                    Observed {
                        body: body.clone(),
                        ranges: if complete {
                            vec![(0, body.len())]
                        } else {
                            Vec::new()
                        },
                    },
                );
                self.aliases.insert(path_key(Path::new(&change.path)), key);
            } else {
                self.observed.remove(&key);
                self.aliases
                    .retain(|_, value| value.as_str() != key.as_str());
            }
        }
        Ok(())
    }
}

fn write_one(root: &Path, change: &Change) -> Result<()> {
    if contents(root, &change.path)? != change.before {
        return Err(format!("{} 已变化，请重新读取后操作", change.path));
    }
    let path = resolve(root, &change.path, false)?;
    if let Some(after) = &change.after {
        valid_content(after)?;
        // Create each parent separately and recheck it, never follow a new link.
        let mut dir = root.to_owned();
        for part in change
            .path
            .split('/')
            .take(change.path.split('/').count() - 1)
        {
            dir.push(part);
            if !dir.exists() {
                fs::create_dir(&dir).map_err(err)?;
            }
            if linked(&fs::symlink_metadata(&dir).map_err(err)?)
                || !dir.canonicalize().map_err(err)?.starts_with(root)
            {
                return Err("父目录已变化".into());
            }
        }
        let mut temp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("文件路径无效")?).map_err(err)?;
        temp.write_all(after.as_bytes()).map_err(err)?;
        if change.before.is_some() {
            let permissions = fs::metadata(&path).map_err(err)?.permissions();
            if permissions.readonly() {
                return Err("文件只读".into());
            }
            temp.as_file().set_permissions(permissions).map_err(err)?;
        }
        temp.as_file().sync_all().map_err(err)?;
        if contents(root, &change.path)? != change.before {
            return Err("文件在写入前发生变化".into());
        }
        if change.before.is_none() {
            temp.persist_noclobber(&path).map_err(err)?;
        } else {
            temp.persist(&path).map_err(err)?;
        }
    } else {
        fs::remove_file(resolve(root, &change.path, false)?).map_err(err)?;
    }
    Ok(())
}

fn apply_changes(root: &Path, changes: &[Change]) -> Result<()> {
    if changes.is_empty() || changes.len() > 64 {
        return Err("每次修改需包含 1 至 64 个文件".into());
    }
    apply_batch(root, changes)
}

// A complete turn can exceed the per-operation limit (each move has two
// paths). Validate the entire batch before replacing any file.
fn apply_batch(root: &Path, changes: &[Change]) -> Result<()> {
    let mut names = HashSet::new();
    for change in changes {
        let path = resolve(root, &change.path, false)?;
        if !names.insert(path_key(&path)) {
            return Err(format!("{} 与另一项文件路径重复，请逐步核对", change.path));
        }
        if let Some(body) = &change.after {
            valid_content(body)?;
        }
        if contents(root, &change.path).map_err(|e| format!("{}：{e}", change.path))?
            != change.before
        {
            return Err(format!("{} 已变化，请重新读取后操作", change.path));
        }
        if change.before != change.after
            && change.before.is_some()
            && fs::metadata(&path).map_err(err)?.permissions().readonly()
        {
            return Err(format!("{} 为只读文件", change.path));
        }
    }
    for (index, change) in changes.iter().enumerate() {
        // An intermediate path (e.g. A -> B -> C) may have no net change.
        // Check it above, but never touch it or remove a nonexistent file.
        if change.before == change.after {
            continue;
        }
        if let Err(error) = write_one(root, change) {
            let mut failed = Vec::new();
            for previous in changes[..index]
                .iter()
                .rev()
                .filter(|c| c.before != c.after)
            {
                let inverse = Change {
                    path: previous.path.clone(),
                    before: previous.after.clone(),
                    after: previous.before.clone(),
                };
                if write_one(root, &inverse).is_err() {
                    failed.push(previous.path.clone());
                }
            }
            return Err(if failed.is_empty() {
                format!("修改失败，已回滚本次已写文件：{error}")
            } else {
                format!(
                    "修改失败：{error}；以下文件回滚遇到冲突，请手动核对：{}",
                    failed.join("、")
                )
            });
        }
    }
    Ok(())
}

pub fn undo(root: &Path, changes: &[Change], commit: impl FnOnce() -> Result<()>) -> Result<()> {
    let root = check_root(root)?;
    let mut inverse = changes
        .iter()
        .rev()
        .map(|c| Change {
            path: c.path.clone(),
            before: c.after.clone(),
            after: c.before.clone(),
        })
        .collect::<Vec<_>>();
    // Restore missing files before removing their former move destinations.
    inverse.sort_by_key(|change| change.after.is_none());
    apply_batch(&root, &inverse)?;
    if let Err(error) = commit() {
        return Err(match apply_batch(&root, changes) {
            Ok(()) => format!("无法保存撤销记录，文件已恢复到撤销前：{error}"),
            Err(conflict) => {
                format!("无法保存撤销记录：{error}。恢复文件时发生冲突，请手动核对：{conflict}")
            }
        });
    }
    Ok(())
}

pub fn matches_applied(root: &Path, changes: &[Change]) -> bool {
    let Ok(root) = check_root(root) else {
        return false;
    };
    !changes.is_empty()
        && changes.iter().all(|change| {
            contents(&root, &change.path).is_ok_and(|current| current == change.after)
        })
}

// A Windows job owns the entire descendant tree. The child waits for a stdin
// handshake before user code runs, closing the spawn/assignment race.
#[cfg(windows)]
mod process_tree {
    use super::*;
    use std::ffi::c_void;
    #[repr(C)]
    #[derive(Default)]
    struct Basic {
        process_time: i64,
        job_time: i64,
        flags: u32,
        min_working: usize,
        max_working: usize,
        active: u32,
        affinity: usize,
        priority: u32,
        scheduling: u32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct Extended {
        basic: Basic,
        io: [u64; 6],
        process_memory: usize,
        job_memory: usize,
        peak_process: usize,
        peak_job: usize,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            class: i32,
            info: *const c_void,
            len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn TerminateJobObject(job: *mut c_void, code: u32) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    pub struct Guard(isize);
    impl Guard {
        pub fn new(child: &tokio::process::Child) -> Result<Self> {
            let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if job.is_null() {
                return Err(err(std::io::Error::last_os_error()));
            }
            let guard = Self(job as isize);
            let mut info = Extended::default();
            info.basic.flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            let process = child.raw_handle().ok_or("无法取得终端进程句柄")?;
            if unsafe {
                SetInformationJobObject(
                    job,
                    9,
                    &info as *const _ as *const c_void,
                    std::mem::size_of::<Extended>() as u32,
                )
            } == 0
                || unsafe { AssignProcessToJobObject(job, process) } == 0
            {
                return Err(format!(
                    "无法建立终端进程隔离生命周期：{}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(guard)
        }
        pub fn stop(&self) {
            unsafe {
                TerminateJobObject(self.0 as *mut c_void, 1);
            }
        }
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0 as *mut c_void);
            }
        }
    }
}

#[cfg(not(windows))]
mod process_tree {
    use super::*;
    pub struct Guard(u32);
    impl Guard {
        pub fn new(child: &tokio::process::Child) -> Result<Self> {
            Ok(Self(child.id().ok_or("终端进程已退出")?))
        }
        pub fn stop(&self) {
            let _ = std::process::Command::new("/bin/kill")
                .args(["-KILL", "--", &format!("-{}", self.0)])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            self.stop();
        }
    }
}

fn emit_text(
    value: &str,
    output: &mut String,
    truncated: &mut bool,
    update: &mut impl FnMut(&str),
) {
    let chunk = clip(value, OUTPUT_LIMIT.saturating_sub(output.len()));
    if chunk.len() < value.len() {
        *truncated = true;
    }
    if !chunk.is_empty() {
        output.push_str(chunk);
        update(chunk);
    }
}

fn decode(
    bytes: &[u8],
    pending: &mut Vec<u8>,
    last: bool,
    output: &mut String,
    truncated: &mut bool,
    update: &mut impl FnMut(&str),
) {
    pending.extend_from_slice(bytes);
    loop {
        match std::str::from_utf8(pending) {
            Ok(value) => {
                emit_text(value, output, truncated, update);
                pending.clear();
                break;
            }
            Err(error) => {
                let valid = error.valid_up_to();
                if valid > 0 {
                    emit_text(
                        std::str::from_utf8(&pending[..valid]).unwrap(),
                        output,
                        truncated,
                        update,
                    );
                }
                if let Some(invalid) = error.error_len() {
                    emit_text("�", output, truncated, update);
                    pending.drain(..valid + invalid);
                } else {
                    pending.drain(..valid);
                    break;
                }
            }
        }
    }
    if last && !pending.is_empty() {
        emit_text("�", output, truncated, update);
        pending.clear();
    }
}

fn shell_command(script: &str) -> tokio::process::Command {
    #[cfg(windows)]
    {
        use base64::Engine;
        // EncodedCommand otherwise reduces a failing native command to status 1.
        // Only propagate LASTEXITCODE when the last statement actually failed.
        let wrapper = format!(
            r#"[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$leysenaGate = [Console]::In.ReadLine()
if ($leysenaGate -cne '__LEYSENA_GO__') {{ exit 125 }}
{script}
if (-not $?) {{
    if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) {{ exit $LASTEXITCODE }}
    exit 1
}}"#
        );
        let bytes = wrapper
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let mut cmd = tokio::process::Command::new("powershell.exe");
        cmd.args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            &encoded,
        ])
        .creation_flags(0x08000000);
        cmd
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::process::CommandExt;
        let mut cmd = tokio::process::Command::new("/bin/sh");
        cmd.arg("-c")
            .arg(format!("IFS= read -r _leysena_ready && [ \"$_leysena_ready\" = '__LEYSENA_GO__' ] || exit 125\n{script}"));
        cmd.as_std_mut().process_group(0);
        cmd
    }
}

async fn release_command(
    stdin: &mut tokio::process::ChildStdin,
    stop: &CancellationToken,
) -> Result<bool> {
    // Cancellation may have arrived while spawning or assigning the job. EOF
    // and a rejected handshake must never grant execution to the wrapper.
    if stop.is_cancelled() {
        return Ok(false);
    }
    tokio::select! {
        biased;
        _ = stop.cancelled() => Ok(false),
        result = stdin.write_all(b"__LEYSENA_GO__\n") => result.map(|_|true).map_err(err),
    }
}

pub async fn command(
    root: &Path,
    action: &V,
    stop: &CancellationToken,
    mut update: impl FnMut(&str),
) -> Result<V> {
    let root = check_root(root)?;
    let cwd = resolve(&root, text(action, "cwd"), true)?;
    if !cwd.is_dir() {
        return Err("终端工作目录不存在".into());
    }
    let script = text(action, "command");
    if script.trim().is_empty() || script.len() > 32 * 1024 || script.contains('\0') {
        return Err("请输入不超过 32 KiB 的终端命令".into());
    }
    let seconds = action["timeout_secs"].as_u64().unwrap_or(120).clamp(1, 300);
    if stop.is_cancelled() {
        return Ok(
            json!({"output":"","exit_code":null,"cancelled":true,"timed_out":false,"truncated":false}),
        );
    }
    let mut cmd = shell_command(script);
    let started = Instant::now();
    let mut child = cmd
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动终端：{e}"))?;
    let tree = process_tree::Guard::new(&child)?;
    let mut stdout = child.stdout.take().ok_or("无法读取终端输出")?;
    let mut stderr = child.stderr.take().ok_or("无法读取终端错误输出")?;
    let mut stdin = child.stdin.take().ok_or("无法启动终端命令")?;
    let released = release_command(&mut stdin, stop).await?;
    drop(stdin);
    if !released {
        tree.stop();
        let _ = child.start_kill();
        let status = child.wait().await.map_err(err)?;
        return Ok(
            json!({"output":"","exit_code":status.code(),"cancelled":true,"timed_out":false,"truncated":false,"duration_ms":started.elapsed().as_millis() as u64}),
        );
    }
    let mut output = String::new();
    let mut truncated = false;
    let mut timed_out = false;
    let mut cancelled = false;
    let mut status = None;
    let mut out_done = false;
    let mut err_done = false;
    let mut out_buf = [0u8; 4096];
    let mut err_buf = [0u8; 4096];
    let mut out_pending = Vec::new();
    let mut err_pending = Vec::new();
    let deadline = tokio::time::sleep(Duration::from_secs(seconds));
    tokio::pin!(deadline);
    while status.is_none() || !out_done || !err_done {
        tokio::select! {
            _=stop.cancelled(), if !cancelled => { cancelled=true; tree.stop(); let _=child.start_kill(); }
            _=&mut deadline, if !timed_out => { timed_out=true; tree.stop(); let _=child.start_kill(); }
            result=stdout.read(&mut out_buf), if !out_done => { let n=result.map_err(err)?; out_done=n==0; decode(&out_buf[..n],&mut out_pending,out_done,&mut output,&mut truncated,&mut update); }
            result=stderr.read(&mut err_buf), if !err_done => { let n=result.map_err(err)?; err_done=n==0; decode(&err_buf[..n],&mut err_pending,err_done,&mut output,&mut truncated,&mut update); }
            result=child.wait(), if status.is_none() => { status=Some(result.map_err(err)?); tree.stop(); }
        }
    }
    Ok(
        json!({"output":output,"exit_code":status.and_then(|s|s.code()),"timed_out":timed_out,"cancelled":cancelled,"truncated":truncated,"duration_ms":started.elapsed().as_millis() as u64}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project_dir() -> tempfile::TempDir {
        // macOS TMPDIR commonly starts with the /var symlink. Use the same
        // physical root as the project picker, keeping symlinks inside the fixture.
        if cfg!(target_os = "macos") {
            tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap()
        } else {
            tempfile::tempdir().unwrap()
        }
    }

    fn read(tools: &mut WorkspaceTools, path: &str) {
        tools
            .query(&json!({"tool":"read_file","path":path}))
            .unwrap();
    }
    #[test]
    fn create_edit_move_delete_and_conflict_checked_undo() {
        let dir = project_dir();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        let create = tools
            .plan(&json!({"tool":"write_file","path":"src/demo.rs","content":"old\n"}))
            .unwrap();
        tools.apply(&create).unwrap();
        read(&mut tools, "src/demo.rs");
        let replace = tools
            .plan(&json!({"tool":"replace_text","path":"src/demo.rs","old":"old","new":"new"}))
            .unwrap();
        tools.apply(&replace).unwrap();
        let rename = tools
            .plan(&json!({"tool":"move_file","path":"src/demo.rs","to":"src/renamed.rs"}))
            .unwrap();
        tools.apply(&rename).unwrap();
        assert!(!dir.path().join("src/demo.rs").exists());
        let remove = tools
            .plan(&json!({"tool":"delete_file","path":"src/renamed.rs"}))
            .unwrap();
        tools.apply(&remove).unwrap();
        undo(dir.path(), &remove, || Ok(())).unwrap();
        undo(dir.path(), &rename, || Ok(())).unwrap();
        fs::write(dir.path().join("src/demo.rs"), "user edit").unwrap();
        assert!(undo(dir.path(), &replace, || Ok(())).is_err());
        assert_eq!(
            fs::read_to_string(dir.path().join("src/demo.rs")).unwrap(),
            "user edit"
        );
    }
    #[test]
    fn writes_require_read_and_conflicts_do_not_touch_any_file() {
        let dir = project_dir();
        fs::write(dir.path().join("a.txt"), "a").unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        let action = json!({"tool":"write_file","path":"a.txt","content":"b"});
        assert!(tools.plan(&action).is_err());
        read(&mut tools, "a.txt");
        let edits = tools.plan(&action).unwrap();
        fs::write(dir.path().join("a.txt"), "external").unwrap();
        let mut batch = vec![Change {
            path: "new.txt".into(),
            before: None,
            after: Some("new".into()),
        }];
        batch.extend(edits);
        assert!(tools.apply(&batch).is_err());
        assert!(!dir.path().join("new.txt").exists());
    }
    #[test]
    fn rollback_restores_prior_items_after_later_write_failure() {
        let dir = project_dir();
        let blocker = dir.path().join("readonly.txt");
        fs::write(&blocker, "file").unwrap();
        let original = fs::metadata(&blocker).unwrap().permissions();
        let mut readonly = original.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&blocker, readonly).unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        let changes = [
            Change {
                path: "new.txt".into(),
                before: None,
                after: Some("new".into()),
            },
            Change {
                path: "readonly.txt".into(),
                before: Some("file".into()),
                after: Some("new".into()),
            },
        ];
        assert!(tools.apply(&changes).is_err());
        assert!(!dir.path().join("new.txt").exists());
        assert_eq!(fs::read_to_string(&blocker).unwrap(), "file");
        fs::set_permissions(&blocker, original).unwrap();
    }
    #[test]
    fn paths_exclude_secrets_devices_and_builds_but_allow_project_configs() {
        let dir = project_dir();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        for path in [
            "../out.txt",
            "/absolute.txt",
            "C:/x.txt",
            "a\\b.txt",
            "CON.txt",
            "LPT1",
            "com².txt",
            "file:stream",
            ".git/config",
            ".env",
            ".env.example",
            ".npmrc",
            ".ssh/id_rsa",
            "secrets.json",
            "appsettings.Development.json",
            "node_modules/a.js",
            "target/a.rs",
            "x./a.txt",
            "a//b.txt",
        ] {
            assert!(
                tools
                    .plan(&json!({"tool":"write_file","path":path,"content":"x"}))
                    .is_err(),
                "{path}"
            );
        }
        for path in [".gitignore", ".github/workflows/check.yml", ".editorconfig"] {
            let changes = tools
                .plan(&json!({"tool":"write_file","path":path,"content":"text"}))
                .unwrap();
            tools.apply(&changes).unwrap();
        }
        assert_eq!(
            tools.query(&json!({"tool":"list_files"})).unwrap()["files"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
    }
    #[test]
    fn settings_components_are_visible_without_exposing_configuration_or_directories() {
        let dir = project_dir();
        let root = dir.path();
        let visible = [
            "src/AppSettings.jsx",
            "src/AppSettings.svelte",
            "src/AppSettings.tsx",
            "src/AppSettings.vue",
        ];
        let hidden = [
            "appsettings.json",
            "src/AppSettings.Development.json",
            "src/AppSettings.tsx.json",
            "src/AppSettings.Production.tsx",
            "config/AppSettings.tsx/Component.tsx",
            "credentials/AppSettings.tsx",
        ];
        for name in visible.iter().chain(&hidden) {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "fixture marker").unwrap();
        }
        let mut tools = WorkspaceTools::new(root).unwrap();
        let list = tools.query(&json!({"tool":"list_files"})).unwrap();
        assert_eq!(list["files"], json!(visible));
        let search = tools
            .query(&json!({"tool":"search","query":"marker"}))
            .unwrap();
        let found: Vec<_> = search["matches"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| text(item, "path"))
            .collect();
        assert_eq!(found, visible);
        for path in visible {
            let result = tools
                .query(&json!({"tool":"read_file","path":path}))
                .unwrap();
            assert_eq!(result["content"], "fixture marker");
        }
        for path in hidden {
            assert!(
                tools
                    .query(&json!({"tool":"read_file","path":path}))
                    .is_err(),
                "{path}"
            );
        }
        assert!(tools
            .query(&json!({"tool":"list_files","path":"config/AppSettings.tsx"}))
            .is_err());
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"new/AppSettings.tsx/demo.js","content":"x"}))
            .is_err());
    }
    #[test]
    fn queries_are_bounded_and_search_does_not_grant_write() {
        let dir = project_dir();
        fs::write(dir.path().join("large.txt"), "needle 中文\n".repeat(20000)).unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        let result = tools
            .query(&json!({"tool":"search","query":"needle"}))
            .unwrap();
        assert_eq!(result["truncated"], true);
        assert!(tools
            .plan(&json!({"tool":"delete_file","path":"large.txt"}))
            .is_err());
        let result = tools
            .query(&json!({"tool":"read_file","path":"large.txt","start_line":2,"max_lines":1}))
            .unwrap();
        assert_eq!(result["content"], "needle 中文\n");
        assert_eq!(result["truncated"], true);
        fs::write(dir.path().join("binary.txt"), [0, 1, 2]).unwrap();
        assert!(tools
            .query(&json!({"tool":"read_file","path":"binary.txt"}))
            .is_err());
    }

    #[test]
    fn exact_crlf_snippets_can_be_replaced_without_changing_unread_lines() {
        let dir = project_dir();
        let file = dir.path().join("windows.txt");
        fs::write(&file, "first\r\nsecond\r\nthird\r\n").unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        let result = tools
            .query(&json!({"tool":"read_file","path":"windows.txt","max_lines":2}))
            .unwrap();
        assert_eq!(result["content"], "first\r\nsecond\r\n");
        assert_eq!(result["fully_read"], false);
        assert_eq!(result["next_start_line"], 3);
        let changes = tools
            .plan(&json!({"tool":"replace_text","path":"windows.txt","old":result["content"],"new":"updated\r\n"}))
            .unwrap();
        tools.apply(&changes).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "updated\r\nthird\r\n");
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"windows.txt","content":"truncated"}))
            .is_err());
        read(&mut tools, "windows.txt");
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"windows.txt","content":"complete\r\n"}))
            .is_ok());
    }

    #[test]
    fn lf_model_snippets_match_uniform_crlf_but_never_normalize_mixed_files() {
        let dir = project_dir();
        let file = dir.path().join("windows.txt");
        fs::write(&file, "first\r\nsecond\r\nthird\r\n").unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        read(&mut tools, "windows.txt");
        let changes = tools
            .plan(&json!({"tool":"replace_text","path":"windows.txt","old":"first\nsecond\n","new":"changed\nagain\r\n"}))
            .unwrap();
        tools.apply(&changes).unwrap();
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "changed\r\nagain\r\nthird\r\n"
        );

        fs::write(&file, "first\r\nsecond\nthird\r\n").unwrap();
        read(&mut tools, "windows.txt");
        assert!(tools
            .plan(&json!({"tool":"replace_text","path":"windows.txt","old":"first\nsecond\n","new":"changed\n"}))
            .is_err());
        let changes = tools
            .plan(&json!({"tool":"replace_text","path":"windows.txt","old":"second\n","new":"changed\n"}))
            .unwrap();
        tools.apply(&changes).unwrap();
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "first\r\nchanged\nthird\r\n"
        );

        fs::write(&file, "first\r\nsecond\r\nfirst\r\nsecond\r\n").unwrap();
        read(&mut tools, "windows.txt");
        assert!(tools
            .plan(&json!({"tool":"replace_text","path":"windows.txt","old":"first\nsecond\n","new":"changed\n"}))
            .is_err());
    }

    #[test]
    fn paginated_reads_accumulate_only_returned_bytes_of_the_same_version() {
        let dir = project_dir();
        let file = dir.path().join("pages.txt");
        fs::write(&file, "one\ntwo\nthree\n").unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        for line in [1, 3] {
            let result = tools
                .query(
                    &json!({"tool":"read_file","path":"pages.txt","start_line":line,"max_lines":1}),
                )
                .unwrap();
            assert_eq!(result["fully_read"], false);
        }
        for action in [
            json!({"tool":"write_file","path":"pages.txt","content":"incomplete"}),
            json!({"tool":"delete_file","path":"pages.txt"}),
            json!({"tool":"move_file","path":"pages.txt","to":"moved.txt"}),
            json!({"tool":"replace_text","path":"pages.txt","old":"two","new":"unseen"}),
        ] {
            assert!(tools.plan(&action).is_err());
        }
        let result = tools
            .query(&json!({"tool":"read_file","path":"pages.txt","start_line":2,"max_lines":1}))
            .unwrap();
        assert_eq!(result["fully_read"], true);
        assert_eq!(result["read_bytes"], 14);
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"pages.txt","content":"complete"}))
            .is_ok());

        fs::write(&file, "new\ntwo\nthree\n").unwrap();
        let result = tools
            .query(&json!({"tool":"read_file","path":"pages.txt","start_line":2,"max_lines":1}))
            .unwrap();
        assert_eq!(result["fully_read"], false);
        assert_eq!(result["read_bytes"], 4);
        assert!(tools
            .plan(&json!({"tool":"delete_file","path":"pages.txt"}))
            .is_err());
    }

    #[test]
    fn clipped_long_lines_and_reads_past_eof_do_not_grant_full_overwrites() {
        let dir = project_dir();
        let body = format!("{}UNREAD\n", "x".repeat(OUTPUT_LIMIT + 20));
        fs::write(dir.path().join("long.txt"), &body).unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        let result = tools
            .query(&json!({"tool":"read_file","path":"long.txt"}))
            .unwrap();
        assert_eq!(result["read_bytes"], OUTPUT_LIMIT);
        assert_eq!(result["fully_read"], false);
        let result = tools
            .query(&json!({"tool":"read_file","path":"long.txt","start_line":5}))
            .unwrap();
        assert_eq!(result["fully_read"], false);
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"long.txt","content":"short"}))
            .is_err());
        assert!(tools
            .plan(&json!({"tool":"replace_text","path":"long.txt","old":"UNREAD","new":"lost"}))
            .is_err());
        assert_eq!(
            fs::read_to_string(dir.path().join("long.txt")).unwrap(),
            body
        );
    }

    #[test]
    fn deletion_after_read_is_a_conflict_but_own_deletions_can_be_recreated() {
        let dir = project_dir();
        let file = dir.path().join("existing.txt");
        fs::write(&file, "original").unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        read(&mut tools, "existing.txt");
        fs::remove_file(&file).unwrap();
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"existing.txt","content":"unexpected recreation"}))
            .unwrap_err()
            .contains("删除"));
        assert!(!file.exists());
        fs::write(&file, "original").unwrap();
        let removal = tools
            .plan(&json!({"tool":"delete_file","path":"existing.txt"}))
            .unwrap();
        tools.apply(&removal).unwrap();
        let creation = tools
            .plan(&json!({"tool":"write_file","path":"existing.txt","content":"intentional recreation"}))
            .unwrap();
        tools.apply(&creation).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "intentional recreation");
    }

    #[test]
    fn rejects_multiple_hard_links_without_reading_external_content() {
        let dir = project_dir();
        let root = dir.path().join("project");
        fs::create_dir(&root).unwrap();
        let external = dir.path().join("synthetic.txt");
        let alias = root.join("ordinary.txt");
        fs::write(&external, "synthetic audit fixture").unwrap();
        fs::hard_link(&external, &alias).unwrap();
        assert!(ensure_single_link(&alias).is_err());
        let mut tools = WorkspaceTools::new(&root).unwrap();
        assert!(tools
            .query(&json!({"tool":"read_file","path":"ordinary.txt"}))
            .is_err());
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"ordinary.txt","content":"changed"}))
            .is_err());
        assert_eq!(
            tools.query(&json!({"tool":"list_files"})).unwrap()["files"],
            json!([])
        );
        assert_eq!(
            tools
                .query(&json!({"tool":"search","query":"synthetic"}))
                .unwrap()["matches"],
            json!([])
        );
        assert_eq!(
            fs::read_to_string(&external).unwrap(),
            "synthetic audit fixture"
        );
        fs::remove_file(&alias).unwrap();
        assert!(ensure_single_link(&external).is_ok());
    }

    #[test]
    fn applied_state_requires_all_expected_file_contents() {
        let dir = project_dir();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        let changes = tools
            .plan(&json!({"tool":"write_file","path":"new.txt","content":"new"}))
            .unwrap();
        assert!(!matches_applied(dir.path(), &[]));
        assert!(!matches_applied(dir.path(), &changes));
        tools.apply(&changes).unwrap();
        assert!(matches_applied(dir.path(), &changes));
        fs::write(dir.path().join("new.txt"), "external").unwrap();
        assert!(!matches_applied(dir.path(), &changes));
        let removal = [Change {
            path: "new.txt".into(),
            before: Some("external".into()),
            after: None,
        }];
        assert!(!matches_applied(dir.path(), &removal));
        fs::remove_file(dir.path().join("new.txt")).unwrap();
        assert!(matches_applied(dir.path(), &removal));
        assert!(!matches_applied(
            dir.path(),
            &[Change {
                path: "../outside".into(),
                before: None,
                after: None
            }]
        ));
    }

    #[cfg(windows)]
    #[test]
    fn windows_short_names_cannot_bypass_protected_components() {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        #[link(name = "kernel32")]
        extern "system" {
            fn GetShortPathNameW(long: *const u16, short: *mut u16, size: u32) -> u32;
        }
        fn short_component(path: &Path) -> Option<String> {
            let wide = path
                .as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect::<Vec<_>>();
            let mut output = vec![0u16; 32768];
            let count = unsafe {
                GetShortPathNameW(wide.as_ptr(), output.as_mut_ptr(), output.len() as u32)
            };
            if count == 0 || count as usize >= output.len() {
                return None;
            }
            let short = PathBuf::from(std::ffi::OsString::from_wide(&output[..count as usize]));
            let component = short.file_name()?.to_str()?.to_owned();
            component_allowed(&component, true).then_some(component)
        }
        let dir = project_dir();
        let protected_file = dir.path().join("secrets.json");
        let protected_dir = dir.path().join("credentials");
        fs::write(&protected_file, "synthetic audit fixture").unwrap();
        fs::create_dir(&protected_dir).unwrap();
        fs::write(
            protected_dir.join("ordinary.txt"),
            "synthetic audit fixture",
        )
        .unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        // Volumes can disable 8.3 name creation. Test every alias the volume supplies.
        if let Some(alias) = short_component(&protected_file) {
            assert!(tools
                .query(&json!({"tool":"read_file","path":alias}))
                .is_err());
            assert!(tools
                .plan(&json!({"tool":"write_file","path":alias,"content":"changed"}))
                .is_err());
        }
        if let Some(alias) = short_component(&protected_dir) {
            assert!(tools
                .query(&json!({"tool":"list_files","path":alias}))
                .is_err());
            assert!(tools
                .query(&json!({"tool":"read_file","path":format!("{alias}/ordinary.txt")}))
                .is_err());
            assert!(tools.plan(&json!({"tool":"write_file","path":format!("{alias}/new.txt"),"content":"changed"})).is_err());
        }
        assert_eq!(
            fs::read_to_string(&protected_file).unwrap(),
            "synthetic audit fixture"
        );
        assert!(!protected_dir.join("new.txt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_files_and_parent_directories() {
        let dir = project_dir();
        let other = project_dir();
        std::os::unix::fs::symlink(other.path(), dir.path().join("link")).unwrap();
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"link/a.txt","content":"x"}))
            .is_err());
    }
    #[cfg(windows)]
    #[test]
    fn rejects_windows_junctions_for_reads_writes_and_bound_roots() {
        use std::os::windows::process::CommandExt;
        let dir = project_dir();
        let outside = project_dir();
        fs::write(outside.path().join("private.txt"), "outside").unwrap();
        let junction = dir.path().join("linked");
        let result = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(&junction)
            .arg(outside.path())
            .creation_flags(0x08000000)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let mut tools = WorkspaceTools::new(dir.path()).unwrap();
        assert!(WorkspaceTools::new(&junction).is_err());
        assert!(tools
            .query(&json!({"tool":"read_file","path":"linked/private.txt"}))
            .is_err());
        assert!(tools
            .plan(&json!({"tool":"write_file","path":"linked/new.txt","content":"bad"}))
            .is_err());
        assert_eq!(
            tools.query(&json!({"tool":"list_files"})).unwrap()["files"],
            json!([])
        );
        fs::remove_dir(&junction).unwrap();
        assert_eq!(
            fs::read_to_string(outside.path().join("private.txt")).unwrap(),
            "outside"
        );
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn terminal_preserves_the_last_native_failure_code() {
        let dir = project_dir();
        for (script, expected) in [
            ("cmd.exe /d /c exit 13", 13),
            ("cmd.exe /d /c exit 13\nWrite-Output 'recovered'", 0),
        ] {
            let result = command(
                dir.path(),
                &json!({"command":script}),
                &CancellationToken::new(),
                |_| {},
            )
            .await
            .unwrap();
            assert_eq!(result["exit_code"], expected, "{result}");
        }
    }

    #[tokio::test]
    async fn terminal_streams_and_bounds_output_and_reports_exit_status() {
        let dir = project_dir();
        let mut chunks = String::new();
        let script = if cfg!(windows) {
            "[Console]::Out.Write(('x' * 70000)); exit 7"
        } else {
            "head -c 70000 /dev/zero | tr '\\000' x; exit 7"
        };
        let result = command(
            dir.path(),
            &json!({"command":script}),
            &CancellationToken::new(),
            |chunk| chunks.push_str(chunk),
        )
        .await
        .unwrap();
        assert_eq!(result["exit_code"], 7);
        assert_eq!(result["truncated"], true);
        assert_eq!(chunks.len(), OUTPUT_LIMIT);
        assert_eq!(result["output"], chunks);
    }
    #[tokio::test]
    async fn terminal_cancellation_and_timeout_finish_promptly() {
        let dir = project_dir();
        let stop = CancellationToken::new();
        let token = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            token.cancel();
        });
        let script = if cfg!(windows) {
            "Start-Sleep -Seconds 20"
        } else {
            "sleep 20"
        };
        let started = Instant::now();
        let result = command(dir.path(), &json!({"command":script}), &stop, |_| {})
            .await
            .unwrap();
        assert_eq!(result["cancelled"], true);
        assert!(started.elapsed() < Duration::from_secs(5));
        let result = command(
            dir.path(),
            &json!({"command":script,"timeout_secs":1}),
            &CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(result["timed_out"], true);
    }

    fn sentinel_script() -> &'static str {
        if cfg!(windows) {
            "[IO.File]::WriteAllText((Join-Path (Get-Location) 'must-not-run.txt'), 'executed')"
        } else {
            "printf executed > must-not-run.txt"
        }
    }

    #[tokio::test]
    async fn pre_cancelled_terminal_never_runs_user_script() {
        let dir = project_dir();
        let stop = CancellationToken::new();
        stop.cancel();
        let result = command(
            dir.path(),
            &json!({"command":sentinel_script()}),
            &stop,
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(result["cancelled"], true);
        assert!(!dir.path().join("must-not-run.txt").exists());
    }

    #[tokio::test]
    async fn terminal_gate_rejects_eof_bad_marker_and_cancellation_after_spawn() {
        let dir = project_dir();
        for mode in ["eof", "wrong", "cancel"] {
            let mut child = shell_command(sentinel_script())
                .current_dir(dir.path())
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let _tree = process_tree::Guard::new(&child).unwrap();
            let mut stdin = child.stdin.take().unwrap();
            if mode == "wrong" {
                stdin.write_all(b"WRONG\n").await.unwrap();
            } else if mode == "cancel" {
                let stop = CancellationToken::new();
                stop.cancel();
                assert!(!release_command(&mut stdin, &stop).await.unwrap());
            }
            drop(stdin);
            let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(status.code(), Some(125), "{mode}");
            assert!(!dir.path().join("must-not-run.txt").exists(), "{mode}");
        }
    }

    fn child_script(sentinel: &Path) -> String {
        #[cfg(windows)]
        {
            use base64::Engine;
            let child = format!(
                "Start-Sleep -Milliseconds 900; [IO.File]::WriteAllText('{}', 'escaped')",
                sentinel.to_string_lossy().replace('\'', "''")
            );
            let bytes = child
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>();
            let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
            format!("Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', '{encoded}'); [Console]::Out.WriteLine('ready'); Start-Sleep -Seconds 20")
        }
        #[cfg(not(windows))]
        {
            format!(
                "(sleep 0.9; printf escaped > '{}') & printf ready; sleep 20",
                sentinel.to_string_lossy().replace('\'', "'\\''")
            )
        }
    }

    #[tokio::test]
    async fn dropping_the_command_future_kills_its_descendant_tree() {
        let dir = project_dir();
        let sentinel = dir.path().join("escaped.txt");
        let root = dir.path().to_path_buf();
        let script = child_script(&sentinel);
        let (ready, receive) = tokio::sync::oneshot::channel();
        let mut ready = Some(ready);
        let task = tokio::spawn(async move {
            let mut seen = String::new();
            command(
                &root,
                &json!({"command":script}),
                &CancellationToken::new(),
                |chunk| {
                    seen.push_str(chunk);
                    if seen.contains("ready") {
                        if let Some(ready) = ready.take() {
                            let _ = ready.send(());
                        }
                    }
                },
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(10), receive)
            .await
            .unwrap()
            .unwrap();
        task.abort();
        let _ = task.await;
        tokio::time::sleep(Duration::from_millis(1700)).await;
        assert!(
            !sentinel.exists(),
            "A terminal descendant survived dropping its parent future"
        );
    }

    #[test]
    fn split_utf8_terminal_chunks_remain_valid_and_bounded() {
        let bytes = "终端输出".as_bytes();
        let mut pending = Vec::new();
        let mut out = String::new();
        let mut truncated = false;
        for byte in bytes {
            decode(
                &[*byte],
                &mut pending,
                false,
                &mut out,
                &mut truncated,
                &mut |_| {},
            );
        }
        decode(
            &[],
            &mut pending,
            true,
            &mut out,
            &mut truncated,
            &mut |_| {},
        );
        assert_eq!(out, "终端输出");
        assert!(!truncated);
    }
}
