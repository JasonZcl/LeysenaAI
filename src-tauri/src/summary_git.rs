use crate::store::{connect, err, Result};
use crate::workspace_tools::{self, FILE_LIMIT};
use rusqlite::Connection;
use serde_json::{json, Value as V};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const MAX_FILES: usize = 400;
const MAX_BYTES: usize = 1024 * 1024;

// Resolve only an existing project binding. The frontend cannot supply a
// filesystem path, executable, revision, pathspec or Git command arguments.
fn repository(db: &Connection, project: &str) -> Result<Option<PathBuf>> {
    let root = PathBuf::from(
        db.query_row(
            "SELECT p.root FROM projects p JOIN folders f ON f.id=p.id
             WHERE p.id=? AND f.kind='project' AND p.root<>''",
            [project],
            |row| row.get::<_, String>(0),
        )
        .map_err(|_| "项目尚未绑定本机目录")?,
    );
    if !root.is_absolute()
        || root.parent().is_none()
        || !root.is_dir()
        || root.canonicalize().map_err(err)? != root
    {
        return Err("项目目录已变更".into());
    }
    // Do not discover a parent repository or follow a gitdir redirect to an
    // unrelated directory. Ordinary non-repository projects have no .git.
    let metadata = root.join(".git");
    let info = match fs::symlink_metadata(&metadata) {
        Ok(info) => info,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(err(e)),
    };
    if !info.is_dir()
        || info.file_type().is_symlink()
        || metadata.canonicalize().map_err(err)? != metadata
        || metadata.join("commondir").try_exists().map_err(err)?
    {
        return Err("当前 Git 元数据目录不在受支持的项目边界内".into());
    }
    Ok(Some(root))
}

// Resolve Git before changing its working directory. In particular, never
// launch an executable found in the bound project on Windows.
fn executable(root: &Path) -> Result<PathBuf> {
    let name = if cfg!(windows) { "git.exe" } else { "git" };
    let path = env::var_os("PATH").unwrap_or_default();
    env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .filter_map(|dir| dir.join(name).canonicalize().ok())
        .find(|file| file.is_file() && !file.starts_with(root))
        .ok_or_else(|| "未找到可用的 Git 程序".into())
}

fn command(git: &Path, root: &Path) -> Command {
    let mut cmd = Command::new(git);
    cmd.env_clear();
    #[cfg(windows)]
    {
        for key in ["SystemRoot", "WINDIR", "TEMP", "TMP"] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
        cmd.creation_flags(0x08000000);
    }
    cmd.arg("-C")
        .arg(root)
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--no-replace-objects",
            "--literal-pathspecs",
            "--git-dir=.git",
            "--work-tree=.",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "core.bigFileThreshold=512k",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "submodule.recurse=false",
            "-c",
            "protocol.allow=never",
        ])
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct File {
    path: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    old_path: Option<String>,
    added: Option<usize>,
    removed: Option<usize>,
    // Read the exact blob from the status response, never a caller's ref/path.
    #[serde(skip)]
    blob: Option<String>,
}

#[derive(serde::Serialize)]
struct Report {
    branch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    upstream: Option<String>,
    files: Vec<File>,
    truncated: bool,
    #[serde(skip)]
    commit: Option<String>,
}

fn object_id(bytes: &[u8]) -> Result<Option<String>> {
    if bytes == b"(initial)" || bytes.iter().all(|&b| b == b'0') {
        return Ok(None);
    }
    if !matches!(bytes.len(), 40 | 64) || !bytes.iter().all(u8::is_ascii_hexdigit) {
        return Err("Git 对象编号格式无效".into());
    }
    Ok(Some(String::from_utf8_lossy(bytes).into_owned()))
}

