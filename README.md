# LeysenaAI

LeysenaAI 是一个用 C# 和 WPF 构建的 Windows 桌面办公助手。工作台支持多模型切换、流式多轮对话、资料库和定时任务。

## 在 Windows 上运行

在 Windows 上安装 .NET 11 SDK，从项目根目录运行。

```powershell
dotnet run --project .\LeysenaAI\LeysenaAI.csproj
```

也可以在 Rider 或 Visual Studio 中打开 `LeysenaAI.slnx`，启动 `LeysenaAI` 项目。

退出已运行的 LeysenaAI 后，在项目根目录运行 `.\Publish-LeysenaAI.ps1`。每次发布都会更新 `%LOCALAPPDATA%\LeysenaAI-builds\appearance\LeysenaAI.exe`。

## 在 macOS 上构建

在 macOS 上安装 .NET 11 SDK，从项目根目录编译 Windows 版。

```sh
dotnet build LeysenaAI.slnx
```

如需生成可复制到 x64 Windows 的发布目录，请运行以下命令。

```sh
dotnet publish LeysenaAI/LeysenaAI.csproj -c Release -r win-x64 --self-contained false
```

将 `LeysenaAI/bin/Release/net11.0-windows/win-x64/publish/` 整个目录复制到装有 .NET 11 桌面运行时的 Windows 电脑，再启动 `LeysenaAI.exe`。如果目标是 ARM64 版 Windows，请将命令中的 `win-x64` 换成 `win-arm64`。WPF 桌面界面需要在 Windows 上运行。

## 体验第一项任务

1. 在 **模型中心**添加模型后，选择 **整理会议纪要**、**提炼资料摘要**或**起草工作周报**。
2. 粘贴素材，选择 **添加文件**，或使用 **填入示例**。附件支持 Word（.docx）、PDF、TXT、Markdown 和 CSV。每轮最多添加四份资料，正文与附件合计最多 128,000 个字符。
3. 发送任务，在会话中查看执行进度和文档。可以在 **任务记录** 按状态筛选，或在 **成果库** 预览、导出 Word 或 Markdown、返回原会话。侧栏支持搜索会话标题和消息正文。

在对话输入框按 **Ctrl+V** 可粘贴截图，发送前可以预览或移除。每轮最多附上四张截图，请选择支持图片输入的模型。

## 资料库

在 **资料库** 导入文档后，可以按标题或正文搜索、预览和重命名。对话输入框中的 **＋ → 引用资料库** 支持搜索、预览和勾选多份资料。成果库和对话中的任务文档可以直接 **存入资料库**。

Word 提取正文与表格文字，PDF 提取带页码的文本层，纯扫描 PDF 需要先做文字识别。Word 和 PDF 单份最大 32 MB，提取的文本最多 96,000 个字符。TXT、Markdown 和 CSV 单份最大 96 KB。

提取的文本保存在当前工作区。向模型发送请求时，已引用的文本会随请求一起发出。已经发送的会话保留发送时引用的内容。

## 项目

点侧栏 **项目** 旁的 **＋** 创建项目。可设置项目指令、添加共享资料，并从项目内开始聊天。已有会话可通过侧栏会话菜单的 **移动到项目** 调整归属，移出后回到独立会话列表。

项目对话会沿用项目指令，并参考与当前请求相关的项目资料。开启 **参考同项目的近期对话** 后，模型也会收到同项目最近问答的摘录。项目绑定本地代码目录后，可从项目页直接打开代码工作区。

## 代码工作区

项目绑定本地目录后，在项目对话里直接描述要改的代码。应用会从目录定位相关源文件，交给当前模型处理并写回修改。每轮最多读取四个 UTF-8 源文件，也可打开右上角的 **代码工作区** 手动勾选。

输入「先看差异」可以预览，输入「只分析代码」可以阅读和分析源码。回复下方的 **查看改动** 可逐个查看差异，在当前应用会话里撤销已写回的文件。文件在生成期间发生变更时，应用会提示冲突。同一对话的后续修改会读取文件的当前内容。

## 定时任务

1. 打开 **定时任务 → 新建**，填写指令，选择执行模型、文档类型与引用资料。
2. 设置本机日期与时间，选择单次、每天、工作日（周一至周五）、每周或按分钟间隔。在卡片上启停计划，或者打开卡片菜单立即执行。**批量管理**可以一次启停或移除多项任务。
3. 在 **运行记录**按任务和状态筛选，查看触发时间、耗时和生成的会话。成功生成的文档也会出现在 **成果库**。

计划由运行中的 Windows 客户端触发，最小化期间也会执行。程序重新启动后，每条已到期计划补跑一次，重复计划随后恢复后续周期。模型连接和引用资料在实际执行时读取。

