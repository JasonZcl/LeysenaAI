//! Locate Windows CLI executables without evaluating npm's .cmd/.ps1 shims.
use std::path::{Path, PathBuf};
use tokio::process::Command;

#[derive(Debug, PartialEq)]
struct Launch {
    executable: PathBuf,
    script: Option<PathBuf>,
    package: Option<PathBuf>,
}

fn executable(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    dirs.iter()
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(format!("{name}.exe")))
        .find(|file| file.is_file())
}

fn node_launch(prefix: &Path, dirs: &[PathBuf], script: PathBuf) -> Option<Launch> {
    if !script.is_file() {
        return None;
    }
    let local = prefix.join("node.exe");
    Some(Launch {
        executable: if local.is_file() {
            local
        } else {
            executable(dirs, "node")?
        },
        script: Some(script),
        package: None,
    })
}

fn resolve(program: &str, dirs: &[PathBuf], arch: &str) -> Option<Launch> {
    if let Some(executable) = executable(dirs, program) {
        return Some(Launch {
            executable,
            script: None,
            package: None,
        });
    }
    if program != "codex" {
        // Published npm entry points only. Never interpret a shim or accept
        // a script path from a profile. Qwen used cli.js before cli-entry.js.
        let entries: &[&str] = match program {
            "qwen" => &[
                "@qwen-code/qwen-code/cli-entry.js",
                "@qwen-code/qwen-code/cli.js",
            ],
            "kimi" => &["@moonshot-ai/kimi-code/dist/main.mjs"],
            _ => return None,
        };
        return dirs
            .iter()
            .filter(|dir| dir.is_absolute())
            .find_map(|prefix| {
                entries.iter().find_map(|entry| {
                    node_launch(prefix, dirs, prefix.join("node_modules").join(entry))
                })
            });
    }
    let platform = match arch {
        "x86_64" => Some(("codex-win32-x64", "x86_64-pc-windows-msvc")),
        "aarch64" => Some(("codex-win32-arm64", "aarch64-pc-windows-msvc")),
        _ => None,
    };
    for prefix in dirs.iter().filter(|dir| dir.is_absolute()) {
        let package = prefix.join("node_modules/@openai/codex");
        if let Some((platform, target)) = platform {
            // npm may nest or hoist optional platform packages. Older versions
            // bundled vendor directly, with codex/ instead of bin/.
            let vendors = [
                package
                    .join("node_modules/@openai")
                    .join(platform)
                    .join("vendor"),
                prefix
                    .join("node_modules/@openai")
                    .join(platform)
                    .join("vendor"),
                package.join("vendor"),
            ];
            for vendor in vendors {
                for folder in ["bin", "codex"] {
                    let binary = vendor.join(target).join(folder).join("codex.exe");
                    if binary.is_file() {
                        return Some(Launch {
                            executable: binary,
                            script: None,
                            package: Some(package),
                        });
                    }
                }
            }
        }
        // Keep a forward-compatible fallback for an official launcher whose
        // package layout differs. Arguments remain separate; no shell is used.
        if let Some(launch) = node_launch(prefix, dirs, package.join("bin/codex.js")) {
            return Some(launch);
        }
    }
    None
}

