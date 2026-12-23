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

fn resolve(program: &str, dirs: &[PathBuf], arch: &str) -> Option<Launch> {
    if let Some(executable) = executable(dirs, program) {
        return Some(Launch {
            executable,
            script: None,
            package: None,
        });
    }
    if program != "codex" {
        return None;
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
        let script = package.join("bin/codex.js");
        if script.is_file() {
            let node =
                executable(&[prefix.to_owned()], "node").or_else(|| executable(dirs, "node"));
            if let Some(node) = node {
                return Some(Launch {
                    executable: node,
                    script: Some(script),
                    package: None,
                });
            }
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
