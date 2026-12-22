//! Serves the window's pages from the active hot update, so that an incremental update changes the
//! UI as well as the daemon. Without one, or when it is unusable, the pages built into the
//! executable are used. The rules match `resolveActiveHotUpdate` in `apps/desktop/daemon/entry.ts`:
//! window and daemon must agree on the version.

use crate::{parse_semver_core, semver_gte};
use serde::Deserialize;
use std::borrow::Cow;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{App, Assets, Context, Runtime};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActivePointer {
    version: String,
    dir: String,
    min_shell_version: Option<String>,
    web_dir: Option<String>,
}

struct HotAssets<R: Runtime> {
    embedded: Box<dyn Assets<R>>,
    home_dir: PathBuf,
    /// Chosen when `index.html` is requested, so one page load never mixes two versions
    web_root: Mutex<Option<PathBuf>>,
}

pub fn install<R: Runtime>(context: &mut Context<R>, home_dir: PathBuf) {
    let embedded = context.set_assets(Box::new(NoAssets));
    context.set_assets(Box::new(HotAssets { embedded, home_dir, web_root: Mutex::new(None) }));
}

/// Pages of the active hot update, if it is newer than this executable and safe to use
fn active_web_root(home_dir: &Path, shell_version: &str) -> Option<PathBuf> {
    let updates = home_dir.join("hot-updates");
    let raw = fs::read_to_string(updates.join("active.json")).ok()?;
    let active: ActivePointer = serde_json::from_str(&raw).ok()?;

    if parse_semver_core(&active.version)? <= parse_semver_core(shell_version)? {
        return None;
    }
    if !semver_gte(shell_version, active.min_shell_version.as_deref().unwrap_or("0.1.9")) {
        return None;
    }

    let updates = fs::canonicalize(updates).ok()?;
    let web_root = updates.join(&active.dir).join(active.web_dir.as_deref().unwrap_or("web-dist"));
    let web_root = fs::canonicalize(web_root).ok()?;
    (web_root.starts_with(&updates) && web_root.join("index.html").is_file()).then_some(web_root)
}

fn read_inside(root: &Path, key: &str) -> Option<Vec<u8>> {
    let relative = Path::new(key.trim_start_matches('/'));
    if !relative.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    fs::read(root.join(relative)).ok()
}

impl<R: Runtime> Assets<R> for HotAssets<R> {
    fn setup(&self, app: &App<R>) {
        self.embedded.setup(app);
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let root = {
            let mut current = self.web_root.lock().unwrap_or_else(|e| e.into_inner());
            if key.as_ref() == "/index.html" {
                *current = active_web_root(&self.home_dir, env!("CARGO_PKG_VERSION"));
            }
            current.clone()
        };
        root.and_then(|root| read_inside(&root, key.as_ref()))
            .map(Cow::Owned)
            .or_else(|| self.embedded.get(key))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.embedded.iter()
    }

    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.embedded.csp_hashes(html_path)
    }
}

/// Stands in only while the built-in assets are moved into `HotAssets`
struct NoAssets;

impl<R: Runtime> Assets<R> for NoAssets {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home(name: &str, pointer: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!("dynamicode-hot-{}-{name}", std::process::id()));
        let web = home.join("hot-updates").join("v2").join("web-dist");
        fs::create_dir_all(&web).unwrap();
        fs::write(web.join("index.html"), "new").unwrap();
        fs::write(home.join("hot-updates").join("active.json"), pointer).unwrap();
        home
    }

    #[test]
    fn uses_only_a_newer_compatible_update_inside_the_folder() {
        let ok = home("ok", r#"{"version":"0.2.0","dir":"v2","minShellVersion":"0.1.13"}"#);
        let root = active_web_root(&ok, "0.1.13").expect("newer update is used");
        assert_eq!(read_inside(&root, "/index.html").as_deref(), Some(b"new".as_slice()));
        assert!(read_inside(&root, "/../../active.json").is_none());
        assert!(active_web_root(&ok, "0.1.12").is_none(), "shell too old");
        assert!(active_web_root(&ok, "0.2.0").is_none(), "shell already has it");

        let outside = home("outside", r#"{"version":"0.2.0","dir":"../.."}"#);
        assert!(active_web_root(&outside, "0.1.13").is_none());
        assert!(active_web_root(Path::new("does-not-exist"), "0.1.13").is_none());
    }
}