也可在聊天输入框发送「每隔五分钟生成一次库存简报」直接创建计划。保存后，会话卡片显示首次运行时间和编辑入口。缺少执行时间时可在会话里补充。定时结果出现在 **运行记录**。需要实时行情等外部信息的任务依赖配置的模型服务和数据来源。

包含腾讯批量行情地址和沪深交易日规则的行情播报计划，会按北京时间的指定时段读取报价并写回创建计划的会话。休市或时段外的执行记为跳过，部分报价缺失时保留可用数据。客户端依据沪深交易所公布的 2026 年度安排核验，并按日缓存核验结果。 [上交所休市安排](https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml) · [深交所休市安排](https://www.szse.cn/disclosure/notice/general/t20251222_618087.html)

## 接入模型

1. 打开 **模型中心 → 添加模型**，选择服务商预设或 **自定义 API**，核对 API 基础地址。
2. 点击 **拉取模型**，从服务商官网获取公开型号。本机和自定义服务会按所选协议在填写的网关查询公开模型列表。对于需要授权的网关，填入密钥后点击 **查账号模型**。
3. 按服务要求填写密钥并点击 **保存并使用**，此模型会用于当前和之后新建的会话。输入框右侧可以切换当前会话的模型，已保存的会话各自记住所选配置。正在生成时，切换会从下一轮生效。

OpenAI Responses 和 Chat Completions 的模型配置提供 **速度** 和 **思考强度**。也可从输入框旁的模型菜单进入这两项设置。选择快速会请求 `priority` 服务档位，思考强度最高可选 `max`。实际可用档位由模型、网关及账号决定。 [OpenAI Docs](https://developers.openai.com/api/docs/guides/fast-mode)

| 接入方式 | 服务预设 |
| --- | --- |
| 原生文本 API | OpenAI Responses、Anthropic Claude Messages、Google Gemini GenerateContent。 [OpenAI](https://developers.openai.com/api/reference/resources/responses/methods/create) · [Claude](https://platform.claude.com/docs/en/build-with-claude/streaming) · [Gemini](https://ai.google.dev/api/generate-content) |
| 国内 Chat Completions 接口 | DeepSeek、通义千问（百炼）、Kimi、腾讯混元（TokenHub）、智谱 GLM、豆包（火山方舟）、MiniMax、硅基流动。百炼等服务的工作空间或地域专用地址可以覆盖预设地址。 [百炼地址说明](https://help.aliyun.com/en/model-studio/compatibility-of-openai-with-dashscope) |
| 其他 Chat Completions 接口 | OpenRouter、Grok、Mistral、Ollama、LM Studio。 [OpenRouter](https://openrouter.ai/docs/api_reference/overview) · [Ollama](https://docs.ollama.com/api/openai-compatibility) |

自定义连接可使用上述四种协议，例如连接本机 `http://localhost:11434/v1`。模型目录查询优先使用当前协议的路径和鉴权方式。若无法读取，会尝试同一网关的版本化路径，Claude 和 Gemini 也可读取网关的 OpenAI 兼容目录。测试连接和对话使用表单中选定的接口协议与推理地址。

API 基础地址可以粘贴所选协议的标准推理 URL，程序会取出其基础地址。若网关未提供目录，可从网关控制台复制完整模型 ID，填入后点击 **测试连接**。可用模型取决于服务商接口和账号权限。对话与办公任务支持流式文本以及网关直接返回的完整 JSON 文本回复。

勾选 **记住此密钥** 后，Windows 会为当前用户加密保存密钥。已知服务的默认地址也可以使用界面提示的环境变量。联网模式会将当前请求、近期会话上下文及相关附件和截图发送到所选服务。

会话、资料库、定时计划及任务成果存放在 `%LOCALAPPDATA%\LeysenaAI`。可用 `LEYSENAAI_DATA_DIR` 指定其他工作区目录。Windows 程序使用 `Assets\LeysenaAI.ico`，另有透明背景的 PNG 图标。

## 项目入口

- `MainWindow.xaml` 和 `MainWindow.xaml.cs` 定义桌面工作台和交互。
- `WorkspaceSession.cs` 管理会话、任务进度及取消和重试。
- `OfficeWorkflows.cs` 定义任务模板和示例，`TextAttachments.cs` 负责读取本地资料。
- `ModelSettings.cs` 定义服务商预设，`ModelClient.cs` 和 `ModelStream.cs` 实现模型查询与流式请求。
- `KnowledgeLibrary.cs` 和 `ScheduledTasks.cs` 分别管理资料引用和定时计划、执行记录。
- `WorkspaceStore.cs` 管理本地会话、成果及模型配置。启动时可以读取旧版 `model.json`，保存新的配置后使用 `models.json`。
