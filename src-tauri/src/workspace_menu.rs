// A native child webview owns its own keyboard events. Route shortcuts through
// the macOS menu without injecting scripts or providing IPC to remote pages.
use tauri::{
    menu::{MenuItem, Submenu},
    AppHandle, Emitter, Manager,
};

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let workspace = Submenu::new(app, "工作台", true)?;
    for (id, title, shortcut) in [
        ("menu", "搜索与命令", "Cmd+K"),
        ("new", "新建对话", "Cmd+N"),
        ("sidebar", "显示或隐藏侧栏", "Cmd+B"),
        ("browser", "新建浏览器标签页", "Cmd+T"),
        ("address", "选择网页地址", "Cmd+L"),
        ("settings", "设置…", "Cmd+Comma"),
    ] {
        workspace.append(&MenuItem::with_id(
            app,
            format!("workspace-{id}"),
            title,
            true,
            Some(shortcut),
        )?)?;
    }
    menu.insert(&workspace, 3)?;
    app.on_menu_event(|app, event| {
        let Some(id) = event.id().as_ref().strip_prefix("workspace-") else {
            return;
        };
        if !app
            .get_focused_window()
            .is_some_and(|w| w.label() == "main")
        {
            return;
        }
        if let Some(main) = app.get_webview("main") {
            let _ = main.set_focus();
            let _ = main.emit_to("main", "workspace-shortcut", id);
        }
    });
    Ok(())
}
