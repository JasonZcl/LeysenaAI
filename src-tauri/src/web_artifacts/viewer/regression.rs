//! Synthetic extracted projects. The import side of these tests never
//! receives an archive, browser state, model credentials or real user data.
use super::*;
use std::fs;
use tempfile::TempDir;

const PIXEL: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

struct Example {
    sources: TempDir,
    output: TempDir,
    project: Value,
    reference: Value,
}
impl Example {
    fn new() -> Self {
        let sources = tempfile::tempdir().unwrap();
        let output = tempfile::tempdir().unwrap();
        let root = sources.path();
        fs::write(
            root.join("index.html"),
            "<html><body>collection</body></html>",
        )
        .unwrap();
        for (dir, body) in [
            (
                "screen-1",
                r#"<a href="../go/Next.html">Next page</a><script>const update='from-fresh-page'</script>"#,
            ),
            (
                "screen-2",
                r#"<button onclick="location.href='../go/Start.html'">Start again</button>"#,
            ),
        ] {
            let screen = root.join(dir);
            fs::create_dir_all(screen.join("images")).unwrap();
            let page = format!(
                r#"<!DOCTYPE html><html><head><title>{dir}</title><script src="https://cdn.invalid/tailwind.js"></script></head><body>{body}<img src="images/photo.png"></body></html>"#
            );
            fs::write(screen.join("code.html"), page).unwrap();
            let pixel = STANDARD.decode(PIXEL).unwrap();
            fs::write(screen.join("screen.png"), &pixel).unwrap();
            fs::write(screen.join("images/photo.png"), &pixel).unwrap();
            fs::write(screen.join("images/unrelated.png"), &pixel).unwrap();
        }
        let project = document(root, "index.html", true, None).unwrap();
        // Deliberately duplicate screenshots and reverse the page order.
        // Visible content identifies each page despite changed scripts.
        let reference = json!({"groups":["Flow"],"style":"body{color:blue}","licenses":"Sample",
        "items":[
            {"kind":"page","name":"Second","file":"pages/02-Next.html","no":2,"g":0,"x":812,"y":-35,"w":390,"h":884,"html":"<button>Start again</button>","png":format!("data:image/png;base64,{PIXEL}")},
            {"kind":"page","name":"First","file":"pages/01-Start.html","no":1,"g":0,"x":100,"y":-35,"w":390,"h":884,"html":"<div>Next page</div><script>stale_script()</script>","png":format!("data:image/png;base64,{PIXEL}")}
        ]});
        Self {
            sources,
            output,
            project,
            reference,
        }
    }
    fn input(&self) -> std::path::PathBuf {
        let file = self.output.path().join("input.html");
        let data = self.reference.to_string().replace('<', r"\u003c");
        fs::write(&file,format!(r#"<title>Project · Layout</title><script type="application/json" id="data">{data}</script><script>stale_shell()</script>"#)).unwrap();
        file
    }
    fn save(&self) -> Result<Edition> {
        publish(
            self.sources.path(),
            "index.html",
            &self.output.path().join("profiles"),
            Some(&self.input()),
            self.output.path(),
        )
    }
}

#[test]
fn matched_canvas_keeps_new_sources_remaps_links_and_reuses_only_data() {
    let demo = Example::new();
    let edition = demo.save().unwrap();
    assert!(edition.mapped && edition.design);
    assert_eq!(edition.links, Some(2));
    let out = demo.output.path();
    let path = out.join("全景画布.html");
    let text = fs::read_to_string(&path).unwrap();
    assert_eq!(text.matches("</script>").count(), 2);
    assert!(text.contains("from-fresh-page") && !text.contains("stale_"));
    assert_eq!(single(&path, "test").unwrap(), text);
    let cache = out.join("profiles");
    let saved = fs::read_to_string(cache.join(layout::filename(&demo.project))).unwrap();
    assert!(!saved.contains("from-fresh") && !saved.contains("stale_") && !saved.contains(PIXEL));
    let matched = layout::load(&cache, &demo.project).unwrap();
    assert_eq!(matched.items[0].path, "screen-2/code.html");
    let again = layout::reconcile(&path, &demo.project).unwrap();
    assert_eq!(again.title, "Project");
    assert_eq!(
        serde_json::to_value(again).unwrap(),
        serde_json::to_value(matched).unwrap()
    );
    let other = tempfile::tempdir().unwrap();
    let edition = publish(
        demo.sources.path(),
        "index.html",
        &cache,
        None,
        other.path(),
    )
    .unwrap();
    assert!(edition.mapped);
    assert_eq!(
        fs::read_to_string(other.path().join("全景画布.html")).unwrap(),
        text
    );
    let mut zip = zip::ZipArchive::new(File::open(out.join("离线源码.zip")).unwrap()).unwrap();
    let mut first = String::new();
    zip.by_name("pages/01-Start.html")
        .unwrap()
        .read_to_string(&mut first)
        .unwrap();
    assert!(
        first.contains("from-fresh-page")
            && first.contains("02-Next.html")
            && !first.contains("cdn.invalid")
    );
    assert!(first.contains("../assets/style.css") && first.contains("../assets/photo-1.png"));
    assert!(zip.by_name("assets/photo-2.png").is_err());
    assert!(demo.save().is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), text)
}

#[test]
fn profile_matches_visible_page_content_independently_of_scripts_and_order() {
    let demo = Example::new();
    let mut other = demo.project.clone();
    other["pages"].as_array_mut().unwrap().reverse();
    let key = layout::filename(&other);
    assert_eq!(key, layout::filename(&demo.project));
    let source = text(&other["pages"][0], "body").to_owned();
    other["pages"][0]["body"] = json!(format!("{source}<script>changed()</script>"));
    assert_eq!(key, layout::filename(&other));
    other["pages"][0]["body"] = json!(format!("{source}<p>unrelated content</p>"));
    assert_ne!(key, layout::filename(&other));
}

#[test]
fn untrusted_layout_cannot_choose_output_paths_network_styles_or_duplicate_items() {
    let mut demo = Example::new();
    let original = demo.reference.clone();
    for (key, value) in [
        ("file", json!("pages/01-..html")),
        ("x", json!(200001)),
        ("w", json!(0)),
        ("no", json!(1)),
        ("g", json!(10)),
        ("file", json!("01-start.html")),
        ("html", json!("Next page")),
    ] {
        demo.reference = original.clone();
        demo.reference["items"][0][key] = value;
        assert!(demo.save().is_err(), "{key}");
    }
    for bad in [
        "@import 'file.css'",
        "x{background:url(https://remote.invalid)}",
        "</style><script>run()</script>",
    ] {
        demo.reference = original.clone();
        demo.reference["style"] = json!(bad);
        assert!(demo.save().is_err())
    }
    assert!(!demo.output.path().join("全景画布.html").exists());
    assert!(!demo.output.path().join("profiles").exists());
}

#[test]
fn ambiguous_or_incomplete_screens_leave_a_usable_automatic_layout() {
    let mut demo = Example::new();
    demo.reference["items"].as_array_mut().unwrap().pop();
    assert!(demo.save().is_err());
    let target = demo.output.path();
    let edition = publish(
        demo.sources.path(),
        "index.html",
        &target.join("profiles"),
        None,
        target,
    )
    .unwrap();
    assert!(edition.design && !edition.mapped && edition.links.is_none());
    let auto = target.join("页面总览.html");
    let canvas = fs::read_to_string(&auto).unwrap();
    assert!(canvas.contains("canvas-v2") && !canvas.contains("stale_"));
    assert_eq!(single(&auto, "test").unwrap(), canvas);
    assert!(!target.join("离线源码.zip").exists());
    let mut project = demo.project.clone();
    project["pages"][0]["body"] = project["pages"][1]["body"].clone();
    assert!(layout::reconcile(&demo.input(), &project).is_err());
}

#[test]
fn saved_canvas_discards_outer_scripts_and_rejects_invalid_inline_assets() {
    let demo = Example::new();
    let clean = render(&demo.project).unwrap();
    let file = demo.output.path().join("altered.html");
    fs::write(&file, format!("{clean}<script>foreign_shell()</script>")).unwrap();
    assert_eq!(single(&file, "test").unwrap(), clean);
    for bad in ["", "not-a-picture", "AABBCC=="] {
        let mut project = demo.project.clone();
        project["pages"][0]["image"] = json!(bad);
        assert!(saved_document(&project.to_string(), true).is_err());
    }
    let mut project = demo.project.clone();
    project["pages"][0]["media"]["file"] = json!(90);
    assert!(saved_document(&project.to_string(), true).is_err());
    let mut project = demo.project.clone();
    project["pages"][0]["name"] = project["pages"][1]["name"].clone();
    assert!(saved_document(&project.to_string(), true).is_err());
}

#[test]
fn no_file_is_overwritten_if_a_user_already_has_the_same_filename() {
    let demo = Example::new();
    let target = demo.output.path();
    let path = target.join("全景画布.html");
    fs::write(&path, "user document").unwrap();
    assert!(demo.save().is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "user document");
    assert!(fs::read_dir(target.join("profiles"))
        .unwrap()
        .next()
        .is_none());
    let another = Example::new();
    let zip = another.output.path().join("离线源码.zip");
    fs::write(&zip, "ordinary user file").unwrap();
    let edition = another.save().unwrap();
    assert!(edition.mapped && edition.links.is_none());
    assert_eq!(fs::read_to_string(zip).unwrap(), "ordinary user file");
}