fn parse(bytes: &[u8], capped: bool) -> Result<Report> {
    let mut branch = None;
    let mut upstream = None;
    let mut commit = None;
    let mut files = Vec::new();
    let mut truncated = capped;
    let end = bytes.iter().rposition(|b| *b == 0).map_or(0, |i| i + 1);
    if !capped && end != bytes.len() {
        return Err("Git 状态数据不完整".into());
    }
    let mut records = bytes[..end].split(|b| *b == 0);
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        if let Some(head) = record.strip_prefix(b"# branch.head ") {
            branch = Some(if head == b"(detached)" {
                String::new()
            } else {
                String::from_utf8_lossy(head).into_owned()
            });
            continue;
        }
        if let Some(oid) = record.strip_prefix(b"# branch.oid ") {
            commit = object_id(oid)?;
            continue;
        }
        if let Some(name) = record.strip_prefix(b"# branch.upstream ") {
            upstream = Some(String::from_utf8_lossy(name).into_owned());
            continue;
        }
        if record.starts_with(b"# ") || record.starts_with(b"! ") {
            continue;
        }
        if files.len() >= MAX_FILES {
            truncated = true;
            break;
        }
        let mut old_path = None;
        let (status, path, blob) = if let Some(path) = record.strip_prefix(b"? ") {
            ("??".to_string(), path, None)
        } else {
            let n = match record[0] {
                b'1' => 9,
                b'2' => 10,
                b'u' => 11,
                _ => return Err("无法识别 Git 文件状态".into()),
            };
            let fields: Vec<_> = record.splitn(n, |b| *b == b' ').collect();
            if fields.len() != n {
                return Err("Git 文件状态不完整".into());
            }
            if record[0] == b'2' {
                let Some(old) = records.next().filter(|old| !old.is_empty()) else {
                    if capped {
                        break;
                    }
                    return Err("Git 重命名记录不完整".into());
                };
                let Ok(name) = std::str::from_utf8(old) else {
                    truncated = true;
                    continue;
                };
                old_path = Some(name.to_owned());
            }
            let conflict = record[0] == b'u';
            // Exclude symlinks and submodules, even if removed from disk.
            if fields[3..if conflict { 7 } else { 6 }]
                .iter()
                .any(|mode| matches!(*mode, b"120000" | b"160000"))
            {
                truncated = true;
                continue;
            }
            let blob = object_id(fields[if conflict { 8 } else { 6 }])?;
            (
                String::from_utf8_lossy(fields[1]).replace('.', " "),
                fields[n - 1],
                blob,
            )
        };
        if path.is_empty() || status.len() != 2 {
            return Err("Git 文件状态格式无效".into());
        }
        // Never use lossy filesystem names to retrieve a different file.
        let Ok(path) = std::str::from_utf8(path) else {
            truncated = true;
            continue;
        };
        if workspace_tools::relative(path, false).is_err()
            || old_path
                .as_deref()
                .is_some_and(|old| workspace_tools::relative(old, false).is_err())
        {
            truncated = true;
            continue;
        }
        files.push(File {
            path: path.to_owned(),
            status,
            old_path,
            blob,
            added: None,
            removed: None,
        });
    }
    Ok(Report {
        branch: branch.ok_or("未能确定当前 Git 分支")?,
        upstream,
        commit,
        files,
        truncated,
    })
}

// NUL termination permits spaces and non-ASCII paths. Rename records carry
// an empty name followed by old and new names in two additional fields.
fn line_counts(bytes: &[u8]) -> HashMap<&str, (Option<usize>, Option<usize>)> {
    let mut out = HashMap::new();
    let end = bytes.iter().rposition(|b| *b == 0).map_or(0, |i| i + 1);
    let mut records = bytes[..end].split(|b| *b == 0);
    while let Some(record) = records.next() {
        let mut columns = record.splitn(3, |b| *b == b'\t');
        let mut number = || std::str::from_utf8(columns.next()?).ok()?.parse().ok();
        let counts = (number(), number());
        let Some(mut name) = columns.next() else {
            continue;
        };
        if name.is_empty() {
            let (Some(_), Some(new)) = (records.next(), records.next()) else {
                break;
            };
            name = new;
        }
        if let Ok(path) = std::str::from_utf8(name) {
            if !path.is_empty() {
                out.insert(path, counts);
            }
        }
    }
    out
}

async fn output(mut cmd: Command, limit: usize) -> Result<(Vec<u8>, bool)> {
    let mut child = cmd.stdout(Stdio::piped()).spawn().map_err(err)?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .ok_or("无法读取 Git 输出")?
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(err)?;
    if bytes.len() > limit {
        let _ = child.kill().await;
        bytes.truncate(limit);
        return Ok((bytes, true));
    }
    if !child.wait().await.map_err(err)?.success() {
        return Err("读取 Git 更改失败，请刷新后重试".into());
    }
    Ok((bytes, false))
}

async fn status(git: &Path, root: &Path) -> Result<Report> {
    // Git status can invoke configured clean/process filters while comparing
    // files. Refuse those repositories rather than running an external filter.
    let filters = command(git, root)
        .args([
            "config",
            "--includes",
            "--name-only",
            "--get-regexp",
            r"^filter\..*\.(clean|process)$",
        ])
        .status()
        .await
        .map_err(err)?;
    match filters.code() {
        Some(1) => {}
        Some(0) => return Err("项目使用外部 Git 过滤器，已跳过自动状态查询".into()),
        _ => return Err("无法检查 Git 仓库配置".into()),
    }
    let mut cmd = command(git, root);
    cmd.args([
        "status",
        "--porcelain=v2",
        "--branch",
        "--no-ahead-behind",
        "--ignore-submodules=all",
        "--untracked-files=all",
        "--find-renames",
        "-z",
    ]);
    let (bytes, capped) = output(cmd, MAX_BYTES).await?;
    parse(&bytes, capped)
}