pub(super) fn installed(program: &str) -> Command {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .collect();
    // Explorer may retain its PATH from before the CLI was installed.
    for (key, suffix) in [
        ("APPDATA", "npm"),
        ("NPM_CONFIG_PREFIX", ""),
        ("NVM_SYMLINK", ""),
        ("LOCALAPPDATA", "Programs/nodejs"),
        ("ProgramW6432", "nodejs"),
        ("ProgramFiles", "nodejs"),
        ("ProgramFiles(x86)", "nodejs"),
    ] {
        if let Some(root) = std::env::var_os(key) {
            let dir = Path::new(&root).join(suffix);
            if dir.is_absolute() && !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
    }
    let Some(launch) = resolve(program, &dirs, std::env::consts::ARCH) else {
        return Command::new(format!("{program}.exe"));
    };
    command_for(launch)
}

fn command_for(launch: Launch) -> Command {
    let mut command = Command::new(launch.executable);
    if let Some(script) = launch.script {
        command.arg(script);
    }
    if let Some(package) = launch.package {
        // Match the official Windows npm launcher's native process environment.
        command
            .env("CODEX_MANAGED_PACKAGE_ROOT", package)
            .env("CODEX_MANAGED_BY_NPM", "1")
            .env_remove("CODEX_MANAGED_BY_BUN")
            .env_remove("CODEX_MANAGED_BY_PNPM")
            .env_remove("CODEX_MANAGED_BY_VITE_PLUS")
            .env_remove("OSC7577_TOKEN")
            .env_remove("PROGRAM_RESUME_TOKEN");
    }
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn file(root: &Path, path: &str) -> PathBuf {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "fixture").unwrap();
        file
    }

    #[test]
    fn windows_native_path_precedes_npm_and_does_not_launch_shims() {
        let temp = tempfile::tempdir().unwrap();
        let first = temp.path().join("npm prefix with spaces & characters");
        let second = temp.path().join("native");
        file(&first, "codex.cmd");
        file(&first, "codex.ps1");
        assert!(resolve("codex", &[first.clone()], "x86_64").is_none());
        let native = file(&second, "codex.exe");
        file(
            &first,
            "node_modules/@openai/codex/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
        );
        let selected = resolve("codex", &[first, second], "x86_64").unwrap();
        assert_eq!(selected.executable, native);
        assert!(selected.script.is_none());
        assert!(selected.package.is_none());
        assert!(resolve("codex", &[PathBuf::from(".")], "x86_64").is_none());
    }

    #[test]
    fn windows_qwen_and_kimi_resolve_only_known_npm_entries_with_a_runtime() {
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path().join("npm prefix");
        let runtime = temp.path().join("runtime");
        let dirs = [prefix.clone(), runtime.clone()];
        let node = file(&runtime, "node.exe");
        for name in ["qwen", "kimi"] {
            file(&prefix, &format!("{name}.cmd"));
            file(&prefix, &format!("{name}.ps1"));
            file(&prefix, &format!("node_modules/{name}/cli.js"));
            assert!(resolve(name, &dirs, "x86_64").is_none());
        }
        let legacy = file(&prefix, "node_modules/@qwen-code/qwen-code/cli.js");
        assert!(resolve("qwen", &dirs[..1], "aarch64").is_none());
        assert_eq!(
            resolve("qwen", &dirs, "aarch64").unwrap().script,
            Some(legacy)
        );
        let qwen = file(&prefix, "node_modules/@qwen-code/qwen-code/cli-entry.js");
        let kimi = file(&prefix, "node_modules/@moonshot-ai/kimi-code/dist/main.mjs");
        for (program, script) in [("qwen", qwen), ("kimi", kimi)] {
            let launch = resolve(program, &dirs, "x86_64").unwrap();
            assert_eq!(launch.executable, node);
            assert_eq!(launch.script, Some(script));
            assert!(launch.package.is_none());
            let native = file(&runtime, &format!("{program}.exe"));
            assert_eq!(
                resolve(program, &dirs, "x86_64").unwrap().executable,
                native
            );
        }
        assert!(resolve("vibe-acp", &dirs, "x86_64").is_none());
    }

    #[tokio::test]
    async fn windows_npm_clients_receive_exact_acp_arguments_in_paths_with_spaces() {
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path().join("模拟路径 & spaces");
        let paths: Vec<_> = std::env::split_paths(&std::env::var_os("PATH").unwrap()).collect();
        let runtime = executable(&paths, "node").expect("Node.js is required for CLI fixtures");
        for (source, entry) in [
            ("qwen", "node_modules/@qwen-code/qwen-code/cli-entry.js"),
            ("kimi", "node_modules/@moonshot-ai/kimi-code/dist/main.mjs"),
        ] {
            let script = file(&prefix, entry);
            fs::write(
                &script,
                "console.log(JSON.stringify(process.argv.slice(2)))",
            )
            .unwrap();
            let (_, args) = crate::acp::command(source).unwrap();
            // Keep the script pinned to the fixture even on machines with
            // a real CLI installed alongside node.exe.
            let launch = node_launch(&prefix, &paths, script.clone()).unwrap();
            assert_eq!(launch.executable, runtime);
            assert_eq!(launch.script, Some(script));
            let output = command_for(launch)
                .creation_flags(0x08000000)
                .current_dir(temp.path())
                .args(args)
                .output()
                .await
                .unwrap();
            assert!(output.status.success());
            assert_eq!(
                serde_json::from_slice::<Vec<String>>(&output.stdout).unwrap(),
                args
            );
        }
    }

    #[test]
    fn windows_codex_supports_nested_hoisted_and_legacy_native_layouts() {
        for (path, arch) in [
            ("node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe", "x86_64"),
            ("node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe", "x86_64"),
            ("node_modules/@openai/codex/vendor/x86_64-pc-windows-msvc/codex/codex.exe", "x86_64"),
            ("node_modules/@openai/codex/node_modules/@openai/codex-win32-arm64/vendor/aarch64-pc-windows-msvc/bin/codex.exe", "aarch64"),
        ] {
            let temp = tempfile::tempdir().unwrap();
            let binary = file(temp.path(), path);
            let selected = resolve("codex", &[temp.path().into()], arch).unwrap();
            assert_eq!(selected.executable, binary);
            assert!(selected.script.is_none());
            assert_eq!(selected.package.unwrap(), temp.path().join("node_modules/@openai/codex"));
            assert!(resolve("qwen", &[temp.path().into()], arch).is_none());
        }
    }

    #[test]
    fn windows_codex_launcher_uses_an_explicit_node_and_script_argument() {
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path().join("npm with spaces");
        let runtime = temp.path().join("node runtime");
        let script = file(&prefix, "node_modules/@openai/codex/bin/codex.js");
        file(&prefix, "codex.cmd");
        assert!(resolve("codex", &[prefix.clone()], "x86_64").is_none());
        let node = file(&runtime, "node.exe");
        let selected = resolve("codex", &[prefix.clone(), runtime.clone()], "x86_64").unwrap();
        assert_eq!(selected.executable, node);
        assert_eq!(selected.script, Some(script));
        let local_node = file(&prefix, "node.exe");
        assert_eq!(
            resolve("codex", &[prefix, runtime], "x86_64")
                .unwrap()
                .executable,
            local_node
        );
    }
}
