// Native UI messages only. Keep the Rust strings stable for storage,
// approvals and the model protocol. Do not match arbitrary text fragments.
import { language } from "./language.ts";
const messages: Readonly<Record<string, string>> = {
  账号目录不能指向链接: "Account folders cannot be links",
  无效的连接编号: "Invalid connection ID",
  "无法打开 Codex": "Could not open Codex",
  "无法读取 Codex": "Could not read from Codex",
  "启动 Codex 超时，请重试": "Codex startup timed out. Try again.",
  "Codex 返回的账号信息格式不兼容": "Unsupported Codex account response",
  "请先使用 ChatGPT 账号登录 Codex": "Sign in to Codex with ChatGPT first",
  "所选模型不支持此思考强度，请在聊天框重新选择":
    "Choose a supported reasoning level in chat",
  "所选模型不支持此速度，请在聊天框重新选择":
    "Choose a supported speed in chat",
  仅能退出所选连接的独立账号:
    "Only this connection’s separate account can be signed out",
  退出超时: "Sign-out timed out",
  退出登录失败: "Could not sign out",
  登录超时: "Sign-in timed out",
  "无法启动 Codex CLI": "Could not start Codex CLI",
  未完成登录: "Sign-in incomplete",
  "会员账号已更改，请重新读取额度": "Account changed. Refresh usage.",
  "账号或额度已变更，请刷新后确认":
    "Account or allowance changed. Refresh before confirming.",
  获取会员额度超时: "Subscription usage request timed out",
  "ChatGPT 账号已变化，请在模型中心重新绑定":
    "ChatGPT account changed. Relink it under Models.",
  "读取会员模型列表超时，本轮消息尚未提交，请检查连接后重试。":
    "Model catalog timed out before submission. Check the connection and retry.",
  "此账号当前不可用所选模型，请在聊天框重新选择":
    "This account cannot use that model. Choose another in chat.",
  "创建会员会话超时，本轮消息尚未提交，请检查连接后重试。":
    "Chat creation timed out before submission. Check your connection and retry.",
  "Codex 未返回有效的会话编号": "Codex did not return a valid chat ID",
  "ChatGPT 登录状态已变更，请重试": "ChatGPT sign-in changed. Try again.",
  "等待会员服务确认请求超时，无法确定是否已受理，未自动重发。":
    "Timed out waiting for acknowledgment. The request may have been accepted. No retry was sent.",
  "会员服务超时，请检查网络或代理后重试":
    "Subscription request timed out. Check your network or proxy.",
  "Codex 无法连接 ChatGPT 工作区，请检查网络或代理后重试":
    "Codex could not reach the ChatGPT workspace. Check your network or proxy.",
  "Codex 网络请求失败或超时，请检查网络或代理后重试":
    "Codex request failed or timed out. Check your network or proxy.",
  "Codex 进程连接已中断，请重试": "Codex process disconnected. Retry.",
  "Codex 服务暂时繁忙，请稍后重试": "Codex is busy. Retry later.",
  "ChatGPT 登录已失效，请在模型中心重新登录":
    "ChatGPT sign-in expired. Sign in again under Models.",
  "当前账号无权访问此服务，请检查工作区权限":
    "Access denied. Check workspace permissions.",
  "ChatGPT 请求受限，请检查会员额度或稍后重试":
    "ChatGPT request limited. Check your allowance or retry later.",
  "Codex 返回格式不兼容，请检查 Codex CLI 版本":
    "Unsupported Codex response. Check your Codex CLI version.",
  "会员回复超过 32 MB": "Subscription reply exceeds 32 MB",
  "未收到会员服务已完成的联网搜索记录，正文仅供参考":
    "No completed web search was reported. Treat the text as unverified.",
  会员对话不支持额外工具审批:
    "Subscription chat does not accept additional tool approvals",
  "会员对话未完成，请重试": "Subscription chat unfinished. Retry.",
  "会员对话未返回完整答复，请重试": "Incomplete subscription reply. Retry.",
  "会员消息内容不一致，未执行操作":
    "Conflicting message content. Action skipped.",
  "会员消息阶段不一致，未执行操作":
    "Conflicting message phases. Action skipped.",
  未支持的官方客户端: "Unsupported client",
  "所选客户端模型不支持此思考强度或速度，请重新选择":
    "Choose reasoning and speed supported by this client model",
  "客户端模型选项已变化，请重新选择思考强度和速度":
    "Client options changed. Select reasoning and speed again.",
  无法写入官方客户端: "Could not write to client",
  无法读取官方客户端: "Could not read from client",
  "客户端不支持 ACP v1，请更新客户端":
    "Client requires an update to support ACP v1",
  客户端没有返回会话编号: "No session ID from client",
  "官方客户端已退出，请检查版本和登录状态":
    "Client exited. Check version and sign-in status.",
  账号对话不接受客户端的工具或权限请求:
    "Client tool and permission requests are disabled in account chats",
  "仅允许文字对话，已中止工具请求": "Text only. Tool request stopped.",
  "当前客户端模型已变化，请到模型中心重新选择":
    "Client model changed. Choose again under Models.",
  客户端未应用所选模型: "Client did not apply the selected model",
  客户端未应用所选思考强度或速度: "Client did not apply reasoning or speed",
  "客户端在应用设置时更换了模型，请重新选择":
    "Client changed the model while applying options. Choose again.",
  "客户端的思考强度和速度选项不能同时应用，请重新选择":
    "The reasoning and speed settings cannot be applied together. Choose again.",
  "读取客户端模型选项超时，请重试": "Reading client options timed out. Retry.",
  客户端未完成文字回复: "Incomplete text reply from client",
  账号对话超时: "Account chat timed out",
  "此目录或其上、下级目录已有项目任务运行，请等待完成或先停止任务":
    "A task is using this folder, a parent or a subfolder. Wait or stop it first.",
  请选择项目编程的操作模式: "Select a project coding mode",
  请先在项目设置中绑定本机代码目录:
    "Link a local code folder under project settings first",
  "项目或目录已变化，请重新选择项目编程并确认目录":
    "Project or folder changed. Choose project coding again and confirm the folder.",
  "项目目录已变更，请重新绑定": "Project folder changed. Relink it.",
  "操作权限已变化，请重新发送项目任务":
    "Permissions changed. Resubmit this project task.",
  网页任务只能使用独立的导出目录: "Web tasks require their own export folder",
  "操作权限已变化，请重新发送网页任务":
    "Permissions changed. Resubmit this web task.",
  项目任务或目录绑定已失效: "Task or folder link expired",
  "项目目录已变更，请重新发起任务": "Project folder changed. Start a new task.",
  这项操作没有可撤销的文件改动: "No file edits to undo",
  "文件未写入、已撤销或内容已变化，请重新核对":
    "File was never written, already undone or changed later. Check it again.",
  "本轮文件改动记录已变化，请刷新后再撤销":
    "Change history updated. Refresh before undo.",
  缺少有效的文件改动记录: "No valid file change record",
  文件改动记录已失效: "Change record expired",
  缺少项目任务: "Missing project task",
  缺少操作编号: "Missing action ID",
  这轮任务已经结束: "Task already finished",
  无效的批准决定: "Invalid approval decision",
  该操作已处理或已失效: "Action already handled or expired",
  当前操作不支持切换网页导出方式: "Cannot change export method for this action",
  "任务已停止或要求已更新，原审批已失效":
    "Task stopped or updated. Previous approval expired.",
  该批准请求已失效: "Approval request expired",
  任务已停止: "Task stopped",
  "请先等待任务结束或停止，再撤销文件改动":
    "Wait for the task to finish or stop it before undoing file changes",
  缺少文件改动编号: "Missing file change ID",
  未知的项目操作: "Unknown project action",
  "此任务的模型连接已失效，请重新选择连接":
    "Connection expired. Choose a new connection.",
  已停止项目任务: "Project task stopped",
  "模型响应没有正常完成标记，本轮操作未执行。请检查服务协议或切换模型":
    "Response missing a completion marker. Action skipped. Check the protocol or try another model.",
  项目任务已结束: "Project task ended",
  批准请求已结束: "Approval request ended",
  缺少本轮项目要求: "Missing project instructions",
  "本轮已选择外部浏览器，模型连续提出超出该范围的操作，已停止。":
    "Stopped after repeated requests outside the external browsing scope.",
  "本轮仅允许内置浏览器操作，不能读取、搜索或修改项目文件，也不能执行终端命令。请另行发起项目编程任务。":
    "This turn is limited to the embedded browser. Start a project task for file operations or terminal commands.",
  "本轮未开放项目子智能体，未分配任务。":
    "Subagents are disabled for this turn. No task assigned.",
  "当前是只读/预览任务，请切换到内置浏览器或项目执行模式。":
    "Read-only preview. Switch to the embedded browser or project execution mode.",
  "网页任务不允许终端命令。使用 artifacts 处理下载文件。":
    "Web tasks cannot run commands. Use artifacts for downloads.",
  "仅限独立网页任务处理导出文件。":
    "Only a separate web task may process exports.",
  本轮操作不支持切换网页导出方式: "Cannot switch export methods for this turn",
  网页任务已移除: "Web task removed",
  浏览器操作尚未获得用户批准: "Waiting for browser approval",
  "项目操作记录：": "Project actions",
  "最近一批子智能体没有这一页报告，请按 next_page 读取。":
    "No such page in the latest subagent reports. Use next_page.",
  "子智能体仅有项目只读权限，已拒绝该操作。":
    "Subagents have read-only project access. Action denied.",
  缺少子任务: "Missing subtask",
  子任务模型请求已失效: "Subtask model request expired",
  "网页连续返回相同结果，已停止重复访问。可在右侧查看页面，或在网页任务下导入已下载的 ZIP。":
    "Stopped repeated visits to the same page. Inspect the page on the right or import a downloaded ZIP.",
  "多次检查得到相同结果，提醒模型后仍在重复读取，已停止本轮。可展开步骤查看已检查的文件，补充具体目标后继续。":
    "Stopped after repeated reads returned the same results. Expand steps to see the files and provide a specific goal.",
  "子智能体需要任务说明，以及 1 至 32 个字符的单行名称":
    "Each subagent needs instructions and a single-line name of 1–32 characters",
  "子智能体已启动或已结束，不能再次激活":
    "Subagent was already started or finished",
  子智能体结束状态无效: "Invalid subagent completion state",
  子智能体步骤数量无效: "Invalid subagent step count",
  请至少分配一个独立的只读任务:
    "Assign at least one independent read-only task",
  "子任务只能包含 name 和 task 两个字段":
    "Subtasks accept only name and task fields",
  "子智能体名称必须为不重复的单行文字，最多 32 个字符":
    "Use a unique, single-line subagent name up to 32 characters",
  "每个子任务须独立且不重复，长度为 1 至 2000 个字符":
    "Each subtask must be distinct and contain 1–2000 characters",
  "单次项目回复超过 4 MiB，请精简后重新输出一个完整 JSON 对象":
    "Project reply exceeds 4 MiB. Return one shorter, complete JSON object.",
  "请只返回一个 JSON 对象或完整的 json 代码块":
    "Return one JSON object or a complete JSON code block",
  "项目动作必须是一个完整 JSON 对象，且字段不能重复":
    "Project actions must be complete JSON objects without duplicate fields",
  项目动作不受支持: "Unsupported project action",
  "项目动作包含未知字段；每轮只能提交一个动作":
    "Unknown project fields. Submit one action per turn.",
  "完成报告的 message 字段必须是字符串":
    "The completion message must be a string",
  完成报告不能为空: "Completion report cannot be blank",
  "完成报告不能包含空字符（NUL）": "Completion report contains NUL",
  "步骤标题须为 1 至 120 个字符的单行操作说明":
    "Enter a single-line action title of 1–120 characters",
  请列出需要分配的子任务: "List the subtasks to assign",
  请指定要读取的报告页码: "Choose a report page",
  "仅支持解压、核验、创建离线目录和打包网页":
    "Only extraction, verification, indexing and web packaging are supported",
  "请选择导出文件或目录，根目录使用 .":
    "Choose an export file or folder. Use . for the root.",
  搜索内容不能为空: "Enter a search term",
  替换的旧文本不能为空: "Text to replace cannot be empty",
  执行命令不能为空: "Enter a command",
  自动判断不能替代已指定的工作流:
    "Automatic selection cannot replace a chosen workflow",
  自动判断只适用于未指定工具的普通输入:
    "Automatic selection requires a plain prompt with no tool selected",
  "缺少选定文件的审阅凭据，请重新选择文件":
    "File review authorization missing. Select files again.",
  "选定文件范围无效，请核对项目和文件":
    "Invalid file selection. Check project and files.",
  "项目归属已变化，请核对当前会话": "Project changed. Check this chat.",
  缺少本轮要求: "Missing instructions",
  "当前项目目录已变化，未启动工具，请核对后重新发送":
    "Folder changed. No tools started. Check and send again.",
  "操作权限已变化，未启动工具，请核对后重新发送":
    "Permissions changed. No tools started. Check and send again.",
  "会话、项目或模型连接已变化，本轮未启动工具":
    "Chat, project or connection changed. No tools started.",
  "操作超出所选文件范围，本轮未执行":
    "Action exceeds the selected files. Skipped.",
  "所选文件审阅已失效，请重新选择": "File review expired. Select again.",
  "工作区索引无效，原数据仍保留在本机":
    "Invalid workspace index. Your original data is still on this device.",
  "正在处理工作区，请稍后再试": "Workspace busy. Try again later.",
  请先等待任务和网页导出结束: "Wait for tasks and web exports to finish",
  请先确认切换工作区: "Confirm the workspace switch first",
  请先重启应用或取消待生效的切换: "Restart or cancel the pending switch first",
  "请选择 .leysena 备份": "Select a .leysena backup",
  请先确认工作区操作: "Confirm the workspace action first",
  "备份格式或校验值不匹配，未更改当前工作区":
    "Invalid backup format or checksum. The active workspace is unchanged.",
  "备份超过容量限制，请先整理网页导出或过大的单条记录":
    "Backup too large. Review web exports or unusually large records.",
  "网页目录包含链接，请先检查目录":
    "Web folder contains links. Check the folder first.",
  "备份时文件已变化，请重试": "File changed during backup. Retry.",
  "请在工作区之外选择 .leysena 文件":
    "Choose a .leysena file outside the workspace",
  "无法保存备份，请选择一个未使用的文件名":
    "Cannot save backup. Choose an unused file name.",
  "浏览器标签页不存在或已关闭，请通过 tabs 查看当前标签页":
    "Tab missing or closed. List current tabs.",
  "网页或目标元素已变化，请重新读取页面后再操作":
    "Page or target changed. Read the page again.",
  "任务标签页已关闭，请重新打开网页": "Task tab closed. Reopen the page.",
  "原标签页仍停留在登录或验证页。请勿重复要求登录或重新打开网站。如果浏览器不受支持，可从本轮网页成果中导入原生 ZIP。":
    "The original tab is still on sign-in or verification. Avoid opening another tab or asking again. If unsupported, import the site’s ZIP under Web exports.",
  "当前页面等待用户登录或验证。不要切换页面或自动填写，请使用一次 login 等待用户在右侧原标签页完成。":
    "Waiting for sign-in or verification. Keep the original tab open. Use login once and wait for manual completion.",
  "只允许普通 HTTPS 网站，或明确指定端口的本机开发预览地址":
    "Use an HTTPS site or a local development URL with an explicit port",
  "本轮已选定外部浏览器，不能改用其他浏览器或访问内置页面。":
    "This turn uses an external browser. Other browsers and embedded pages are unavailable.",
  "浏览器滚动方向必须为 up 或 down": "Scroll direction must be up or down",
  请使用最近一次网页快照中的元素编号:
    "Use an element number from the latest page snapshot",
  网页输入内容必须是文本: "Web input must be text",
  网页输入内容过长或包含无效字符:
    "Input too long or contains invalid characters",
  不支持的浏览器操作: "Unsupported browser action",
  "请提供浏览器返回的正整数 tabId":
    "Use the positive tabId returned by the browser",
  无法创建隔离浏览器目录: "Cannot create an isolated browser folder",
  "网页尚未就绪或正在跳转，请等待页面加载完成":
    "Waiting for page load or redirect",
  网页快照格式无效: "Invalid page snapshot",
  网页快照超出安全范围: "Page snapshot exceeds safety limits",
  "网页元素信息无效，请重新读取":
    "Invalid element details. Read the page again.",
  该网页元素不是可编辑的普通文本输入框:
    "This element is not an editable plain text field",
  浏览器标签页编号已用尽: "No more browser tab IDs available",
  无效的浏览器操作: "Invalid browser action",
  浏览器操作包含不支持的字段: "Unsupported browser fields",
  "本轮未启用网页导出，请发起网页导出任务后再保存文件":
    "Start a web export task before saving files",
  "该网站已有登录页，请切回原任务标签完成登录。不要再次打开首页或登录页。":
    "Sign-in is already open. Return to the original task tab and finish sign-in there.",
  请先打开网页或切换到仍存在的标签页:
    "Open a page or switch to an existing tab",
  请选择网页快照中的下载链接或导出按钮:
    "Choose a download link or export button from the snapshot",
  "下载链接需要单独批准，请使用 download 操作":
    "Downloads require separate approval. Use download.",
  浏览器未绑定会话: "Browser is not linked to a chat",
  "浏览器没有确认本次操作，请重新读取网页核对结果":
    "Browser did not confirm this action. Read the page to verify.",
  本轮未启用网页导出: "Web export is disabled for this turn",
  "网页正在加载，请稍后重新读取": "Page loading. Read again later.",
  网页操作启动失败: "Could not start browser action",
  "网页操作超时，结果尚未确认，请读取页面核对，不要直接重复操作":
    "Browser action timed out. Check the page before trying again.",
  网页返回内容过大: "Page response too large",
  网页暂时无法读取: "Page temporarily unavailable",
  无效的任务标签: "Invalid task tab",
  无法关闭任务标签页: "Could not close task tab",
  "该站点已有登录页，请先在右侧原标签页完成登录或关闭该标签页。":
    "Sign-in is already open. Finish in the original tab on the right or close it.",
  主窗口已关闭: "Main window closed",
  "任务标签页已满，请关闭暂时不用的网页":
    "Task tab limit reached. Close unused pages.",
  "文件超过 100 MiB，未保存到导出目录": "File exceeds 100 MiB. Nothing saved.",
  "文件为空、格式不符或未能验证，未保存到导出目录":
    "File empty, invalid or unverifiable. Nothing saved.",
  导出目录不可用或路径已变化: "Export folder unavailable or changed",
  "浏览器下载失败或已中断，未保存到导出目录":
    "Download failed or interrupted. Nothing saved.",
  "仅支持 ZIP、HTML、PDF、常用图片和文本下载":
    "Downloads support ZIP, HTML, PDF, common images and text",
  "目标没有启动下载，请读取最新页面检查是否需要登录或选择导出格式":
    "Download did not start. Check for sign-in or export format selection.",
  "下载地址与批准的链接或网页来源不一致，已阻止下载":
    "Download blocked. Destination differs from the approved link or site.",
  此标签页正在下载文件: "Download active in this tab",
  "下载超过 120 秒，已关闭下载标签页":
    "Download exceeded 120 seconds. Download tab closed.",
  "当前是编辑器或登录页面，请打开独立的预览页面后再另存为 HTML":
    "Open a standalone preview before saving HTML. Sign-in and editor pages cannot be saved.",
  "未找到可导出的完整页面内容，请使用网站的原生下载功能":
    "No complete page to export. Use the site’s download option.",
  "仅支持不含登录信息的 HTTP 或 HTTPS 网页地址":
    "Use HTTP or HTTPS without embedded credentials",
  自动桌面回归不应显示主窗口: "Desktop tests must keep the main window hidden",
  "无法打开系统浏览器，请检查默认浏览器设置":
    "Cannot open the system browser. Check default browser settings.",
  "当前仅 Windows 桌面版支持指定 Chrome":
    "Choosing Chrome is currently supported on Windows only",
  无效的网页区域: "Invalid page area",
  无效的网页宽度: "Invalid page width",
  无法调整网页缩放: "Could not adjust zoom",
  缺少网页任务: "Missing web task",
  无法创建离线预览: "Could not create offline preview",
  离线预览初始化超时: "Preview initialization timed out",
  离线预览加载超时: "Preview load timed out",
  "无法显示页面，可另存 HTML 或网页源码包":
    "Cannot display page. Save the HTML or web source ZIP.",
  无效的浏览器区域: "Invalid browser area",
  无效的浏览器标签: "Invalid browser tab",
  无效的任务标签操作: "Invalid task tab action",
  未打开任务页: "No task page open",
  仅支持本地测试页面: "Local test pages only",
  未打开画布: "Canvas is not open",
  仅支持本地画布测试: "Local canvas tests only",
  未打开预览: "Preview is not open",
  请打开本地预览: "Open a local preview",
  无效的测试标签: "Invalid test tab",
  测试标签仅限本地模拟服务: "Test tabs are limited to the local simulator",
  网页导航失败: "Navigation failed",
  任务标签已关闭: "Task tab closed",
  "页面已变化，请核对新的地址": "Page changed. Check its new address.",
  浏览器已关闭: "Browser closed",
  模型目录格式无效: "Invalid model catalog format",
  "模型目录已更新，请重新刷新": "Model catalog changed. Refresh again.",
  "暂时无法更新模型目录，正在使用此连接上次读取的设置。":
    "Catalog unavailable. Using the most recent settings for this connection.",
  "文件改动较多，请在各轮执行记录中分别查看差异":
    "Too many changes. Review the diff for each turn separately.",
  "当前会话中没有该文件的有效改动，请刷新后重试":
    "No current changes for this file. Refresh and retry.",
  本次会话对该文件的改动已相互抵消:
    "Changes to this file cancelled each other out",
  读取客户端模型超时: "Reading client models timed out",
  "请先在模型中心配置 API 密钥": "Set an API key under Models first",
  读取模型目录超时: "Reading model catalog timed out",
  路径无效或项目已移动: "Invalid path or project moved",
  不处理链接或连接点: "Links and junctions are unsupported",
  文件不在项目目录内: "File outside the project directory",
  "只支持 96 KB 内的项目源文件": "Select source files up to 96 KB",
  新内容超过限制或包含二进制数据:
    "New content exceeds the limit or contains binary data",
  无效路径: "Invalid path",
  文件只读: "Read-only file",
  请选择具体项目目录: "Choose a specific project folder",
  请先保存项目: "Save the project first",
  先在项目中绑定本机目录: "Link a local directory to this project first",
  项目目录已变更: "Project folder changed",
  "每轮选择 1 至 4 个文件": "Select 1–4 files per turn",
  请输入相对路径: "Enter a relative path",
  "请选 UTF-8 文本文件": "Choose a UTF-8 text file",
  "本次打开的审阅过多，请重启应用后再试":
    "Too many reviews open. Restart the app and retry.",
  该次审阅已失效: "Review expired",
  缺少原始回复: "Original reply missing",
  仅能修改本轮所选文件: "Only the selected files can be edited",
  尚未应用: "Not applied",
  "已经写入，请勿重复操作": "Already written. Do not repeat.",
  修改内容为空: "No changes provided",
  未知操作: "Unknown action",
  "原始审阅已失效，请重新读取并检查文件":
    "Original review expired. Read and check the files again.",
  "已有登录请求，请稍候重试": "Sign-in already in progress. Try again shortly.",
  登录已取消: "Sign-in cancelled",
  "登录超时，请重试": "Sign-in timed out. Retry.",
  "授权已过期，请重新登录": "Authorization expired. Sign in again.",
  请选择本次授权返回的模型: "Choose a model returned by this authorization",
  测试版禁止保存授权凭据: "Saving credentials is disabled in this test build",
  "无法保存授权，请取消勾选记住凭据后重试":
    "Could not save authorization. Clear Remember credentials and retry.",
  所选服务与客户端不匹配: "Service does not match the client",
  请选择已授权的账号连接: "Choose an authorized account connection",
  检查账号超时: "Account check timed out",
  超过单文件导入上限或为链接: "File exceeds import limit or is a link",
  缺少消息: "Message missing",
  请选择旧工作区根目录: "Select the legacy workspace root",
  文件标识不一致: "File ID mismatch",
  资料不完整: "Incomplete reference",
  缺少标题: "Title missing",
  缺少正文: "Body missing",
  图片无效: "Invalid image",
  "请选择包含 Conversations 或 Library 的旧工作区根目录":
    "Choose a legacy workspace folder containing Conversations or Library",
  此窗口无权访问工作区: "This window cannot access the workspace",
  无效的外观设置: "Invalid appearance setting",
  "工作区尚未就绪，请切回已启动的 LeysenaAI。":
    "Workspace not ready. Switch back to the running LeysenaAI window.",
  未指定实际项目: "No project specified",
  模拟读取失败: "Simulated read failed",
  缺少测试会话: "Missing test chat",
  测试窗口不存在: "Test window unavailable",
  这一轮已结束: "Turn ended",
  请先导出此格式: "Export this format first",
  "原件过大，请先导出": "Original too large. Export it first.",
  不支持此格式: "Unsupported format",
  无法识别服务返回的图片格式: "Unrecognized image format returned by provider",
  "图片超过 20 MB": "Image exceeds 20 MB",
  "请为 Kimi 搜索填写 1 到 240 个字符的检索词，原问题和附件由主模型处理":
    "Enter 1–240 characters for Kimi search. The primary model handles the original question and attachments.",
  缺少搜索内容: "Missing search terms",
  无提示词: "Missing prompt",
  未知的远程工具: "Unknown remote tool",
  "工具回复未完成或已被服务拦截，正文仅供参考":
    "Tool reply incomplete or blocked. Treat the text as unverified.",
  工具没有返回正文: "Tool returned no text",
  "本轮未收到工具执行记录，以上是模型直接回答。":
    "No tool execution reported. This is a direct model reply.",
  "服务报告搜索失败或尚未完成，正文仅供参考":
    "Search failed or is unfinished. Text is unverified.",
  "服务报告代码执行失败或尚未完成，正文仅供参考":
    "Code execution failed or is unfinished. Text is unverified.",
  "未收到成功的联网搜索记录，无法确认已检索，正文仅供参考":
    "No successful search reported. Text is unverified.",
  "未收到成功的代码执行记录，无法确认已计算，正文仅供参考":
    "No successful code execution reported. Calculations are unverified.",
  混元图片生成和编辑都需要文字提示:
    "Hunyuan requires text prompts for both generation and editing",
  "Hy-Image 3.0 最多接收 3 张参考图和 8192 个字符":
    "Hy-Image 3.0 accepts up to 3 reference images and 8192 characters",
  "混元绘图请选择 hy-image-v3、hy-image-v3.5 或 hy-image-v3.5-preview":
    "Choose hy-image-v3, hy-image-v3.5 or hy-image-v3.5-preview for Hunyuan",
  "绘图需要提示词或参考图，文字附件不会发给绘图服务":
    "Enter a prompt or add a reference image. Text files will be excluded.",
  没有收到绘图记录: "No image generation reported",
  服务未成功完成图片生成: "Image generation did not succeed",
  "未收到成功的绘图工具记录，请确认模型支持图像生成":
    "No successful image tool result. Check model capabilities.",
  无效的图片文件编号: "Invalid image file ID",
  "图片已生成，下载中断，请核对服务记录后再决定是否重新生成":
    "Image created but download interrupted. Check provider history before generating again.",
  绘图工具未返回可用图片: "No usable image returned",
  "服务未完成图片生成，请检查提示词与模型限制":
    "Image generation incomplete. Check the prompt and model limits.",
  "没有收到图片，请检查所选图片模型":
    "No image received. Check the image model.",
  图片编码错误: "Image encoding error",
  已生成图片: "Image generated",
  "系统凭据库不可用，可选择仅本次使用密钥":
    "System credential store unavailable. Use a session-only key.",
  "请填写有效的 API 地址": "Enter a valid API address",
  "仅允许 HTTPS 地址或本机 HTTP 地址，不能带查询参数或账号":
    "Use HTTPS or local HTTP without a query string or embedded credentials",
  "请检查模型 ID": "Check the model ID",
  模型思考强度或速度选项无效: "Invalid reasoning or speed setting",
  请先更换关联定时任务的连接:
    "Change the linked schedules to another connection first",
  "账号连接的授权来源不可修改，请另建连接":
    "Create a new connection to change the sign-in provider",
  请先暂停使用此连接的定时计划: "Pause schedules using this connection first",
  "请新建连接以更改地址或协议，防止原密钥外发":
    "Create a new connection to change the address or protocol and protect the original key",
  修改模型前请暂停关联计划: "Pause linked schedules before changing the model",
  "请检查协议和模型 ID": "Check protocol and model ID",
  当前地址或协议不支持从环境变量读取密钥:
    "This address or protocol does not support environment keys",
  "请检查 API 密钥格式": "Check the API key format",
  "系统无法保存密钥，可取消勾选记住密钥":
    "Cannot save key. Uncheck Remember key to continue.",
  "此连接正在执行项目任务，请先停止或等待任务结束，再修改或移除连接":
    "A project task is using this connection. Wait or stop it before changing or removing the connection.",
  清除凭据失败: "Could not clear credentials",
  请在模型中心选择连接: "Choose a connection under Models",
  "无法读取密钥，请在模型中心重新填写":
    "Cannot read key. Enter it again under Models.",
  请重新添加客户端连接: "Add the client connection again",
  "请在模型中心重新添加 OpenRouter 账号连接":
    "Add the OpenRouter sign-in again under Models",
  "模型 ID 无效": "Invalid model ID",
  "官方客户端连接不支持 API 请求":
    "Client connections do not accept API requests",
  响应连接中断: "Response disconnected",
  "响应超过 32 MB": "Response exceeds 32 MB",
  流式数据编码错误: "Invalid stream encoding",
  响应编码错误: "Invalid response encoding",
  "模型未返回文本，请检查协议和模型":
    "No text returned. Check protocol and model.",
  "流式连接提前结束，已保留收到的部分":
    "Stream ended early. Partial reply retained.",
  模型返回错误或输出不完整: "Model error or incomplete output",
  回复达到输出限制: "Output limit reached",
  "模型返回的完整回复与流式内容不一致，已停止处理":
    "Final response differs from the stream. Processing stopped.",
  桌面自测只允许探测本机模拟服务:
    "Desktop tests can only probe local simulators",
  请填写代理地址和端口: "Enter proxy URL and port",
  "代理仅支持 HTTP、HTTPS 或 SOCKS5，请单独填写账号":
    "Use HTTP, HTTPS or SOCKS5. Provide account details separately.",
  "代理凭据不可用，请重新保存":
    "Proxy credentials unavailable. Save them again.",
  下载中断: "Download interrupted",
  返回内容超过大小限制: "Response exceeds size limit",
  链接格式错误: "Invalid link",
  仅支持标准端口的公开网页: "Only public pages on standard ports are supported",
  缺少域名: "Missing host",
  无法解析域名: "Could not resolve host",
  "不读取本机、保留地址或内网地址":
    "Local, reserved and intranet addresses cannot be read",
  无法访问公开链接: "Public link unavailable",
  "仅支持文本网页，请使用最终链接": "Use a final URL pointing to a text page",
  桌面自测的目录与用量查询仅允许本机模拟服务:
    "Desktop catalog and usage tests require a local simulator",
  此接口没有可读取的模型列表: "No readable model catalog at this endpoint",
  "服务未接受请求，请核对模型与权限":
    "Request rejected. Check model and permissions.",
  "仅支持当前服务内的相对路径，如 /api/balance":
    "Use a relative path on the same service, e.g. /api/balance",
  自定义连接请直接查询网关目录:
    "Check the gateway catalog directly for custom connections",
  "公开目录读取失败，请尝试查询连接或手动填写":
    "Public catalog unavailable. Query the connection or enter a model manually.",
  无法获取参考汇率: "Reference rate unavailable",
  缺少汇率记录: "No exchange rate record",
  参考汇率超出范围: "Reference rate outside allowed range",
  没有可提取的正文: "No text to extract",
  系统无法保存密码: "Cannot save password",
  旧版文件连接无效: "Invalid legacy file connection",
  请在模型中心的账号登录页检查会员连接:
    "Check the subscription under Models → Account sign-in",
  请先选择模型连接: "Select a model connection first",
  "请在模型中心检查客户端连接，该连接不支持 API 工具":
    "Check the client connection under Models. API tools are unavailable on this connection.",
  请重新选择模型连接: "Select a model connection again",
  "没有可用的 OpenAI API 密钥。可在模型中心选择 OpenAI 的「账号登录」。":
    "No OpenAI API key available. Use Account sign-in under OpenAI in Models.",
  连接测试: "Connection test",
  "请检查模型 ID 和输入长度": "Check model ID and input length",
  该服务请使用自定义余额查询:
    "Configure a custom balance query for this service",
  "没有找到数值，请核对余额字段路径":
    "No numeric value found. Check balance field path.",
  "语音需选择已保存的 OpenAI 官方 API 连接":
    "Select a saved, official OpenAI API connection for voice",
  语音握手失败: "Voice handshake failed",
  请恢复生成文件时使用的连接及原始服务地址:
    "Restore the original connection and service URL used to generate this file",
  无效的分析文件编号: "Invalid analysis file ID",
  文件已失效或网络错误: "File expired or network error",
  "该服务不能通过 OpenRouter 授权":
    "This provider cannot use OpenRouter sign-in",
  "无法读取 OpenRouter 目录": "OpenRouter catalog unavailable",
  "此账号没有匹配的文字模型，请更换服务商或检查 OpenRouter 权限":
    "No matching text models. Switch provider or check OpenRouter permissions.",
  "OpenRouter 授权已失效，请重新登录":
    "OpenRouter authorization expired. Sign in again.",
  无法启动本机授权回调: "Unable to start the local sign-in callback",
  读取回调端口失败: "Cannot read callback port",
  无法打开浏览器: "Could not open browser",
  未能接收浏览器授权: "Browser authorization not received",
  "OpenRouter 未返回有效的授权凭据":
    "OpenRouter did not return valid credentials",
  "工具决策未完整返回，请重试": "Incomplete tool decision. Retry.",
  "工具决策必须是一个单行 JSON 对象":
    "Tool decision must be one JSON object on a single line",
  "工具决策格式无效，未执行任何操作":
    "Invalid tool decision format. No action taken.",
  "工具决策票据无效或已过期，未执行任何操作":
    "Invalid or expired tool authorization. No action taken.",
  "工具决策类型不受支持，未执行任何操作":
    "Unsupported tool decision. No action taken.",
  每轮最多四份资料和四张图片: "Up to four references and four images per turn",
  请输入任务内容: "Enter task instructions",
  "正文与资料合计不能超过 128000 个字符":
    "Text and references combined must be within 128,000 characters",
  "图片格式应为 PNG 或 JPEG，每张不超过 3 MB":
    "Use PNG or JPEG images no larger than 3 MB each",
  临时资料来源无效: "Invalid temporary reference source",
  "项目编程请从项目对话发起，不能作为计划或文档改写执行":
    "Start coding in a project chat. Schedules and document edits cannot start coding tasks.",
  腾讯行情: "Tencent market data",
  "官方客户端账号仅接收文字和文字资料，不能执行计划或接收图片；绘图请单独绑定 API":
    "Official client sign-ins accept only text and text references. Schedules and image inputs are unsupported. Use a separate image API for drawing.",
  "该会话正在生成，请稍候":
    "A reply is being generated in this chat. Please wait.",
  会话已删除: "Chat deleted",
  "结果接收会话已删除，请重新绑定":
    "Destination chat deleted. Select another chat.",
  附件对话: "Chat with attachments",
  原始成果已失效: "Original artifact expired",
  计划已失效: "Schedule expired",
  缺少行情提示: "Missing market prompt",
  "模型未完整返回工具选择，本轮未执行操作":
    "Incomplete tool choice. No action taken.",
  缺少本轮文件任务: "Missing file task",
  附件列表已失效: "Attachment list expired",
  "模型没有确认所选文件的操作范围，本轮未修改文件":
    "The model did not confirm the selected file scope. No files changed.",
  计划不存在或无法创建运行记录:
    "Schedule unavailable or unable to create run history",
  "已有计划正在执行，请等待完成":
    "A schedule is already running. Wait for completion.",
  请编辑计划并重新确认模型和搜索服务:
    "Edit the schedule and confirm the model and search service",
  计划不存在: "Schedule not found",
  "接收会话正在生成，请稍后执行": "Destination chat busy. Try again later.",
  "计划引用资料格式无效，请重新编辑":
    "Invalid schedule references. Edit the schedule.",
  计划资料查询结果无效: "Invalid schedule reference result",
  "关联项目不存在，请重新编辑计划":
    "Linked project missing. Edit the schedule.",
  "模型已更改，请编辑并重新保存计划":
    "Model changed. Edit and save the schedule again.",
  "行情联网需要本次确认，请选择立即执行":
    "Market access requires approval. Choose Run now.",
  "联网操作需要本次批准，请选择立即执行":
    "Online actions require approval. Choose Run now.",
  "引用的资料已删除，请重新选择": "Reference deleted. Select again.",
  "计划运行记录已变更，无法保存失败状态":
    "Run history changed. Could not save failure status.",
  此任务需在原会话中重新核对: "Review this task in the original chat",
  "原消息的附件数量超限，请重新编辑，每轮最多四份资料和四张图片":
    "Too many original attachments. Edit to use up to four references and four images.",
  "会话项目或模型连接已变化，请回原会话核对后重新发送":
    "Project or model connection changed. Check the original chat before resending.",
  "会话或模型连接已变化，请核对后重新发送":
    "Chat or connection changed. Check before resending.",
  "会话、连接或项目设置已变化": "Chat, connection or project settings changed",
  "这一轮已结束或正在停止，输入已保留":
    "Turn stopped or ending. Input retained.",
  指定工具或工作流需要在本轮结束后单独确认发送:
    "Confirm the selected tool or workflow after this turn",
  "待发消息的附件无效，请重新选择":
    "Invalid queued attachments. Select them again.",
  "本轮已结束或无法排队，输入已保留，请在结束后发送":
    "Cannot queue this message. Input retained. Send it after this turn.",
  "待发消息已变化，请重新查看": "Queued message changed. Review again.",
  "待发顺序已变化，请重新查看": "Queue order changed. Review again.",
  缺少相邻消息: "Adjacent message missing",
  这条消息已经发送或移除: "Message already sent or removed",
  不支持的排队请求: "Unsupported queue request",
  缺少新的要求: "New instructions missing",
  "待发消息已变化，请重新打开编辑":
    "Queued message changed. Reopen the editor.",
  待发消息正文无效: "Invalid queued message text",
  "这条消息已变化，无法加入本轮": "Message changed. Cannot add to this turn.",
  请将指定文件或普通对话排到下一轮:
    "Queue selected files or ordinary chat for the next turn",
  "仅运行中的项目检查、预览或修改可以补充要求":
    "Only active project reviews, previews and edits can be steered",
  当前官方客户端连接只支持文字资料:
    "This official client accepts text references only",
  "本轮合计最多 4 份文字资料和 4 张图片，可以排到下一轮发送":
    "Up to four text references and four images per turn. Queue more for the next turn.",
  "本轮附件已失效，请核对后重新发送":
    "Attachments expired. Check and send again.",
  "正在登录，请在浏览器中完成授权": "Sign-in started. Finish in your browser.",
  "此连接由余额与会员管理，请在该面板重新登录":
    "Sign in again under Balance & plans",
  "Codex 未返回 ChatGPT 登录请求，请更新 Codex CLI":
    "No ChatGPT sign-in request from Codex. Update Codex CLI.",
  "ChatGPT 授权未完成，请重试": "ChatGPT sign-in incomplete. Retry.",
  "ChatGPT 账号与原连接不符，请在余额与会员中核对账号":
    "ChatGPT account differs from the original. Check Balance & plans.",
  "此账号暂时没有可用的 Codex 模型，请检查套餐或工作区权限":
    "No available Codex model. Check your plan or workspace permissions.",
  "登录超时，请重新登录 ChatGPT":
    "Sign-in timed out. Sign in to ChatGPT again.",
  "请先在模型中心使用 ChatGPT 登录": "Sign in with ChatGPT under Models first",
  "当前 ChatGPT 账号与绑定账号不符，请在余额与会员中核对":
    "ChatGPT account differs from the linked account. Check Balance & plans.",
  "账号已登录，但未找到可用的会员模型":
    "Signed in but no subscription model is available",
  "检查 ChatGPT 登录状态超时，请重试":
    "ChatGPT sign-in check timed out. Retry.",
  "Codex 返回的授权地址无效，请更新 Codex CLI":
    "Invalid authorization URL from Codex. Update Codex CLI.",
  "无法打开系统浏览器，请检查默认浏览器后重试":
    "System browser unavailable. Check the default browser and retry.",
  测试版禁止打开真实登录页面: "Live sign-in is disabled in the test build",
  "登录期间连接已变化，请重新选择":
    "Connection changed during sign-in. Select again.",
  "账号已改变，请重新核对": "Account changed. Review again.",
  额度来源配置无效: "Invalid allowance source",
  缺少行情地址: "Missing market data URL",
  仅支持地址中的沪深股票代码:
    "Only Shanghai and Shenzhen tickers in the URL are supported",
  "每轮最多 128 个代码": "Up to 128 tickers per turn",
  "休市日，跳过播报": "Market closed. Briefing skipped.",
  不在播报时段: "Outside briefing hours",
  没有通过时间和价格校验的当日报价:
    "No current quotes passed time and price checks",
  行情连接失败: "Market connection failed",
  "名称长度为 1 至 120 个字符": "Enter a name with 1–120 characters",
  "文件夹名称需要 1 至 100 个字符，不能包含控制字符":
    "Use 1–100 characters without control characters for folder names",
  不支持的字段类型: "Unsupported field type",
  "请重新选择计划引用的资料，最多可引用 4 份":
    "Select up to four references for the schedule",
  "引用资料已删除或重复，请重新选择":
    "Deleted or duplicate references. Select again.",
  "请检查计划的执行时间、周期和间隔":
    "Check the schedule time, repeat and interval",
  请先编辑计划并确认模型和服务:
    "Edit this schedule and confirm the model and service first",
  请重新编辑计划的任务要求: "Revise the schedule instructions",
  请重新绑定计划的模型和服务: "Relink the model and service for this schedule",
  请检查执行间隔: "Check the interval",
  "会话或目标项目、分组已不存在，请刷新后重试":
    "Chat, project or group no longer exists. Refresh and retry.",
  "目标项目或附加分组无效，请重新选择":
    "Invalid project or extra group. Select again.",
  设置无效: "Invalid setting",
  请选择运行记录: "Select a run",
  该记录已变化或仍在运行: "Run changed or still active",
  原件大小无效: "Invalid original size",
  原件格式无效: "Invalid original format",
  文件大小无效: "Invalid file size",
  请指定文件: "Choose a file",
  分析文件已变化: "Analysis file changed",
  "该格式请使用批量 ZIP 导出": "Use batch ZIP export for this format",
  未知的文件夹操作: "Unknown folder action",
  "文件夹已移除，请刷新后重试": "Folder removed. Refresh and retry.",
  已有同名文件夹: "Folder name already in use",
  请选择成果: "Choose an artifact",
  无效记录: "Invalid record",
  请选择计划: "Choose a schedule",
  目标会话不存在: "Destination chat not found",
  无效计划: "Invalid schedule",
  "计划名称或接收会话已变更，请重新打开后核对":
    "Schedule name or destination changed. Reopen and review.",
  计划已删除或不属于此会话: "Schedule deleted or linked to another chat",
  "单次计划已过期，请先重新设置时间":
    "One-time schedule expired. Set a new time first.",
  搜索内容过长: "Search terms too long",
  "会话不存在，请刷新后重试": "Chat missing. Refresh and retry.",
  "会话或连接已变化，请刷新后重试":
    "Chat or connection changed. Refresh and retry.",
  "项目指令最多 4000 字": "Project instructions are limited to 4000 characters",
  请检查代码内容和大小: "Check code and size",
  内容不能为空: "Content cannot be blank",
  "请提供 1 至 96000 字的正文": "Enter 1–96,000 characters",
  请检查计划的任务要求: "Check the schedule instructions",
  "计划已删除，请关闭编辑器": "Schedule deleted. Close the editor.",
  请检查计划的启用状态: "Check whether the schedule is enabled",
  请重新选择定时任务的模型和工具连接:
    "Choose the model and tool connections again",
  "官方客户端连接使用当前登录账号，不支持后台定时任务":
    "Client connections rely on the active sign-in and cannot run background schedules",
  "搜索连接已变更，请刷新计划后重新确认":
    "Search connection changed. Refresh the schedule and confirm again.",
  "请检查计划的模型 ID": "Check the schedule model ID",
  "请检查计划的搜索模型 ID": "Check the search model ID",
  请核对计划的启用状态: "Verify the schedule status",
  请核对最新运行记录: "Review the latest run",
  请核对计划的执行时间: "Check the scheduled time",
  "计划状态、执行时间或最新记录已变化，请刷新后重试":
    "Status, time or run history changed. Refresh and retry.",
  未知的工作区操作: "Unknown workspace action",
  "操作未完成，请检查记录是否存在、是否仍在运行或需要重新设置时间":
    "Could not complete the action. Check whether the item exists, is running or needs a new time.",
  工具服务设置无效: "Invalid tool service setting",
  "子智能体并发数应为正整数，自动模式使用 0":
    "Set a positive subagent limit or use 0 for Auto",
  无效的操作权限: "Invalid permission setting",
  请检查引用资料数量: "Check the number of references",
  项目尚未绑定本机目录: "No local folder linked to this project",
  "当前 Git 元数据目录不在受支持的项目边界内":
    "Git metadata outside the supported project boundary",
  "未找到可用的 Git 程序": "Git executable unavailable",
  "Git 对象编号格式无效": "Invalid Git object ID",
  "Git 状态数据不完整": "Incomplete Git status",
  "无法识别 Git 文件状态": "Unknown Git file status",
  "Git 文件状态不完整": "Incomplete Git file status",
  "Git 重命名记录不完整": "Incomplete Git rename record",
  "Git 文件状态格式无效": "Invalid Git file status format",
  "未能确定当前 Git 分支": "Cannot determine current Git branch",
  "无法读取 Git 输出": "Cannot read Git output",
  "读取 Git 更改失败，请刷新后重试":
    "Could not read Git changes. Refresh and retry.",
  "项目使用外部 Git 过滤器，已跳过自动状态查询":
    "External Git filters detected. Automatic status check skipped.",
  "无法检查 Git 仓库配置": "Cannot inspect Git configuration",
  路径不是普通项目文件: "Expected a regular project file",
  "该文件不在当前更改列表中，请刷新后重试":
    "File no longer in the changes list. Refresh and retry.",
  "原文件超过 512 KiB 或包含二进制数据，无法预览":
    "Cannot preview original. It exceeds 512 KiB or contains binary data.",
  "原文件不是 UTF-8 文本": "Original is not UTF-8 text",
  "文件已变化，请刷新后重试": "File changed. Refresh and retry.",
  "当前项目没有可用的 Git 仓库": "No available Git repository for this project",
  "Git 状态查询超时": "Git status timed out",
  临时测试目录未就绪: "Test directory not ready",
  无法初始化临时测试仓库: "Cannot initialize temporary test repository",
  请选择是否自动清理: "Choose whether to clean up automatically",
  任务清理设置无效: "Invalid task cleanup settings",
  请选择任务: "Select a task",
  任务时间无效: "Invalid task time",
  定时任务编号无效: "Invalid schedule ID",
  置顶设置无效: "Invalid pin setting",
  "任务已变化或已清理，请刷新后重试":
    "Task changed or removed. Refresh and retry.",
  "清理规则已变化，请重新查看并确认":
    "Cleanup rules changed. Review and confirm.",
  未知的任务管理操作: "Unknown task action",
  "会员仅支持当前连接单独搜索，协作工具请指定 API 连接":
    "A subscription supports standalone search on the current connection only. Link an API for combined tools.",
  "客户端账号不能直接提供远程工具，请在工具与权限中另选 API 连接":
    "Client accounts cannot provide remote tools directly. Assign a separate API under Tools & permissions.",
  "此连接没有直接绘图接口，请在工具与权限中绑定绘图 API":
    "No direct image endpoint. Link an image API under Tools & permissions.",
  暂时没有可读取的公开版本: "No public release available",
  "无法连接 GitHub，请稍后再试": "Cannot connect to GitHub. Retry later.",
  "更新信息不完整，未运行安装包":
    "Incomplete update information. Installer not started.",
  "文件大小或 SHA-256 校验不通过，请重新下载":
    "Size or SHA-256 mismatch. Download again.",
  当前平台暂无自动更新安装包: "Automatic updates unavailable on this platform",
  新版本暂无适用于本机的安装包:
    "No installer available for this system in the latest release",
  "GitHub 暂时限制了更新检查，请稍后再试":
    "GitHub temporarily limited update checks. Retry later.",
  "无法标记下载来源，请改用浏览器下载":
    "Cannot mark the download source. Use a browser to download.",
  已在检查或下载更新: "Update check or download already in progress",
  请先检查更新: "Check for updates first",
  "更新版本已变化，请重新检查": "Version changed. Check again.",
  请确认安装更新: "Confirm installation",
  请先下载更新: "Download the update first",
  请等待任务完成后再安装: "Wait for active tasks before installing",
  "5 小时限额": "5-hour limit",
  每周限额: "Weekly limit",
  每日限额: "Daily limit",
  "当前登录账号与此连接绑定的账号不一致，请在设置中重新连接。":
    "The current account differs from this connection. Reconnect under Settings.",
  "API 优先": "API first",
  "连接配置已变更，请重新打开用量卡片。":
    "Connection changed. Reopen the usage panel.",
  无效的任务目录: "Invalid task folder",
  文件路径过长或层级过深: "File path too long or too deeply nested",
  仅允许任务目录内的普通相对路径:
    "Use a regular relative path within the task folder",
  "导出文件名不是 UTF-8": "Export file name is not UTF-8",
  "不能访问链接、连接点或特殊文件":
    "Cannot access links, junctions or special files",
  不支持该导出文件类型: "Unsupported export format",
  "请指定 128 MiB 以内的导出文件": "Choose an export up to 128 MiB",
  "请用 ZIP 导出网页源码和相关资源": "Use ZIP for page sources and assets",
  "导出目录超过 4096 项，请选择具体子目录":
    "More than 4096 entries. Choose a subfolder.",
  "导出文件超过单文件 64 MiB 或合计 256 MiB 限制":
    "Exports allow up to 64 MiB per file and 256 MiB total",
  "请选择 HTML 文件或目录": "Select an HTML file or folder",
  "请指定已下载的 ZIP 文件": "Select a downloaded ZIP file",
  "压缩包条目过多、重名或数据重叠":
    "Too many entries, duplicate names or overlapping archive data",
  "压缩包包含链接、特殊文件、重名或加密条目":
    "Archive contains links, special files, duplicates or encrypted entries",
  "解压后的文件和目录超过 4096 项":
    "More than 4096 files and directories after extraction",
  压缩包目录条目包含数据: "Archive directory entry contains file data",
  "压缩包含非网页资源或嵌套 ZIP":
    "Archive contains non-web assets or nested ZIP files",
  压缩包展开后过大或压缩比异常:
    "Archive expands too much or has an unusual compression ratio",
  "ZIP 文件长度与声明不符": "ZIP file size does not match the declared size",
  "ZIP 中没有文件": "ZIP contains no files",
  "HTML 超过 8 MiB 或含二进制数据":
    "HTML exceeds 8 MiB or contains binary data",
  "HTML 不是有效的 UTF-8 文本": "Invalid UTF-8 HTML",
  "HTML 标签过多": "Too many HTML tags",
  "未找到 HTML 页面标记": "No HTML page markers found",
  没有可用的导出文件名: "No available export file name",
  "目录中没有 HTML 页面": "No HTML pages found in this folder",
  没有可打包的网页文件: "No web files to package",
  "文件大小发生变化，请重新打包": "File size changed. Package again.",
  文件在打包时发生变化: "File changed during packaging",
  "ZIP 超过 128 MiB，请分目录打包":
    "ZIP exceeds 128 MiB. Package subfolders separately.",
  "请选择目录，使用 . 表示本次任务根目录":
    "Choose a directory. Use . for this task’s root.",
  未知的导出操作: "Unknown export action",
  "内容超过单文件预览限制，请保存网页源码包":
    "Single-file preview limit exceeded. Save the web source archive.",
  "仅支持预览 HTML 页面": "Only HTML pages can be previewed",
  页面目录不可用: "Page directory unavailable",
  "单文件预览支持 1 至 64 页，请保存网页源码包":
    "Single-file preview supports 1–64 pages. Save the source archive.",
  "HTML 需要使用 UTF-8 编码": "HTML must be UTF-8",
  缺少页面名称: "Missing page name",
  "需要多页设计和可用的参考画布 HTML":
    "Select a multi-page design and a compatible reference canvas HTML file",
  参考样式过大: "Reference styles too large",
  缺少应用数据目录: "Missing app data directory",
  "该项目已有另一套布局，未覆盖原有设置":
    "Another layout is saved for this project. Previous settings preserved.",
  "画布文件已存在或无法写入，未覆盖任何文件":
    "Canvas already exists or cannot be written. No files overwritten.",
  "已保存画布，无法保存参考布局":
    "Canvas saved but reference layout could not be saved",
  "预览文件过大，请使用网页源码包":
    "Preview too large. Use the web source archive.",
  离线预览目录无效: "Invalid offline preview folder",
  离线预览文件已损坏: "Damaged offline preview",
  画布布局无效: "Invalid canvas layout",
  画布布局与页面不匹配: "Canvas layout does not match the pages",
  "仅支持 UTF-8 网页": "Only UTF-8 pages are supported",
  画布数据缺失: "Canvas data missing",
  "请选择 8 MiB 以内的 HTML 文件": "Choose an HTML file up to 8 MiB",
  "参考画布格式或尺寸无效，未改变现有布局":
    "Invalid reference canvas format or size. Current layout unchanged.",
  "无法唯一匹配全部页面和参考图，未套用该布局":
    "Could not uniquely match all pages and references. Layout not applied.",
  "页面或资源与参考布局不一致，已保留原始源码":
    "Pages or resources do not match the reference layout. Original sources kept.",
  会话数据库未就绪: "Chat database not ready",
  工作目录不可用: "Working directory unavailable",
  导出目录已变化: "Export folder changed",
  网页任务目录与会话不匹配: "Web task folder does not match this chat",
  请选择网页目录页: "Select a web index page",
  文件没有扩展名: "File has no extension",
  文件名无效: "Invalid file name",
  另存时请保留原始文件类型: "Keep the original file type when saving",
  请选择保存位置: "Choose a destination",
  "无法保存，请确认文件名未被占用且目录可写":
    "Cannot save. Check the file name and folder permissions.",
  "请提供单个有效的 Stitch 项目链接":
    "Enter a single valid Stitch project link",
  "已停止 Chrome 导出。已交给 Chrome 的下载可能仍会在浏览器中完成":
    "Chrome export stopped. A download already handed to Chrome may still finish.",
  "Stitch 已有选中项，无法确认范围。请在 Chrome 里按 Esc 清除选择后重试，未导出部分页面":
    "Stitch already has a selection. Press Esc in Chrome to clear it and retry. No partial export was made.",
  "当前仅 Windows 桌面版支持已登录的 Chrome 导出":
    "Export via signed-in Chrome is currently available only on Windows",
  "另一个 Chrome 导出正在进行，请等待完成":
    "Another Chrome export is in progress. Wait for it to finish.",
  "自动回归测试不会操作真实 Chrome":
    "Automated tests do not operate your Chrome session",
  "Stitch 已全选并提交 ZIP，等待 Chrome 完成本次新下载":
    "All Stitch pages selected. Waiting for Chrome to finish the new ZIP download.",
  "Chrome 导出未完成": "Chrome export incomplete",
  "请先打开已登录 Stitch 的 Google Chrome，保留原来的浏览器窗口再重试":
    "Open Chrome with Stitch signed in. Keep the original window open and retry.",
  "Chrome 暂时没有提供可操作的项目页面，请在原窗口显示该 Stitch 标签后重试":
    "Bring the Stitch project tab to the front of the original Chrome window and retry.",
  "未找到 Stitch 官方导出面板。请确认项目已加载且当前账号可导出":
    "Export panel not found. Check project loading and export permissions.",
  "Stitch 导出控件已变化或未就绪，已停止操作":
    "Stitch controls changed or were unavailable. Stopped.",
  "有多个 Stitch 标签，请先在 Chrome 中选中目标项目":
    "Multiple Stitch tabs. Select the target project in Chrome first.",
  "实测仅复用已有的 Chrome 项目标签，本次没有新建标签":
    "This test reuses an existing Chrome project tab only. No new tab opened.",
  "请在需要使用的 Chrome 窗口中选中该 Stitch 项目，避免使用错误的账号":
    "Select the Stitch project in the intended Chrome window to avoid using the wrong account",
  "请先打开已登录的 Google Chrome": "Open signed-in Google Chrome first",
  "有多个不同版本的 Chrome 正在运行，无法确定目标浏览器":
    "Multiple Chrome versions running. Cannot determine the target browser.",
  "无法确认 Stitch 已全选且使用 ZIP 格式，未下载任何文件":
    "Could not verify Select all and ZIP. Nothing downloaded.",
  "无法检查 Chrome 下载目录，请确认该目录存在且可访问":
    "Check that the Chrome download folder exists and is accessible",
  "新下载的文件不是可验证的 Stitch 网页包，已保留原文件":
    "New download is not a verifiable Stitch web package. File retained.",
  "同时出现多个新 Stitch 下载，为避免混用，本次未导入任何文件":
    "Multiple new Stitch downloads found. Nothing imported to prevent mixing them.",
  "请通过“Chrome 下载目录”选择 Chrome 实际使用的本机下载文件夹":
    "Choose the actual local download folder under Chrome download folder",
  "无法读取 Chrome 下载目录设置，请重新选择文件夹":
    "Cannot read Chrome download settings. Select the folder again.",
  测试版不选择个人目录: "This test build does not choose personal folders",
  "请选择 100 MiB 以内、未加密的原生网页 ZIP 文件":
    "Select an unencrypted web ZIP up to 100 MiB",
  已停止导入网页: "Web import stopped",
  "该消息正在导出，请等待完成或先停止":
    "Export in progress. Wait or stop the existing export.",
  正在准备导出: "Preparing export",
  "请选择本地网页或 ZIP 文件": "Select a local page or ZIP",
  不支持链接文件: "File links are unsupported",
  无效的文件名: "Invalid file name",
  "请选择 HTML 或 ZIP 文件": "Select an HTML or ZIP file",
  "ZIP 中没有 HTML 页面，原文件已保留":
    "No HTML pages in the ZIP. Original retained.",
  网页任务目录已变化: "Web task folder changed",
  "正在连接 Chrome": "Connecting to Chrome",
  "正在连接 Stitch 并读取页面清单":
    "Connecting to Stitch and reading the page list",
  "Stitch 导出超时，未保存不完整的包":
    "Stitch export timed out. No incomplete package saved.",
  "正在本机检查并解压 ZIP": "Checking and extracting ZIP locally",
  正在隔离环境中加载并验证页面: "Loading and verifying pages in isolation",
  正在生成页面目录并打包源码: "Generating the page index and packaging sources",
  导入目录不可用: "Import folder unavailable",
  "该次预览已结束，文件仍在系统下载目录中":
    "Preview ended. File still in the system download folder.",
  "快捷导出仅接受 Stitch 项目编号":
    "Quick export accepts only a Stitch project ID",
  下载目录已变化: "Download folder changed",
  无效的文件夹名称: "Invalid folder name",
  页面目录无效: "Invalid page directory",
  正在生成单文件离线总览: "Creating a single-file offline overview",
  "Chrome 导出不能同时使用密钥或本地文件":
    "Chrome export cannot use a key or local file at the same time",
  "网页任务已结束，未保存本次导出": "Web task ended. Export not saved.",
  请先完成或停止当前任务: "Finish or stop the current task first",
  "未能识别 Stitch 返回的项目数据，请改用网站原生 ZIP":
    "Unrecognized Stitch response. Use the site’s ZIP export.",
  "连接 Stitch 失败，请检查连接和代理设置":
    "Cannot connect to Stitch. Check connection and proxy settings.",
  "项目没有可读取的 HTML 页面，请检查项目权限或改用网站原生 ZIP":
    "No readable HTML pages. Check project access or use the site’s ZIP export.",
  "此项目超出单次导出范围，请在网站分批导出 ZIP":
    "Project too large for one export. Download ZIPs in batches from the site.",
  "已停止 Stitch 导出": "Stitch export stopped",
  "仅支持本轮用户提供的单个 Stitch 项目":
    "Only one Stitch project supplied by the user in this turn is allowed",
  "请在密钥框输入有效的 Stitch API Key":
    "Enter a valid Stitch API key in the key field",
  桌面测试仅可使用模拟密钥: "Desktop tests accept only simulated keys",
  "无效的 Stitch 密钥": "Invalid Stitch key",
  "Stitch 拒绝了读取请求，请核对项目访问权限和密钥":
    "Stitch rejected the request. Check project access and key.",
  "Stitch 拒绝访问，请核对密钥及该项目权限":
    "Stitch denied access. Check the key and project permissions.",
  "Stitch 当前请求过多，请稍后再试":
    "Too many Stitch requests. Try again later.",
  "Stitch 读取失败，未跟随重定向，请检查服务状态或改用 ZIP":
    "Stitch read failed. Redirects were not followed. Check service status or use a ZIP.",
  "Stitch 接口版本不兼容，请改用网站原生 ZIP":
    "Incompatible Stitch API version. Use the site’s ZIP export.",
  "当前 Stitch 连接未提供文件读取工具，请改用原生 ZIP":
    "This Stitch connection cannot read files. Use the site’s ZIP export.",
  无法启动页面检查: "Could not start page checks",
  页面检查已中断: "Page check interrupted",
  无法读取页面检查结果: "Could not read page check results",
  验证区域尚未就绪: "Verification area not ready",
  无法创建隔离的页面验证区域: "Cannot create isolated verification area",
  无法初始化页面验证区域: "Cannot initialize verification area",
  已停止页面验证: "Page verification stopped",
  页面验证区域加载超时: "Verification area load timed out",
  "无法在设置中打开官网，可在系统浏览器查看后粘贴额度文字":
    "Cannot open the website in settings. Check in your browser and paste allowance text.",
  暂时无法读取当前页: "Current page unavailable",
  "读取超时，请稍后重试": "Read timed out. Retry later.",
  用量页已关闭: "Usage page closed",
  "未找到可读的官网额度，请等待用量卡片显示，或手动粘贴":
    "No allowance found. Wait for the usage panel or paste the text.",
  请先打开官网用量页: "Open the official usage page first",
  请先登录并回到官网用量页: "Sign in and return to the official usage page",
  "网页已切换，请重新读取": "Page changed. Read again.",
  无效的网页操作: "Invalid web action",
  仅支持普通项目文件: "Only regular project files are supported",
  当前平台无法验证文件硬链接: "Cannot verify hard links on this platform",
  不处理具有多个硬链接的项目文件:
    "Files with multiple hard links are unsupported",
  不处理符号链接或连接点: "Symbolic links and junctions are unsupported",
  项目路径不能经过符号链接或连接点:
    "Project paths cannot pass through links or junctions",
  项目目录不存在: "Project folder missing",
  "路径无效，或属于凭据、链接、依赖及构建目录":
    "Path is invalid or points to credentials, links, dependencies or build output",
  "不处理符号链接、连接点或项目外文件":
    "Links, junctions and files outside the project are unsupported",
  "文件实际路径属于凭据、依赖或构建目录":
    "Resolved path points to credentials, dependencies or build output",
  "仅支持 512 KiB 内的 UTF-8 项目文件":
    "Only UTF-8 project files up to 512 KiB are supported",
  文件过大或包含二进制数据: "File too large or contains binary data",
  "文件不是 UTF-8 文本": "File is not UTF-8 text",
  "文件内容超过 512 KiB 或包含二进制数据":
    "Contents exceed 512 KiB or contain binary data",
  请选择项目内目录: "Choose a folder within the project",
  扫描期间项目目录发生变化: "Project folder changed during scan",
  文件不存在: "File missing",
  "请输入不超过 4096 字节的搜索文本": "Enter up to 4096 bytes of search text",
  未知项目读取工具: "Unknown project read tool",
  "文件尚未完整读取，请分段 read_file 读完后再覆盖、删除或移动；局部修改可用 replace_text":
    "Read the whole file in parts with read_file before overwriting, deleting or moving. Use replace_text for partial edits.",
  缺少文件内容: "Missing file contents",
  替换内容不能为空: "Text to replace cannot be blank",
  缺少替换后的内容: "Missing replacement text",
  "待替换文本必须在文件中恰好出现一次，请扩大上下文":
    "Text to replace must appear exactly once. Provide more surrounding text.",
  "待替换文本尚未完整读取，请先 read_file 读取对应片段":
    "Read the full target text with read_file first",
  目标文件已存在或与原路径相同:
    "Destination already exists or equals the original path",
  未知项目修改工具: "Unknown project edit tool",
  父目录已变化: "Parent directory changed",
  文件路径无效: "Invalid path",
  文件在写入前发生变化: "File changed before writing",
  "每次修改需包含 1 至 64 个文件": "Select 1–64 files per change",
  无法取得终端进程句柄: "Cannot obtain terminal process handle",
  终端进程已退出: "Terminal process exited",
  终端工作目录不存在: "Terminal working directory missing",
  "请输入不超过 32 KiB 的终端命令": "Enter a command up to 32 KiB",
  无法读取终端输出: "Cannot read terminal output",
  无法读取终端错误输出: "Cannot read terminal error output",
  无法启动终端命令: "Cannot start terminal command",
  "未找到官方 Codex CLI，请安装后重试":
    "Codex CLI not found. Install it and retry.",
  "无法启动 Codex CLI，请检查程序的运行权限":
    "Cannot start Codex CLI. Check run permissions.",
  "Codex CLI 启动失败，请检查安装是否完整后重试":
    "Codex CLI failed to start. Check your installation.",
  "已收到新的补充要求，此操作未执行。":
    "New instructions received. Action skipped.",
  "（已停止）": "(Stopped)",
  "（未成功）": "(Failed)",
  "（未批准）": "(Denied)",
  请求限额: "Request limit",
  "Token 限额": "Token limit",
  "项目 Token 限额": "Project token limit",
  "输入 Token 限额": "Input token limit",
  "输出 Token 限额": "Output token limit",
  "快速输入 Token 限额": "Fast input token limit",
  "快速输出 Token 限额": "Fast output token limit",
  "该地址已响应探测。": "The endpoint responded.",
  "服务要求跳转；测试未跟随跳转，请核对服务地址。":
    "Redirect requested and not followed. Check the address.",
  "该地址要求鉴权；此次探测不携带 API 密钥，不能据此判断密钥是否有效。":
    "Authentication required. This request carries no API key and cannot validate it.",
  "服务拒绝访问，请核对网络出口及服务限制。":
    "Access denied. Check network and provider restrictions.",
  "该地址没有此资源，请核对服务地址；这不等于模型接口不可用。":
    "No resource at this address. Check the base URL. Model endpoints may still work.",
  "该地址不接受 HEAD 探测；这不等于模型接口不可用。":
    "This address does not accept HEAD. Model endpoints may still work.",
  "代理要求认证，请核对代理用户名和密码。":
    "Proxy authentication required. Check proxy username and password.",
  "请求路由不匹配，请核对代理、网络出口及服务地址；本次探测未成功。":
    "Route mismatch. Check proxy, network and service URL.",
  "服务限制了请求频率或额度，请稍后再试；本次探测无法区分具体原因。":
    "Rate or allowance limit. Retry later.",
  "服务端或网关返回错误，请稍后再试或核对网络出口。":
    "Server or gateway error. Retry or check the network.",
  "服务没有接受此次探测，请核对服务地址及网络设置。":
    "Request refused. Check address and network settings.",
  "连接测试超时，请核对网络和代理设置":
    "Connection timed out. Check network and proxy settings.",
  "无法建立连接，请核对服务地址、代理及网络出口":
    "Cannot connect. Check service URL, proxy and network.",
  "网络请求失败，请核对代理和连接设置":
    "Request failed. Check network and proxy settings.",
  "绘图服务未在等待时间内返回完整结果，任务可能仍在执行并计费，请先核对服务记录再重试":
    "No complete image result yet. The request may still be running and incurring charges. Check provider history before retrying.",
  "请求失败，请检查网络和服务地址":
    "Request failed. Check network and service URL.",
  "服务未返回 JSON": "Expected JSON from the service",
  已手动停止: "Stopped manually",
  已改为优先发送新要求: "Prioritized new instructions",
  上一轮保存异常: "Previous turn could not be saved",
  本轮结束前未能加入补充要求: "Could not steer before this turn ended",
  上一轮已停止: "Previous turn stopped",
  上一轮未完成: "Previous turn incomplete",
  未能启动下一轮: "Could not start the next turn",
  "ChatGPT 订阅": "ChatGPT subscription",
  本地服务: "Local service",
  "API 服务": "API service",
  服务限额: "Service limit",
  主要限额: "Primary limit",
  次要限额: "Secondary limit",
  密钥剩余额度: "Key allowance remaining",
  账户余额: "Account balance",
  "已到重置时间，请重新读取。": "Reset time reached. Read again.",
  "服务尚未提供可读取的额度或余额；可在设置中配置余额查询。":
    "No readable allowance or balance. Configure a balance query in Settings.",
  "此连接优先使用 API；会员备用额度在余额与会员设置中单独查看。":
    "This connection uses the API first. Check the backup allowance under Balance & plans.",
  "此连接尚未绑定可核对的账号，请在设置中重新连接。":
    "No verifiable account linked. Reconnect in Settings.",
  "暂时无法读取订阅额度，请检查当前连接的登录状态和官方客户端。":
    "Cannot read your allowance. Check the official client and sign-in status.",
  "该客户端尚未向应用提供额度查询，余额与套餐请在官方客户端查看。":
    "Check the balance and plan in the official client. This client does not share quotas with the app.",
  "暂时无法读取服务商套餐或密钥额度。":
    "Provider plan or key allowance unavailable.",
  "余额返回值或换算设置无效，请在设置中核对。":
    "Check balance result and conversion settings.",
  "暂时无法读取账户余额，请在设置中核对查询配置。":
    "Cannot read the balance. Check the query in Settings.",
  "本地服务未提供账户额度；下方用量仅统计本应用记录。":
    "No local service allowance. Totals include only this app’s usage.",
  "API 限流来自最近一次请求，不代表订阅额度或账户余额。":
    "API limits reflect the latest request. They are separate from subscription allowance and balance.",
  备份恢复后需手动确认: "Manual confirmation required after restore",
};
export function feedback(value: string): string {
  if (language() !== "en" || !value) return value;
  if (Object.hasOwn(messages, value)) return messages[value];
  const minutes = /^(\d+) 分钟限额$/.exec(value);
  if (minutes) return minutes[1] + " minute limit";
  const status =
    /^HTTP (\d{3})：(.*) 此结果仅表示收到 HTTP 响应，未验证模型授权或生成。$/.exec(
      value,
    );
  if (status && Object.hasOwn(messages, status[2]))
    return (
      "HTTP " +
      status[1] +
      " · " +
      messages[status[2]] +
      " Authorization and generation were not tested."
    );
  return value;
}