fn checked_size(root: &Path, name: &str) -> Result<usize> {
    let path = workspace_tools::resolve(root, name, false)?;
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => {
            workspace_tools::ensure_single_link(&path)?;
            Ok(meta.len().try_into().unwrap_or(usize::MAX))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        _ => Err("路径不是普通项目文件".into()),
    }
}

async fn summary(git: &Path, root: &Path, mut report: Report) -> Result<V> {
    // One Git comparison against the same commit covers staged and unstaged
    // edits together. Never run a configured external diff or textconv driver.
    let mut stats = Vec::new();
    if let Some(commit) = &report.commit {
        if report.files.iter().any(|file| file.status != "??") {
            let mut cmd = command(git, root);
            cmd.args([
                "diff",
                "--numstat",
                "-z",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules=all",
                "--find-renames",
                commit,
                "--",
            ]);
            let (bytes, capped) = output(cmd, MAX_BYTES).await?;
            stats = bytes;
            report.truncated |= capped;
        }
    }
    let root = root.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let counts = line_counts(&stats);
        // Git numstat omits untracked files and unborn branches. Bound how
        // much additional text a background summary can read from disk.
        let mut remaining = 8 * MAX_BYTES;
        let mut seen = HashSet::new();
        report.files.retain_mut(|file| {
            let Ok(size) = checked_size(&root, &file.path) else {
                report.truncated = true;
                return false;
            };
            if !seen.insert(file.path.clone()) {
                return false;
            }
            if size > FILE_LIMIT {
                return true;
            }
            if file.status == "??" || report.commit.is_none() {
                if size <= remaining {
                    remaining -= size;
                    if let Ok(Some(body)) = workspace_tools::contents(&root, &file.path) {
                        file.added = Some(body.lines().count());
                        file.removed = Some(0);
                    }
                }
            } else if let Some(&counts) = counts.get(file.path.as_str()) {
                (file.added, file.removed) = counts;
            } else if !report.truncated {
                // A staged edit may have been reversed in the working tree.
                (file.added, file.removed) = (Some(0), Some(0));
            }
            true
        });
        json!(report)
    })
    .await
    .map_err(err)
}

async fn snapshot(git: &Path, root: &Path, report: Report, path: &str) -> Result<V> {
    let file = report
        .files
        .into_iter()
        .find(|file| file.path == path)
        .ok_or("该文件不在当前更改列表中，请刷新后重试")?;
    let dir = root.to_owned();
    let name = file.path.clone();
    let after =
        tauri::async_runtime::spawn_blocking(move || workspace_tools::contents(&dir, &name))
            .await
            .map_err(err)??;
    let before = if let Some(blob) = file.blob {
        let mut cmd = command(git, root);
        cmd.args(["cat-file", "blob", &blob]);
        let (bytes, capped) = output(cmd, FILE_LIMIT).await?;
        if capped || bytes.contains(&0) {
            return Err("原文件超过 512 KiB 或包含二进制数据，无法预览".into());
        }
        Some(String::from_utf8(bytes).map_err(|_| "原文件不是 UTF-8 文本")?)
    } else {
        None
    };
    if before.is_none() && after.is_none() {
        return Err("文件已变化，请刷新后重试".into());
    }
    let mut value = json!({"path":file.path,"before":before,"after":after});
    if let Some(old) = file.old_path {
        value["oldPath"] = old.into();
    }
    Ok(value)
}

pub(super) async fn read(db_path: &Path, project: &str, file: Option<&str>) -> Result<V> {
    if let Some(name) = file {
        workspace_tools::relative(name, false)?;
    }
    let path = db_path.to_owned();
    let project = project.to_owned();
    let location = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let db = connect(&path)?;
        let Some(root) = repository(&db, &project)? else {
            return Ok(None);
        };
        let git = executable(&root)?;
        Ok(Some((root, git)))
    })
    .await
    .map_err(err)??;
    let Some((root, git)) = location else {
        if file.is_some() {
            return Err("当前项目没有可用的 Git 仓库".into());
        }
        return Ok(V::Null);
    };
    timeout(Duration::from_secs(5), async {
        let report = status(&git, &root).await?;
        if let Some(path) = file {
            snapshot(&git, &root, report, path).await
        } else {
            summary(&git, &root, report).await
        }
    })
    .await
    .map_err(|_| "Git 状态查询超时".to_string())?
}

