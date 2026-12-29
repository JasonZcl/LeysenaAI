#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod account;
mod acp;
mod agent;
mod agent_children;
mod agent_protocol;
mod appearance;
mod auto_project;
mod backup;
mod browser;
mod browser_pane;
mod capabilities;
mod chat_summary;
#[cfg(test)]
mod checks;
mod choices;
#[cfg(all(windows, not(feature = "smoke")))]
mod cli;
mod code;
mod connections;
mod identity;
mod import;
mod limits;
mod media;
mod model;
mod network;
mod openrouter;
mod project_decision;
mod runner;
mod sidebar_activity;
mod signin;
mod snippets;
mod stock;
mod store;
mod summary_git;
mod support;
mod task_center;
mod tool_providers;
mod updates;
mod usage_status;
mod web_artifacts;
mod web_tasks;
mod web_verify;
mod website;
#[cfg(target_os = "macos")]
mod workspace_menu;
mod workspace_tools;
use serde_json::{json, Value as V};
use std::{collections::HashMap, path::PathBuf, sync::Mutex, time::Duration};
use store::{connect, err, text, Result};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

#[cfg(feature = "smoke")]
static READ_COUNTS: std::sync::LazyLock<Mutex<HashMap<String, u64>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

struct Workspace {
    path: PathBuf,
    keys: model::Secrets,
    http: reqwest::Client,
    active: Mutex<HashMap<String, runner::Generation>>,
    limits: Mutex<HashMap<String, (i64, V)>>,
    reviews: code::Reviews,
    agents: agent::Approvals,
    sign_in: signin::SignIn,
    accounts: connections::Accounts,
    _lock: std::fs::File,
}
#[tauri::command]
async fn action(webview: tauri::Webview, app: AppHandle, a: V) -> Result<V> {
    // The browser shares the OS window. Only the local UI may call workspace commands.
    if webview.label() != "main" {
        return Err("此窗口无权访问工作区".into());
    }
    if text(&a, "op") == "startupStatus" {
        if let Some(failure) = app.try_state::<backup::StartupFailure>() {
            return Ok(json!({"ready":false,"failed":true,"canReturn":failure.can_return()}));
        }
        return Ok(json!({"ready": app.try_state::<Workspace>().is_some()}));
    }
    if text(&a, "op") == "appearance" {
        let dark = a["dark"].as_bool().ok_or("无效的外观设置")?;
        appearance::apply(&webview, dark).await?;
        return Ok(V::Null);
    }
    if app.try_state::<Workspace>().is_none() {
        if text(&a, "op") == "returnToOriginal" {
            let failure = app
                .try_state::<backup::StartupFailure>()
                .ok_or("工作区尚未就绪")?;
            failure.return_to_original(a["confirmed"] == true)?;
            #[cfg(not(feature = "smoke"))]
            app.request_restart();
            return Ok(V::Null);
        }
        if text(&a, "op") == "closeStartup" {
            webview.window().close().map_err(err)?;
            return Ok(V::Null);
        }
        return Err("工作区尚未就绪，请切回已启动的 LeysenaAI。".into());
    }
    #[cfg(feature = "smoke")]
    {
        let op = text(&a, "op");
        if op == "testLiveStitchProject"
            && std::env::var("LEYSENA_SMOKE_PREVIEW").as_deref() == Ok("stitch-live")
        {
            web_tasks::chrome::folder::fixture_settings(&app)?;
            return Ok(json!(
                std::env::var("LEYSENA_LIVE_PROJECT").map_err(|_| "未指定实际项目")?
            ));
        }
        if op == "testExternalUrl" {
            return Ok(json!(*browser_pane::EXTERNAL_URL.lock().map_err(err)?));
        }
        if op == "testChromeUrl" {
            return Ok(json!(*browser_pane::CHROME_URL.lock().map_err(err)?));
        }
        if op == "testBrowserBounds" {
            return browser_pane::test_bounds(&webview);
        }
        if op == "testNativeBrowserDock" {
            return browser_pane::test_dock(&webview, text(&a, "key"));
        }
        if op == "testDelay" {
            let ms = a["ms"].as_u64().unwrap_or(0).min(10_000);
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            return Ok(V::Null);
        }
        if op == "testReadCounts" {
            return Ok(json!(*READ_COUNTS.lock().map_err(err)?));
        }
        if matches!(op, "modelChoices" | "connectionUsage" | "streamSnapshot") {
            let key = format!("{}:{}", op, text(&a, "id"));
            *READ_COUNTS.lock().map_err(err)?.entry(key).or_default() += 1;
        }
    }
    if matches!(
        text(&a, "op"),
        "updateStatus" | "checkUpdate" | "downloadUpdate" | "installUpdate"
    ) {
        return updates::handle(&app, &a).await;
    }
    if matches!(
        text(&a, "op"),
        "workspaceCopies"
            | "switchWorkspace"
            | "backupWorkspace"
            | "restoreWorkspace"
            | "restartWorkspace"
    ) {
        return tauri::async_runtime::spawn_blocking(move || backup::handle(&app, &a))
            .await
            .map_err(err)?;
    }
    if matches!(text(&a, "op"), "signInChatGPT" | "cancelChatGPT") {
        let ws = app.state::<Workspace>();
        return if a["op"] == "cancelChatGPT" {
            ws.sign_in.cancel()
        } else {
            ws.sign_in.start(&ws.path, text(&a, "id")).await
        };
    }
    match text(&a, "op") {
        "connectAccount" => {
            let ws = app.state::<Workspace>();
            return ws.accounts.start(&ws, &a).await;
        }
        "discardAccount" => {
            return app
                .state::<Workspace>()
                .accounts
                .discard(text(&a, "ticket"))
        }
        "checkAccount" => {
            return connections::check(&app.state::<Workspace>(), text(&a, "id")).await
        }
        _ => {}
    }
    if text(&a, "op") == "checkMember" {
        return signin::check_member(&app.state::<Workspace>().path, text(&a, "id")).await;
    }
    if text(&a, "op") == "modelChoices" {
        return choices::list(&app.state::<Workspace>(), text(&a, "id"), text(&a, "model")).await;
    }
    if text(&a, "op") == "connectionUsage" {
        return usage_status::read(&app, text(&a, "id")).await;
    }
    #[cfg(feature = "smoke")]
    if text(&a, "op") == "seedSummaryRepository" {
        return summary_git::seed(&app.state::<Workspace>().path).await;
    }
    if matches!(text(&a, "op"), "summaryGit" | "summaryGitDiff") {
        let file = (a["op"] == "summaryGitDiff").then(|| text(&a, "path"));
        return summary_git::read(&app.state::<Workspace>().path, text(&a, "id"), file).await;
    }
    if text(&a, "op") == "website" {
        return website::handle(&webview, &a).await;
    }
    if text(&a, "op") == "agentBrowserTabs" {
        return browser::dock::inventory(&app);
    }
    if text(&a, "op") == "cancelWebImport" {
        return web_tasks::local::cancel(
            &app,
            a["mid"].as_i64().ok_or("缺少网页任务")?,
            text(&a, "jobId"),
        );
    }
    if text(&a, "op") == "chromeDownloadDirectory" {
        let choose = a["choose"] == true;
        return tauri::async_runtime::spawn_blocking(move || {
            web_tasks::chrome::folder::display(&app, choose).map(V::String)
        })
        .await
        .map_err(err)?;
    }
    if text(&a, "op") == "quickStitchChrome" {
        return web_tasks::local::quick(&app, &a).await;
    }
    if text(&a, "op") == "quickStitchStatus" {
        return web_tasks::local::status(&app, 0);
    }
    #[cfg(not(feature = "smoke"))]
    if text(&a, "op") == "applyStitchLayout" {
        let receipt = text(&a, "receipt").to_owned();
        return tauri::async_runtime::spawn_blocking(move || {
            web_tasks::local::apply_layout(&app, &receipt)
        })
        .await
        .map_err(err)?;
    }
    if text(&a, "op") == "quickStitchFolder" {
        let (root, _) = web_tasks::local::quick_result(&app, text(&a, "receipt"))?;
        open::that_detached(root).map_err(err)?;
        return Ok(V::Null);
    }
    if matches!(
        text(&a, "op"),
        "importWebZip" | "exportStitch" | "exportStitchChrome"
    ) {
        let mid = a["mid"].as_i64().ok_or("缺少网页任务")?;
        return web_tasks::local::recover(&app, mid, &a).await;
    }
    if matches!(text(&a, "op"), "browserPane" | "openExternalLink") {
        return tauri::async_runtime::spawn_blocking(move || browser_pane::handle(&webview, &a))
            .await
            .map_err(err)?;
    }
    if matches!(
        text(&a, "op"),
        "login" | "quota" | "resetQuota" | "memberLogout" | "memberModels"
    ) {
        return account::account(&a, &app.state::<Workspace>().path).await;
    }
    if matches!(
        text(&a, "op"),
        "web"
            | "proxy"
            | "testProxy"
            | "probeEndpoint"
            | "publicModels"
            | "catalog"
            | "testModel"
            | "selectSources"
            | "routeTools"
            | "balance"
            | "providerPlan"
            | "voice"
            | "download"
            | "exchange"
    ) {
        return network::handle(&app, &a).await;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let ws = app.state::<Workspace>();
        if a["op"] == "activeTurns" {
            let active = ws.active.lock().map_err(err)?;
            return Ok(V::Array(active.iter().map(|(id, run)| {
                let (sequence, idle_ms) = run.live.activity();
                json!({
                    "id": id, "mid": run.mid, "paused": *run.pause.borrow(),
                    "stopping": run.stop.is_cancelled(), "sequence": sequence,
                    "idleMs": idle_ms
                })
            }).collect()));
        }
        if a["op"] == "childProgress" {
            let mid = a["mid"].as_i64().ok_or("缺少项目任务")?;
            let running = ws.active.lock().map_err(err)?.values()
                .find(|run| run.mid == mid && !run.stop.is_cancelled() && !*run.pause.borrow())
                .map(|run| run.progress.clone());
            return Ok(running.map_or_else(|| json!({}), |p| p.live_children()));
        }
        if a["op"] == "streamSnapshot" {
            // Do not serialize a long reply while holding the workspace lock.
            let stream = ws.active.lock().map_err(err)?
                .get(text(&a, "id"))
                .filter(|run| a["mid"].as_i64() == Some(run.mid))
                .map(|run| run.live.clone());
            return Ok(stream.map_or(V::Null, |live| live.snapshot()));
        }
        let mut db = connect(&ws.path)?;
        // Capture only connection IDs, never the credentials. Release the key
        // cache before a plan transaction can acquire a database write lock.
        let query_with_session = |db: &mut rusqlite::Connection| {
            let session = ws.keys.lock().map_err(err)?.iter()
                .filter(|(_, key)| !key.is_empty()).map(|(id, _)| id.clone()).collect();
            store::query_in_session(db, &a, &session)
        };
        match text(&a, "op") {
            #[cfg(feature="smoke")]
            "testRejectLedger" => {
                db.execute_batch(
                    "CREATE TRIGGER reject_test_ledger BEFORE INSERT ON ledger
                     BEGIN SELECT RAISE(ABORT,'模拟用量记录失败'); END;"
                ).map_err(err)?;
                Ok(V::Null)
            }
            #[cfg(feature="smoke")]
            "testCheckpointBytes" => db.query_row(
                "SELECT coalesce(sum(length(cast(chunk AS blob))),0) FROM reply_checkpoints WHERE mid=?",
                [a["mid"].as_i64()], |row| row.get::<_, i64>(0)
            ).map(V::from).map_err(err),
            #[cfg(feature="smoke")]
            "seedCode"=>{
              let dir=ws.path.with_file_name("code");
              std::fs::create_dir(&dir).map_err(err)?;
              std::fs::write(dir.join("demo.rs"),"before").map_err(err)?;
              std::fs::create_dir(dir.join("src")).map_err(err)?;
              std::fs::write(dir.join("src/AppSettings.tsx"),"export const AppSettings = () => null;").map_err(err)?;
              let root=dir.canonicalize().map_err(err)?.to_string_lossy().into_owned();
              db.execute("UPDATE projects SET root=? WHERE id='test-project'",[&root]).map_err(err)?;
              Ok(root.into())
            }
            #[cfg(feature="smoke")]
            "messages" if text(&a, "id") == "long" && std::env::var("LEYSENA_SMOKE_PREVIEW").as_deref()==Ok("chat-sync") => {
                // Fail the first local read. The second returns the last page
                // as it looked just before a missed completion notification.
                let read = {
                    let mut counts = READ_COUNTS.lock().map_err(err)?;
                    let n = counts.entry("messages:long".into()).or_default();
                    *n += 1;
                    *n
                };
                if read == 1 { return Err("模拟读取失败".into()); }
                // A focus event can overlap the refresh caused by a missing
                // completion. Make the overlap deterministic in this test.
                if read == 3 { std::thread::sleep(std::time::Duration::from_millis(220)); }
                let mut page = store::query(&mut db, &a)?;
                if read == 2 {
                    let last = page.as_array_mut().and_then(|rows|rows.last_mut()).ok_or("缺少测试会话")?;
                    last["state"] = json!("running");
                    last["body"] = json!("");
                }
                Ok(page)
            }
            #[cfg(feature="smoke")]
            "seedSidebar"=>{
              db.execute_batch(
                  "WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<120)
                   INSERT INTO chats(id,title,updated,folder,profile)
                   SELECT printf('sidebar-%03d',i),printf('分页会话 %03d',i),i,'','' FROM seq;"
              ).map_err(err)?;
              let _=app.emit_to("main","changed",json!({"id":"sidebar-120","mid":0}));
              Ok(V::Null)
            }
            #[cfg(feature="smoke")]
            "seedLong"=>{
              let tx=db.transaction().map_err(err)?;
              tx.execute("INSERT INTO chats VALUES('long','性能测试长会话',?1,1,'',?2)",rusqlite::params![store::now(),text(&a,"profile")]).map_err(err)?;
              let sample="项目会议记录。本周的工作包括整理资料、预览数据和测试对话流程。下周安排验证。\n".repeat(26);
              for i in 0..400{
                 let user=i%2==0;
                 let body=sample.chars().take(if user{128}else{896}).collect::<String>();
                 tx.execute("INSERT INTO messages(chat,user,body,created,state,model,notice) VALUES('long',?1,?2,?3,'done','offline','')",rusqlite::params![user,format!("第{}条 {}",i+1,body),store::now()]).map_err(err)?;
              }
              tx.commit().map_err(err)?;
              let _=app.emit_to("main","changed",json!({"id":"long","mid":0,"finished":true}));
              Ok(V::Null)
            }
            #[cfg(feature="smoke")]
            "testPreview"=>Ok(V::Bool(std::env::var("LEYSENA_SMOKE_PREVIEW").as_deref()==Ok("model-options"))),
            #[cfg(feature="smoke")]
            "testPreviewMode"=>Ok(V::String(std::env::var("LEYSENA_SMOKE_PREVIEW").unwrap_or_default())),
            #[cfg(feature="smoke")]
            "testReport"=>{
              let report=ws.path.with_file_name("report.json");
              std::fs::write(report,a.to_string()).map_err(err)?;
              Ok(V::Null)
            }
            #[cfg(feature="smoke")]
            "testExit"=>{
              // Let WebView2 destroy its children via the normal window-close
              // path. Exiting the event loop first can leave native UI classes
              // registered during teardown.
              #[cfg(windows)]
              app.get_window("main").ok_or("测试窗口不存在")?.close().map_err(err)?;
              #[cfg(not(windows))]
              app.exit(0);
              Ok(V::Null)
            }
            "supportReport"=>support::report(&db),
            "clientStatus"=>support::client_status(&a),
            "summaryAttachments"=>chat_summary::attachments(&db,text(&a,"id")),
            "summaryActivity"=>chat_summary::activity(&db,text(&a,"id")),
            "summaryChatDiff"=>chat_summary::file_diff(&db,text(&a,"id"),text(&a,"path")),
            "agentStatus"|"agentApprove"|"agentUndo"|"agentUndoAll"=>agent::handle(&app,&ws,&db,&a),
            "webTaskFolder"|"saveWebFile"=>web_tasks::deliver(&app,&db,&a),
            "bind"|"scan"|"source"|"discardReview"=>code::handle(&app,&db,&ws.reviews,&a),
            "applyFile"|"undoFile"=>{
                let tx=db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(err)?;
                let result=code::handle(&app,&tx,&ws.reviews,&a)?;
                tx.commit().map_err(err)?;
                Ok(result)
            },
            "limits" => Ok(ws.limits.lock().map_err(err)?.get(text(&a,"id")).map(|(_,v)|v.clone()).unwrap_or(V::Null)),
            "saveAccount" => {
                let _active=ws.active.lock().map_err(err)?;
                ws.accounts.save(&mut db,&ws.keys,&a)
            },
            "saveProfile" | "removeProfile" => {
                // Match the project-start lock order: active, then database/keys.
                // Keep the lock through the mutation, not only the busy check.
                let _active=ws.active.lock().map_err(err)?;
                let value=model::configure(&db, &ws.keys, &a)?;
                let id=text(&a,"id");
                if !id.is_empty(){ws.limits.lock().map_err(err)?.insert(id.to_string(),(store::now(),V::Null));}
                Ok(value)
            },
            "send" => runner::start(&app, &mut db, &a),
            "queueMessage" | "prioritizeQueued" | "moveQueued" | "steer" | "outbox" |
            "openQueuedText" | "closeQueuedText" | "editQueued" | "removeQueued" => {
                runner::followups::command(&app, &mut db, &a)
            },
            "job" | "jobBatch" | "toggleJob" => query_with_session(&mut db),
            "overview" => {
                let mut summary = query_with_session(&mut db)?;
                let active=ws.active.lock().map_err(err)?;
                summary["paused"]=json!(active.iter().filter(|(_,run)|*run.pause.borrow()).map(|(id,_)|id).collect::<Vec<_>>());
                let runs = active.iter().map(|(id, run)| (id.clone(), run.mid, run.stop.is_cancelled())).collect::<Vec<_>>();
                drop(active);
                summary["activity"] = sidebar_activity::snapshot(&db, &runs)?;
                summary["held"] = runner::followups::held(&db)?;
                Ok(summary)
            }
            "stop" | "pause" | "resume" => {
                let id=text(&a,"id");
                let active=ws.active.lock().map_err(err)?;
                if let Some(run) = active.get(id) {
                    if a["mid"].as_i64().is_some_and(|mid|mid!=run.mid){return Err("这一轮已结束".into())}
                    match text(&a,"op"){
                        "stop"=>{
                            run.stop.cancel();
                            runner::followups::stop(&db,id,run.mid)?;
                        },
                        state=>{
                            if run.pause.send_replace(state=="pause") && state=="resume" {
                                run.live.resumed();
                            }
                        }
                    }
                } else if a["op"]=="stop" {
                    if let Some(mid)=a["mid"].as_i64(){
                        runner::followups::stop(&db,id,mid)?;
                    }
                }
                drop(active);
                if a["op"]=="stop"{let _=app.emit_to("main","outbox-changed",id);}
                let _=app.emit_to("main","changed",json!({"id":id}));
                Ok(V::Null)
            }
            "import" | "repairArtifacts" => {
                let repair=text(&a,"op")=="repairArtifacts";
                let Some(folder) = app
                    .dialog()
                    .file()
                    .set_title(if repair{"选择旧版工作区，补齐已导入会话的成果"}else{"选择旧版工作区，复制记录和设置，计划默认暂停"})
                    .blocking_pick_folder()
                else {
                    return Ok(V::Null);
                };
                let root=folder.into_path().map_err(err)?;
                if repair{import::repair(&mut db,&root)}else{import::workspace(&mut db,&root)}
            }
            "openDocument"=>{
              use base64::{engine::general_purpose::STANDARD,Engine};
              let ext=text(&a,"ext");
              if !matches!(ext,"pdf"|"docx"|"xlsx"|"pptx"|"txt"|"md"|"csv"|"tsv"){return Err("请先导出此格式".into())}
              let raw=STANDARD.decode(text(&a,"encoded")).map_err(err)?;
              if raw.len()>40*1024*1024{return Err("原件过大，请先导出".into())}
              let dir=ws.path.with_file_name("Opened");
              std::fs::create_dir_all(&dir).map_err(err)?;
              let path=dir.join(format!("LeysenaAI-{}.{ext}",store::id()));
              std::fs::write(&path,raw).map_err(err)?;
              open::that_detached(path).map_err(err)?;
              Ok(V::Null)
            }
            "original"=>{
             use base64::{engine::general_purpose::STANDARD,Engine};
             let bytes:Vec<u8>=db.query_row("SELECT data FROM archive WHERE mid=?",[a["mid"].as_i64()],|r|r.get(0)).map_err(err)?;
             Ok(STANDARD.encode(bytes).into())
            }
            "export" => {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let ext = text(&a, "ext");
                if !matches!(ext, "md" | "txt" | "csv" | "xlsx" | "docx" | "pptx" | "png" | "jpg" | "webp" | "pdf" | "json" | "zip" | "tsv") {
                    return Err("不支持此格式".into());
                }
                let name: String = text(&a, "name")
                    .chars()
                    .filter(|c| c.is_alphanumeric() || " -_".contains(*c))
                    .take(55)
                    .collect();
                let Some(path) = app
                    .dialog()
                    .file()
                    .add_filter(ext, &[ext])
                    .set_file_name(format!(
                        "{}.{}",
                        if name.is_empty() {
                            "工作文档"
                        } else {
                            &name
                        },
                        ext
                    ))
                    .blocking_save_file()
                else {
                    return Ok(V::Bool(false));
                };
                let path = path.into_path().map_err(err)?;
                if !path
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case(ext))
                {
                    return Err(format!("请保留 .{ext} 扩展名"));
                }
                let data=STANDARD.decode(text(&a,"encoded")).map_err(err)?;
                std::fs::write(path, data).map_err(err)?;
                Ok(V::Bool(true))
            }
            "voiceUsage"=>runner::voice_usage(&db,&a),
            "retry"=>runner::retry(&app,&mut db,&a),
            "runJob" => runner::job(&app, &mut db, text(&a, "id"), true),
            "deleteChat" => {
                let result=store::query(&mut db,&a)?;
                browser::dock::close_chat(&app,text(&a,"id"));
                Ok(result)
            }
            _ => store::query(&mut db, &a),
        }
    })
    .await
    .map_err(err)?
}
fn main() {
    let context = tauri::generate_context!();
    #[cfg(all(windows, feature = "smoke"))]
    let context = {
        let mut context = context;
        // Give only the test shell a fresh profile. A process-wide WebView2
        // override would silently merge all children into the same profile.
        let main = &mut context.config_mut().app.windows[0];
        main.create = false;
        // Only --preview is interactive. Unattended desktop regression runs
        // must never steal the current user's window focus.
        if std::env::var("LEYSENA_SMOKE_INTERACTIVE").as_deref() == Ok("0") {
            main.visible = false;
            main.focus = false;
        }
        context
    };
    #[cfg(all(target_os = "macos", feature = "smoke"))]
    let context = {
        // A hidden test window must still be able to run assertions and
        // report failures. Keep normal WebKit power savings in the app.
        let mut context = context;
        for window in &mut context.config_mut().app.windows {
            window.background_throttling =
                Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
        }
        context
    };
    tauri::Builder::default()
        .manage(updates::Updates::default())
        .manage(browser::dock::Dock::default())
        .manage(web_tasks::local::Imports::default())
        .manage(web_tasks::local::QuickResults::default())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                browser::close_all(window.app_handle());
                let _ = website::close(window.app_handle());
            }
        })
        .setup(|app| {
            #[cfg(windows)]
            app.manage(browser_pane::Sessions::default());
            #[cfg(target_os = "macos")]
            workspace_menu::install(app.handle())?;
            #[cfg(not(feature = "smoke"))]
            let root = app.path().app_data_dir()?;
            #[cfg(feature = "smoke")]
            let root = std::env::temp_dir().join(format!("leysena-smoke-{}", std::process::id()));
            std::fs::create_dir_all(&root)?;
            #[cfg(all(windows, feature = "smoke"))]
            {
                let visible = std::env::var("LEYSENA_SMOKE_INTERACTIVE").as_deref() != Ok("0");
                // An invisible test window has no taskbar button. Calling
                // ITaskbarList::DeleteTab here can block startup indefinitely
                // when Explorer is busy, before WebView2 is even created.
                tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                    .visible(visible)
                    .focused(visible)
                    .data_directory(root.join("shell-webview"))
                    .build()?;
            }
            let lock = std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(root.join("workspace.lock"))?;
            #[cfg(feature = "smoke")]
            if std::env::var("LEYSENA_SMOKE_PREVIEW").as_deref() == Ok("startup-locked") {
                return Ok(());
            }
            if lock.try_lock().is_err() {
                // Let the main window display the same themed notice as the app.
                // No workspace commands or scheduled jobs run without the lock.
                return Ok(());
            }
            let opened = backup::Workspaces::load(root.clone()).and_then(|(copies, path)| {
                let db = connect(&path)?;
                store::setup(&db)?;
                Ok((copies, path))
            });
            let Ok((copies, path)) = opened else {
                app.manage(backup::StartupFailure::new(root, lock));
                return Ok(());
            };
            copies.credentials();
            app.manage(copies);
            let http = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(18))
                .redirect(reqwest::redirect::Policy::none())
                .build()?;
            app.manage(Workspace {
                path,
                keys: Mutex::default(),
                active: Mutex::default(),
                http,
                limits: Mutex::default(),
                reviews: Default::default(),
                agents: Default::default(),
                sign_in: Default::default(),
                accounts: Default::default(),
                _lock: lock,
            });
            // Check immediately on startup. The persisted last successful pass
            // enforces a 24-hour interval across restarts and system sleep.
            // Keep cleanup independent of scheduled jobs and model requests.
            let cleanup_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut reported_error = false;
                loop {
                    let app = cleanup_handle.clone();
                    let result = tauri::async_runtime::spawn_blocking(move || {
                        let mut db = connect(&app.state::<Workspace>().path)?;
                        task_center::automatic(&mut db, store::now())
                    })
                    .await
                    .map_err(err)
                    .and_then(|result| result);
                    let delay = match result {
                        Ok(count) => {
                            reported_error = false;
                            if count > 0 {
                                let _ = cleanup_handle.emit_to(
                                    "main",
                                    "changed",
                                    json!({"id":"","mid":0,"tasksChanged":true}),
                                );
                            }
                            60
                        }
                        Err(error) => {
                            if !reported_error {
                                let _ = cleanup_handle.emit_to(
                                    "main",
                                    "workspace-error",
                                    format!("任务自动清理失败，将稍后重试：{error}"),
                                );
                                reported_error = true;
                            }
                            900
                        }
                    };
                    tokio::time::sleep(Duration::from_secs(delay)).await;
                }
            });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(15)).await;
                    let app = handle.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        if let Err(error) = runner::tick(&app) {
                            let _ = app.emit_to("main", "workspace-error", json!(error));
                        }
                    })
                    .await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![action])
        .run(context)
        .expect("LeysenaAI 启动失败");
}