#[cfg(feature = "smoke")]
pub(super) async fn seed(db_path: &Path) -> Result<V> {
    let root = db_path.with_file_name("code");
    if !root.is_dir() || root.join(".git").exists() {
        return Err("临时测试目录未就绪".into());
    }
    let git = executable(&root)?;
    if !command(&git, &root)
        .args(["init", "--initial-branch=main", "--template="])
        .status()
        .await
        .map_err(err)?
        .success()
    {
        return Err("无法初始化临时测试仓库".into());
    }
    Ok(V::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    // All setup writes occur in a fresh, isolated repository. Production
    // code invokes only status, config inspection, numstat and cat-file.
    async fn setup(git: &Path, root: &Path, args: &[&str]) {
        let result = command(git, root)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
            ])
            .args(args)
            .stderr(Stdio::piped())
            .output()
            .await
            .unwrap();
        assert!(
            result.status.success(),
            "{args:?} {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }

    #[tokio::test]
    async fn worktree_counts_and_file_previews_match_real_git() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let git = executable(&root).unwrap();
        let db_path = root.join("workspace.sqlite3");
        // Keep the application's database outside the bound worktree.
        let root = root.join("project");
        fs::create_dir(&root).unwrap();
        let db = Connection::open(&db_path).unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch("INSERT INTO folders VALUES('p','项目','project','');")
            .unwrap();
        db.execute(
            "INSERT INTO projects(id,root) VALUES('p',?)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        drop(db);
        assert!(read(&db_path, "p", None).await.unwrap().is_null());
        setup(&git, &root, &["init", "--initial-branch=main"]).await;
        let write = |path: &str, body: &str| fs::write(root.join(path), body).unwrap();
        write("main.ts", "one\ntwo\n");
        write("remove.ts", "old\n");
        write("old name.ts", "renamed\n");
        write("unchanged.rs", "stable");
        setup(&git, &root, &["add", "."]).await;
        let first = read(&db_path, "p", None).await.unwrap();
        assert_eq!(first["branch"], "main");
        assert_eq!(first["files"][0]["added"], 2);
        let preview = read(&db_path, "p", Some("main.ts")).await.unwrap();
        assert!(preview["before"].is_null());
        assert_eq!(preview["after"], "one\ntwo\n");
        setup(&git, &root, &["commit", "-m", "initial"]).await;
        setup(&git, &root, &["remote", "add", "origin", "../offline"]).await;
        setup(
            &git,
            &root,
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        )
        .await;
        setup(&git, &root, &["branch", "--set-upstream-to=origin/main"]).await;
        write("main.ts", "staged\ntwo\n");
        setup(&git, &root, &["add", "main.ts"]).await;
        write("main.ts", "final\ntwo\nthree\n");
        setup(&git, &root, &["mv", "old name.ts", "改名 文件.ts"]).await;
        fs::remove_file(root.join("remove.ts")).unwrap();
        write("未跟踪 文件.rs", "abc\ndef");
        write("binary.dat", "a\0b");
        write("oversized.txt", &"x".repeat(FILE_LIMIT + 1));
        write(".env", "not for display");
        let index = fs::read(root.join(".git/index")).unwrap();
        let summary = read(&db_path, "p", None).await.unwrap();
        assert_eq!(summary["upstream"], "origin/main");
        assert!(summary["files"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["path"] != ".env"));
        let file = |path: &str| {
            summary["files"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["path"] == path)
                .unwrap()
        };
        assert_eq!(file("main.ts")["added"], 2);
        assert_eq!(file("main.ts")["removed"], 1);
        assert_eq!(file("remove.ts")["removed"], 1);
        assert_eq!(file("改名 文件.ts")["oldPath"], "old name.ts");
        assert_eq!(file("改名 文件.ts")["added"], 0);
        assert_eq!(file("未跟踪 文件.rs")["added"], 2);
        assert!(file("binary.dat")["added"].is_null());
        assert!(file("oversized.txt")["added"].is_null());
        let diff = read(&db_path, "p", Some("main.ts")).await.unwrap();
        assert_eq!(diff["before"], "one\ntwo\n");
        assert_eq!(diff["after"], "final\ntwo\nthree\n");
        let deleted = read(&db_path, "p", Some("remove.ts")).await.unwrap();
        assert_eq!(deleted["before"], "old\n");
        assert!(deleted["after"].is_null());
        let renamed = read(&db_path, "p", Some("改名 文件.ts")).await.unwrap();
        assert_eq!(renamed["before"], "renamed\n");
        assert_eq!(renamed["oldPath"], "old name.ts");
        for name in [
            "unchanged.rs",
            "../workspace.sqlite3",
            ".env",
            "binary.dat",
            "oversized.txt",
        ] {
            assert!(read(&db_path, "p", Some(name)).await.is_err(), "{name}");
        }
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
        setup(&git, &root, &["config", "filter.example.clean", "unused"]).await;
        assert!(read(&db_path, "p", None)
            .await
            .unwrap_err()
            .contains("过滤器"));
    }

    #[test]
    fn numstat_records_preserve_paths_and_skip_incomplete_entries() {
        let counts = line_counts(
            b"2\t1\tsrc/a.ts\0-\t-\tfile.dat\x000\t0\t\0old\0new name\x001\t0\tpartial",
        );
        assert_eq!(counts["src/a.ts"], (Some(2), Some(1)));
        assert_eq!(counts["file.dat"], (None, None));
        assert_eq!(counts["new name"], (Some(0), Some(0)));
        assert_eq!(counts.len(), 3);
    }

    #[test]
    fn parses_branch_and_mixed_worktree_status() {
        let raw = concat!(
            "# branch.oid 1111111111111111111111111111111111111111\0# branch.head feature/摘要\0# branch.upstream origin/main\0",
            "1 .M N... 100644 100644 100644 aaa bbb src/main.tsx\0",
            "1 A. N... 000000 100644 100644 aaa bbb 新增 文件.ts\0",
            "2 R. N... 100644 100644 100644 aaa bbb R100 new name.ts\0old name.ts\0",
            "u UU N... 100644 100644 100644 100644 aaa bbb ccc conflicts.txt\0",
            "? docs/新文件.md\0"
        );
        let raw = raw
            .replace("aaa", &"a".repeat(40))
            .replace("bbb", &"b".repeat(40));
        let result = json!(parse(raw.as_bytes(), false).unwrap());
        assert_eq!(result["branch"], "feature/摘要");
        assert_eq!(result["upstream"], "origin/main");
        assert_eq!(result["files"].as_array().unwrap().len(), 5);
        assert_eq!(
            result["files"][0],
            json!({"path":"src/main.tsx","status":" M","added":null,"removed":null})
        );
        assert_eq!(result["files"][1]["path"], "新增 文件.ts");
        assert_eq!(result["files"][2]["path"], "new name.ts");
        assert_eq!(result["files"][2]["oldPath"], "old name.ts");
        assert_eq!(result["files"][3]["status"], "UU");
        assert_eq!(result["files"][4]["status"], "??");
        assert_eq!(result["truncated"], false);
    }

    #[test]
    fn handles_detached_clean_and_unborn_branches() {
        let detached = parse(b"# branch.head (detached)\0", false).unwrap();
        assert_eq!(detached.branch, "");
        assert!(detached.files.is_empty());
        let unborn = parse(b"# branch.oid (initial)\0# branch.head main\0", false).unwrap();
        assert_eq!(unborn.branch, "main");
        assert!(parse(b"? incomplete", false).is_err());
    }

    #[test]
    fn caps_long_lists_and_drops_partial_paths() {
        let mut input = "# branch.head main\0".to_string();
        for i in 0..MAX_FILES + 2 {
            input.push_str(&format!("? file-{i}.rs\0"));
        }
        let result = parse(input.as_bytes(), false).unwrap();
        assert_eq!(result.files.len(), MAX_FILES);
        assert!(result.truncated);
        let partial = parse(b"# branch.head main\0? kept.txt\0? discarded", true).unwrap();
        assert_eq!(partial.files.len(), 1);
        assert!(partial.truncated);
    }

    #[test]
    fn only_uses_a_bound_project_and_never_discovers_parent_repositories() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        let child = root.join("child");
        fs::create_dir(&child).unwrap();
        let db = Connection::open_in_memory().unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch("INSERT INTO folders VALUES('p','项目','project','');")
            .unwrap();
        db.execute(
            "INSERT INTO projects(id,root) VALUES('p',?)",
            [child.to_string_lossy().as_ref()],
        )
        .unwrap();
        assert!(repository(&db, "unknown").is_err());
        assert!(repository(&db, "p").unwrap().is_none());
        fs::write(child.join(".git"), "gitdir: unrelated").unwrap();
        assert!(repository(&db, "p").is_err());
        db.execute(
            "UPDATE projects SET root=? WHERE id='p'",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        assert_eq!(repository(&db, "p").unwrap(), Some(root));
    }
}
