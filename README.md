# LeysenaAI

LeysenaAI 是一个用 C# 和 WPF 构建的 Windows 桌面办公助手。工作台支持多模型切换、流式多轮对话、资料库和定时任务。

## 在 Windows 上运行

在 Windows 10（版本 2004 或更高）或 Windows 11 上安装 .NET 11 SDK，从项目根目录运行。PDF 预览使用 Windows 自带的页面渲染功能。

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

将 `LeysenaAI/bin/Release/net11.0-windows10.0.19041.0/win-x64/publish/` 整个目录复制到装有 .NET 11 桌面运行时的 Windows 电脑，再启动 `LeysenaAI.exe`。如果目标是 ARM64 版 Windows，请将命令中的 `win-x64` 换成 `win-arm64`。WPF 桌面界面需要在 Windows 上运行。

## 体验第一项任务

左下角的 **设置** 包含 **用量与预算**、**网络代理** 和 **模型中心**。点击旁边的 **外观** 可直接切换标准或深色模式。

1. 在 **设置 → 模型中心** 添加连接并选好模型后，选择 **整理会议纪要**、**提炼资料摘要**或**起草工作周报**。
2. 粘贴素材，选择 **添加文件**，或使用 **填入示例**。附件支持 Word（.docx）、PDF、TXT、Markdown 和 CSV。每轮最多添加四份资料，正文与附件合计最多 128,000 个字符。
3. 发送任务，在会话中查看执行进度和文档。可以在 **任务中心** 按状态筛选，或在 **成果库** 预览、导出和返回原会话。按 **Ctrl+K** 可搜索项目名、分组名、会话标题和消息正文。结果会标注归属，点击即可定位到对应对话。

在对话输入框按 **Ctrl+V** 可粘贴截图，发送前可以预览或移除。每轮最多附上四张截图，请选择支持图片输入的模型。

## 生成办公文件

在普通对话或 **生成文档** 模式中直接说「把上面的采购记录整理成 Excel，保留物料编号的前导零」或「把会议结论写成 Word 文档」。也可以输入 `/` 选择生成 Word、Excel、幻灯片、PDF 或 CSV。在 **任务中心 → 新建任务** 和定时任务的文档类型中同样可以指定格式。

应用根据模型返回的内容在本机生成文件并保存到成果库。点击聊天卡片上的 **打开** 使用本机默认软件查看原件。选择 **查看表格**、**预览文档**、**预览幻灯片** 或 **预览 PDF** 可以在成果库中直接浏览文件。聊天中的 **导出** 默认保存原版，成果库可以选择要导出的版本。旧文档可直接转换为 Word、Excel、PowerPoint、PDF、CSV、Markdown 或纯文本。

- Word 使用可编辑的标题、列表和表格。PDF 保留可搜索的中文文本，长表格跨页会重复表头。
- Excel 将普通数值和百分比写入可计算的单元格，保留前导零编号及超过 15 位的数字串。为避免打开文件时执行不受信任的操作，模型提供的公式按文本保存。CSV 缺少单元格类型信息，保存编号和数字格式时建议优先用 Excel。
- 指定其他工具或专用任务时会保留原模式。没有指定文件格式的通用文档默认保存为 Markdown。

### 制作幻灯片

在普通对话或 **生成文档** 模式下直接说「帮我做一份介绍采购智能体的 6 页 PPT，面向采购负责人，包含比价、审批和试点计划」。也可以输入 `/生成幻灯片` 选择专用指令，或在 **任务中心 → 新建任务** 中选择 **生成幻灯片**。明确指定的其他工具或专用任务会保留原模式。

所选模型编写逐页内容，应用在本机排版并保存可编辑的 `.pptx` 文件。完成后，点击聊天卡片上的 **打开 PPT** 可用本机默认演示文稿应用查看原版。选择 **预览幻灯片** 可以在成果库逐页查看。点击 **编辑正文** 后，一级标题用于封面，二级标题开始新一页。选好版本后点 **导出** 获取对应的 PPT。页数以实际排版为准，过长的段落会自动分页。

## 任务中心

点击左侧 **任务中心**，选择 **新建任务** 发起对话、生成文档、使用工具或设置定时任务。在其他页面发起的任务也会自动列出。任务运行期间可以切换页面，左侧会显示进行中、待批准或已暂停。

- 在 **所有类型** 中选 **隐藏普通对话**，可以只看文档、项目代码、联网与研究、文件处理、数据分析、绘图、智能工具和定时任务。可以同时按状态筛选，或搜索任务、文件名、会话和模型。同一任务可以匹配多个类型，在总列表中只出现一次。
- 点击标题或右侧按钮查看文档、资料或原对话。耗时从本次开始执行起计算，包含等待批准和暂停时间。旧会话没有记录耗时时会留空。Token 和费用根据服务商返回的用量显示，悬停可查看明细。
- 使用 **暂停** 暂停本地接收，点击 **继续** 沿用原请求。服务商可能继续生成和计费，原请求的超时限制仍然生效。仅支持暂停的生成阶段会出现该按钮。**停止** 结束本次运行，已完成的操作会保留。
- 失败或已停止的普通请求可使用原会话当前模型重试。代码任务需回到项目检查目录和文件后再发送。定时任务重试会使用当前计划重新运行一次，联网重试会允许本次联网。
- **后台文件操作** 显示本次启动期间的资料导入、文档导出和分析结果下载，保留最近 60 条已结束记录。停止批量导入会保留已导入的资料。关闭客户端后，文件操作记录清空，已保存的资料和成果仍在。

## 成果库

打开左侧 **成果库**，可以集中查看已有会话和定时任务生成的文档、图片、代码片段和分析文件。点击普通回复下方的 **收藏**，就能在 **全部成果 → 我的收藏** 中找到它。取消收藏后，条目仍在全部成果中。

- 用关键词搜索名称、会话或模型。选择 **筛选** 可组合项目、会话、模型和创建日期。通过 **管理文件夹 → 新建文件夹** 分类，再用成果右上角的 **…** 移动、重命名、存入资料库或加入关联项目的资料。
- 选中成果即可预览，点击右上角的放大图标可展开阅读，按 **Esc** 返回列表。Word（.docx）显示标题、段落、表格和内嵌图片。Excel（.xlsx）、CSV 和 TSV 提供可复制的单元格和工作表标签。PPT（.pptx）和 PDF 可用方向键翻页。PDF 也支持扫描件和 **Ctrl + 滚轮** 缩放。
- 旧版生成的 Markdown 文档会根据原请求选择预览格式，无法判断时默认按 Word 排版。可在右上角切换到表格、演示文稿、PDF 或原文预览。单项导出默认使用所选格式，原始记录保持不变。
- 本机生成的 V1 可点击 **打开原件** 用默认软件查看。云端文件首次选择 **下载并预览** 时才会使用原连接，成功后缓存在当前工作区。临时链接可能失效，重要文件建议及时导出。加密文件和旧版 .doc、.xls、.ppt 需要导出后查看。
- 选择 **编辑正文** 或 **编辑**，按 **Ctrl+S** 保存新版本。通过底部的版本菜单查看历史，**恢复此版本** 会新增一版并保留已有版本。文档修改后会重新排版。Word 精确分页、图表、公式和幻灯片动画等复杂效果请以原件为准。没有可提取文字的扫描件仅支持预览和导出。代码修改仅保存在成果库，不会写回项目。
- 点击 **AI 修改** 并输入要求，应用会将所选版本的正文和修改要求发给原会话当前模型，结果保留在原对话中并保存为新版本。图片修改在原对话中使用绘图工具，生成的图片会单独收录。
- 选择 **导出** 可保存当前版本并选择支持的文件格式。通过 **批量管理** 可下载最新版、重命名、移动或删除多项成果。批量下载遇到同名文件会自动编号。删除后可从 **回收站** 还原，不会删除原对话和项目源文件。

## 资料库

在 **资料库** 导入文档后，可以按标题或正文搜索、预览和重命名。对话输入框中的 **＋ → 引用资料库** 支持搜索、预览和勾选多份资料。成果库和对话中的任务文档可以直接 **存入资料库**。

Word 提取正文与表格文字，PDF 提取带页码的文本层，纯扫描 PDF 需要先做文字识别。Word 和 PDF 单份最大 32 MB，提取的文本最多 96,000 个字符。TXT、Markdown 和 CSV 单份最大 96 KB。

提取的文本保存在当前工作区。向模型发送请求时，已引用的文本会随请求一起发出。已经发送的会话保留发送时引用的内容。

## 会话分组

点击侧栏 **分组** 标题旁的 **＋** 创建分组。在具体分组右侧选择 **… → 新建对话**，发送第一条消息后，对话会出现在对应分组。从侧栏顶部新建的对话默认不分组。

在会话的 **… → 移动到分组** 中可以选择已有分组、创建分组，或选 **不分组** 移出。点击分组名称可展开或收起。分组右侧的 **…** 可以重命名或解散。解散分组后，独立对话回到未分组，项目对话仍在对应项目下。

## 项目

点侧栏 **项目** 旁的 **＋** 创建项目。点击项目名打开详情、管理指令和共享资料。点击左侧箭头可单独展开或收起项目，应用会记住展开状态。侧栏默认列出置顶对话、最近五条普通对话和当前对话，点击 **展开全部** 可查看更早的内容。

选择项目右侧的 **… → 新建对话**，发送首条消息后对话会自动出现在该项目下。已有会话可通过 **… → 移动到项目** 调整归属。手动分组的项目对话可从项目和分组两处打开，搜索结果只显示一次。只有未归入项目和分组的对话才会出现在 **未分组** 中。

项目对话会沿用项目指令，并参考与当前请求相关的项目资料。开启 **参考同项目的近期对话** 后，模型也会收到同项目最近问答的摘录。项目绑定本地代码目录后，可从项目页直接打开代码工作区。

## 代码工作区

项目绑定本地目录后，在项目对话里直接描述要改的代码。应用会定位相关源文件，交给当前模型处理，再按所选操作权限写回。每轮最多读取四个 UTF-8 源文件，也可打开右上角的 **代码工作区** 手动勾选。

自动选文件时会按路径跳过常见的凭据和本地配置，例如 `secrets.prod.yaml`、`credentials/`、`appsettings.Production.json`。手动勾选这些文件后，在 **请求批准** 和 **帮我批准** 模式下，发送前会显示文件名和模型地址供核对。文件名判断无法识别普通源码里写入的密钥，请避免在源码中存放凭据。

输入「先看差异」可以预览，输入「只分析代码」可以阅读和分析源码。回复下方的 **查看改动** 可逐个查看差异，在当前应用会话里撤销已写回的文件。文件在生成期间发生变更时，应用会提示冲突。同一对话的后续修改会读取文件的当前内容。

## 操作权限

在输入框下方点盾牌图标选择审批方式。设置保存在当前工作区。

- **请求批准** 在写回项目文件或读取网页前，在当前对话中选择 **允许本次** 或 **拒绝**。可以先查看代码差异。
- **帮我批准** 默认执行常规修改。涉及脚本、构建配置、清空文件、外部网页参与的改动，以及使用明文连接或带参数的链接时会询问。
- **完全访问权限** 直接执行应用支持的项目写回与网页读取。文件操作使用你在应用里选定的项目目录。

在对话中粘贴公开链接并输入「总结这个网页」，应用会把读取的正文提供给当前模型。每轮可读取两个网页。在 **请求批准** 模式下，定时行情运行会记录需要确认的联网操作，可在定时任务中使用 **立即执行** 确认本次读取。

## 在聊天里使用工具

点击输入框下方的 **工具**，或输入 `/` 筛选指令。文件、资料库、代码工作区、文档和定时任务由应用管理，各家聊天模型均可使用。模型工具菜单显示本轮使用的服务，点标签的 × 可取消。

在 **工具 → 工具与计价** 中，为搜索、计算、绘图和语音分别选择「跟随当前连接」或固定的服务连接。固定服务可展开模型 ID 列表，也可直接输入。列表来自选定连接，是否支持对应工具取决于具体模型、网关和账号权限。保存后可随时切换主模型。

例如，使用 Claude 或 DeepSeek 聊天，在联网搜索一栏选择支持搜索的 OpenAI Responses 连接，在绘图一栏选择 Gemini 图片模型。下次选 **联网搜索** 时，搜索结果交回原聊天模型整理。选 **绘图与编辑** 时，应用直接保存图片，聊天模型保持不变。

| 工具 | 用法 |
| --- | --- |
| 联网搜索 | 输入要查的问题。回复下方可打开引用来源，生成文档时也会保留来源。 |
| 数据分析 | 添加 CSV、文本或图片，说明要做的计算。工具服务在云端运行代码。OpenAI 沙箱返回的可下载文件请及时保存。 |
| 智能工具 | 按需搜索和计算。需要分别调用时，由主模型从已配置的工具中选择，再整理结果。多次调用分别计费。 |
| 绘图与编辑 | 输入描述生成图片，或附上 PNG、JPEG、粘贴截图并描述修改要求。图片自动保存在工作区的 `Images` 目录，可复制、另存或继续编辑。 |
| 实时语音 | 指定 OpenAI 官方连接，点击麦克风和 **开始通话**。支持静音、实时字幕和结束通话。离开页面、切换会话或按 Esc 会断开连接。 |

下表列出各预设在应用内可以直接使用的工具接口。实际调用仍需服务商开放相应模型和权限。「共享」表示可在 **工具与计价** 指定其他连接。例如用硅基流动聊天、DeepSeek 搜索、千问计算、豆包绘图，聊天模型保持不变。指定搜索或计算时，未收到执行记录会显示失败原因，不会自动切换服务。

| 服务 | 联网搜索 | 云端计算 | 图片生成与编辑 |
| --- | --- | --- | --- |
| DeepSeek | [Responses 联网工具](https://api-docs.deepseek.com/guides/web_tools/) | 共享 | 共享 |
| 通义千问 · 阿里云百炼 | [Chat 搜索](https://help.aliyun.com/zh/model-studio/web-search/) | [Responses 代码解释器](https://help.aliyun.com/zh/model-studio/qwen-code-interpreter) | [Qwen-Image](https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference) |
| Kimi | [搜索 Pro](https://platform.kimi.com/docs/guide/best-practices-for-web-search)，先从本轮文字提取关键词 | 共享 | 共享 |
| 混元 · 腾讯云 TokenHub | [联网搜索插件](https://cloud.tencent.com/document/product/1823/132358) | 共享 | 共享 |
| 智谱 GLM | [联网搜索](https://docs.bigmodel.cn/cn/guide/tools/web-search) | 共享 | [GLM-Image](https://docs.bigmodel.cn/cn/guide/models/image-generation/glm-image)，仅文生图 |
| 豆包 · 火山方舟 | [Chat API 联网搜索](https://console.volcengine.com/ark/region:cn-beijing/docs/web-search) | 共享 | [Seedream](https://docs.volcengine.com/docs/ark/image-generation-api?lang=en) |
| MiniMax | 共享 | 共享 | [H3-Image 生成](https://platform.minimax.cn/docs/api-reference/image-generation-h3-generations)与[编辑](https://platform.minimax.cn/docs/api-reference/image-generation-h3-edits) |
| 硅基流动 | 共享 | 共享 | [Qwen-Image / Image-Edit](https://docs.siliconflow.cn/docs/api/images-generations-post) |
| OpenAI、Claude、Gemini | [OpenAI](https://developers.openai.com/api/docs/guides/tools)、[Claude](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)、[Gemini](https://ai.google.dev/api/generate-content) | 三者均可使用支持代码执行的模型 | OpenAI、Gemini 可绘图，Claude 使用共享服务 |
| OpenRouter | [服务端搜索](https://openrouter.ai/docs/guides/features/server-tools/web-search) | 共享 | [Images API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation) |
| Grok | [联网搜索](https://docs.x.ai/developers/tools/web-search) | [代码执行](https://docs.x.ai/developers/tools/code-execution) | [图片模型](https://docs.x.ai/developers/model-capabilities/images/generation) |
| Mistral | [Conversations 搜索](https://docs.mistral.ai/studio/agents/agent-tools/websearch) | [代码解释器](https://docs.mistral.ai/studio/agents/agent-tools/code-interpreter) | 共享 |
| Ollama、LM Studio、自定义 API | 可共享 | 可共享 | 可共享，兼容 Images API 的自定义连接也可直接调用 |

旧版混元连接保留原地址与 `HUNYUAN_API_KEY`，可用共享搜索。新建混元连接使用 TokenHub 和 `TOKENHUB_API_KEY`，如有需要请在腾讯云开通联网插件。百炼可以将基础地址换成[业务空间的专属域名](https://help.aliyun.com/zh/model-studio/regions/)，保留 `/compatible-mode/v1` 路径。火山方舟也可手动填写已开通的推理接入点 ID。

直接使用主模型的原生工具时，沿用聊天上下文。使用协作模型时，只给它发送本轮问题、随附的文件和图片，不附加历史对话、项目指令或自动检索的项目资料。协作结果作为外部参考交给主模型。**请求批准** 模式显示审批卡。**帮我批准** 模式遇到跨连接调用、带附件或项目上下文的检索也会确认。**完全访问** 按已配置的服务直接执行。每个服务使用自己的密钥，工具设置只记录连接标识、地址与协议的摘要和模型 ID。

绘图仅发送本轮提示词和图片。跟随连接时使用对应服务商的图片模型，硅基流动使用参考图时会选用编辑模型。固定模型时请确认它支持所需操作。服务商返回临时图片链接时，客户端只通过公开 HTTPS 地址下载图片，不携带模型密钥。

[实时语音](https://developers.openai.com/api/docs/guides/realtime-conversations) 使用 OpenAI 官方连接和独立通话上下文，单次最长 30 分钟。通话会将麦克风音频传给 OpenAI，应用不在本机保存录音。播放回答时会暂停发送麦克风音频。

## 使用 ChatGPT 会员额度

在 **模型中心 → OpenAI → 额度来源** 点击 **使用 ChatGPT 继续**，在系统浏览器中登录，并允许 LeysenaAI 使用会员额度。回到模型中心选择额度来源、账号和模型，保存连接。原先的余额不足消息下方也可点 **设置会员接续**。

| 额度来源 | 调用方式 |
| --- | --- |
| 仅使用 API | 只用项目密钥。已有连接默认保持此设置。 |
| API 优先，余额用完转会员 | 有密钥时每次先请求 API。官方明确返回 `credit_balance_exhausted` 且尚未开始生成时，用会员授权重发一次。没有密钥时直接使用会员。 |
| 仅使用 ChatGPT 会员 | 该连接的对话不使用 API 密钥。适合希望保留已购 API 余额的用户。 |

[OpenAI 的扣费顺序](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)为先赠金再已购余额。两者同时存在时，应用无法在赠金刚用完时自动跳过已购余额。密钥无效、请求过快、消费上限、网络中断、已收到部分回复或工具执行事件均不会触发自动重发。

会员授权只用于 OpenAI 官方连接。点 **查会员模型** 查看当前账号可用的型号。接续保留原模型与上下文，不自动换模型。会员通道支持对话、代码、文档、截图和账号允许的联网搜索，使用会员默认速度。[会员通道当前限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)包括绘图、实时语音和云端代码执行。单独绑定的工具仍使用各自的连接和计费方式。

登录通过 [OpenAI 官方授权流程](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)完成，回调仅监听本机。账号凭据由 Windows 当前用户加密保存在工作区的 `chatgpt-session.bin` 中，支持自动续期、切换账号和退出。会员调用不计入 API 预估费用，可在[管理 ChatGPT 用量](https://chatgpt.com/settings/usage)查看会员和应用的用量限制。

## 用量与预算

聊天输入框的模型选择器旁有一个额度圆环。悬停查看当前连接的剩余比例、已用比例、下次重置的本地时间、可重置次数和更新时间。点击圆环可刷新或切换数据来源。切换连接、模型或会话时，卡片会跟随当前选择，旧连接的结果不会覆盖新连接。

- **ChatGPT 会员** 默认跟随模型中心的授权账号。模型目录或对话响应明确提供额度时，应用直接更新。连接同时使用 API 和会员接续时，圆环展示会员额度。需要从[官网用量页](https://chatgpt.com/settings/usage)同步时，请将 Edge、Chrome 或 Brave 的用量页保留在前台。无法核对网页邮箱时会提示核对账号，网页读数仅作为快照。
- **重置次数** 可在卡片中选择「用 Codex 查询重置次数」，或在「额度来源」切换到本机 Codex。需要安装受支持的官方 Codex 并登录相同的 ChatGPT 账号。此后会自动查询对应账号的额度和可用次数。若未提供次数，界面不会将其显示成零。
- **重置额度** 只在本机 Codex 的读数有效、账号匹配、有可用次数且存在可重置周期时启用。点击后仍需在卡片内确认使用 1 次，应用会再次核对账号、工作区、次数和周期，再通过 [OpenAI 官方接口](https://learn.chatgpt.com/docs/app-server)请求重置并重新查询。普通刷新不会消耗次数，结果不确定时不会自动重试。
- **余额与套餐** 使用当前连接的密钥和对应的官方地址查询 [DeepSeek](https://api-docs.deepseek.com/api/get-user-balance/) 和 [Kimi](https://platform.kimi.com/docs/api/balance) 账户余额、[OpenRouter 当前密钥预算](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key)、[智谱与 Z.ai Coding Plan](https://github.com/zai-org/ZCode/blob/main/docs/bigmodel-coding-plan-usage-quota.md)、[MiniMax 订阅额度](https://platform.minimax.cn/docs/m-plan/usage-rules)或[按量余额](https://github.com/MiniMax-AI/cli/blob/main/src/client/endpoints.ts)。可见周期和重置时间取决于套餐和密钥。只有金额时不会推算剩余百分比。
- **其他服务商** 在官方连接上可点「控制台」查看用量或账单。Claude、Gemini、千问等服务商可使用下方的本机统计和预算。请求或 Token 速率限制随接口响应更新，不能用 ChatGPT 的机会重置。
- **自定义网关** 在「模型中心」选择连接，勾选「自定义余额查询」。例如网关文档指定 GET `/api/balance` 返回 `{"data":{"balance":12345}}`，余额单位为分，则填写路径 `/api/balance`、字段 `data.balance`、单位「人民币」、换算乘数 `0.01`。点「测试查询」应显示 ¥123.45。保存后，聊天框会自动读取。具体路径、字段和单位以网关文档为准，也可配置美元、积分和数组字段如 `data.0.balance`。
- **网关限制** 仅支持同协议、域名和端口的只读 GET，复用此连接的鉴权，不跟随重定向。禁止在路径中填密钥、参数或完整网址。更换 API 地址或协议后需要重新启用。取消勾选并保存即可移除。
- **隐私与网络** 额度快照仅保留在内存中，来源偏好保存在工作区。自动余额更新不发送聊天内容，不向未知网关试探扣费接口。官网同步不读取浏览器 Cookie、密码或登录凭据。

从聊天圆环进入 **用量分析** 时，优先显示当前连接。若当月没有可归属到该连接的记录，但同一服务商有旧版记录，会自动显示该服务商的全部连接。手动筛选单个连接时，可点 **查看全部连接** 查看未标记连接的早期用量。从 **设置 → 用量与预算** 进入则显示全部服务商。

- **趋势** 可切换调用次数、Token 和预估费用。日、周显示所选月，周一开始分周。月视图显示截至所选月的近 12 个月。指向柱形可查看具体数值和缺失情况。旧记录未保存连接标识，仅汇入服务商和总量，无法分摊到某个连接。
- **币种与汇率** 可选美元或人民币。点击右上方汇率可手动修改，或从[欧洲央行](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html)更新公开参考值。应用以同一日的人民币和美元对欧元报价计算交叉汇率。离线初始参考值为 2026-12-15 的 6.698593。所有月份及聊天费用按当前参考汇率展示，原始美元记录保持不变，服务商返回的余额保留原单位。

- 在 **模型中心 → 添加连接 → OpenAI** 可打开官方账单页和密钥页。符合条件的订阅可以[按官方说明领取赠金](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)，并使用同一 API 组织的项目密钥。官方地址为 `https://api.openai.com/v1`。第三方网关使用自己的密钥与计费规则。
- **ChatGPT 可以聊天，应用却提示 `credit_balance_exhausted`** 时，当前密钥所属的 API 组织没有可用余额。先在 [API 账单](https://platform.openai.com/settings/organization/billing/)核对领取赠金的组织，再查看[到账记录与到期日](https://platform.openai.com/settings/organization/billing/credit-grants)。有余额时，请对照该组织的[项目密钥](https://platform.openai.com/api-keys)，在 **模型中心** 更新连接后再重试。请勿在聊天中粘贴密钥。
- **HTTP 429** 也可能是请求过快、组织用量到顶或项目和密钥达到消费上限。请根据[具体错误码](https://developers.openai.com/api/docs/guides/error-codes)排查。调整本机月预算不会改变这些限制。
- 回复下方显示服务返回的 Token 用量。悬停查看输入、缓存和输出，点击打开 **用量与预算**。Chat Completions 网关可选择 **请求网关返回流式 Token 用量**。服务不支持 `stream_options` 时请关闭此项。没有收到用量时会显示「用量未返回」。
- 用量按本机自然月保存到 `usage-yyyy-MM.jsonl`，包括测试连接、定位源文件、定时任务、协作模型、图片与语音回复。内置费率覆盖部分官方模型，依据 2026-12-15 核对的 [OpenAI](https://developers.openai.com/api/docs/pricing)、[Claude](https://platform.claude.com/docs/en/about-claude/pricing)、[Gemini](https://ai.google.dev/gemini-api/docs/pricing) 和 [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/) 公开价格。OpenAI 默认计价包含可识别的搜索和沙箱费用。其他服务只估算 token 费用。DeepSeek 按工作日和 UTC 时段估算，未单独处理节假日。
- 在 **工具与计价 → 模型计价** 填写每百万 Token 的输入、缓存读取和输出单价。支持美元或人民币，人民币单价在调用时按参考汇率折算为美元记账。自定义单价按连接、地址、协议和模型 ID 匹配，优先于内置费率，只计算 Token 费用。修改或恢复默认均不追溯历史费用。网关不会自动套用官方价格，用量或费率缺失时标为未估价。
- **月预算** 默认关闭。在本月视图选择全部服务商、某个服务商或单个连接，输入金额并保存。三种范围可同时生效，分别在 80% 和 100% 时提醒，点击聊天框上方提醒可查看对应预算。输入 0 或清空并保存，仅关闭当前范围。旧版总预算自动沿用。切换显示币种不改变各预算原存币种和金额。
- 预算只统计本机已估价的 API 请求，不包含会员调用与未估价请求，不扣除赠金。达到预算后仍可继续调用，账号限额和实际支出以对应服务商账单为准。

## 定时任务

1. 打开 **定时任务 → 新建**，填写名称和指令，选择执行模型、输出类型与结果接收会话。需要资料时，在指令框内点击 **引用资料**，最多选择四份。
2. 选择单次、每天、工作日、每周或间隔。可以直接点选月历、点击月份标题切换年月，或使用 **今天、明天、下周一**。日期也可以手动输入。时间支持滚动选择时分，或输入 `09:30`、`930`。
3. 查看底部的 **下次运行**，确认本机时间后点击 **创建任务** 或按 **Ctrl + Enter**。工作日仅指周一到周五，每周按所选日期对应的星期执行，间隔按起始时刻和分钟数计算。关闭 **启用任务** 后保存，计划不会自动运行。
4. 在卡片上启停计划，或打开卡片菜单立即执行。**批量管理** 可一次启停或移除多项任务。在 **运行记录** 按任务和状态筛选，查看触发时间、耗时和生成的会话。成功生成的文档也会出现在 **成果库**。

使用模型的计划会固定执行模型 ID、速度、思考强度、地址和协议。旧计划缺少这些信息时，首次加载会按当时可用的原连接补齐。修改连接地址或协议后，计划会在发出请求前停止，请编辑计划并重新选择执行模型。专用行情任务沿用原报价来源。

需要查询最新资料时，勾选 **联网搜索**，或在聊天输入框选好联网搜索再创建定时任务。计划会固定搜索连接和模型 ID。要更新服务，请编辑任务，取消后重新勾选联网搜索并保存。跨连接搜索会把任务指令和引用文件发到所选服务，可能单独计费。**请求批准** 模式下的联网计划，以及 **帮我批准** 模式下跨连接或含项目、资料的联网计划，会跳过自动执行并记录原因。点击 **立即执行** 可确认本次联网。

计划由运行中的 Windows 客户端触发，最小化期间也会执行。程序重新启动后，每条已启用的到期计划补跑一次，重复计划随后恢复后续周期。模型连接和引用资料在实际执行时读取。

在任务中心，**停止** 只结束当前一次执行，**暂停计划** 只影响后续轮次。恢复重复计划时会跳过主动暂停期间错过的轮次。已过期的单次计划可重新设置时间或手动立即执行。

也可在聊天输入框发送「每隔五分钟生成一次库存简报」直接创建计划。保存后，会话卡片显示首次运行时间和编辑入口。缺少执行时间时可在会话里补充。定时结果出现在 **运行记录**。需要实时行情等外部信息的任务依赖配置的模型服务和数据来源。

要接收已有任务的后续结果，在目标会话发送 **把之前的定时任务绑定到这个会话里**。只有一个匹配项时直接绑定。有多个候选时，可在对话里点选、回复编号或明确回复「全部绑定」。也可以说「把定时任务『每日简报』绑定到当前会话」指定任务，或用「查看我的定时任务」先查列表。查询和绑定由客户端在本机完成，无需调用聊天模型。

绑定只调整后续结果的去向，保留原任务的时间、启停状态、模型、项目和资料。历史结果仍可从 **运行记录** 打开。目标会话的聊天内容不会作为任务输入。可在 **编辑定时任务 → 结果发送到** 搜索其他会话或恢复默认位置。绑定的会话无法读取时，任务会在运行记录中提示失败。

每项任务只由当前绑定的会话管理。改绑后，原会话的任务卡会显示 **已解除绑定**，保留以前的消息和播报。要彻底停止任务，可以在当前会话的任务卡片或右上角 **运行记录** 中点 **删除任务**，也可以发送「删除定时任务『每日简报』」。核对任务名后，在卡片内点 **确认删除**。删除会移除整个计划，已有消息和运行记录仍可查看。

定期引用的文件请先导入资料库。直接附上的本地文件若尚未入库，或输入框里还有截图，应用会保留草稿并提示处理。补充执行时间时，之前引用的资料仍会保留。

包含腾讯批量行情地址和沪深交易日规则的行情播报计划，会按北京时间的指定时段读取报价并写回创建计划的会话。休市或时段外的执行记为跳过，部分报价缺失时保留可用数据。客户端依据沪深交易所公布的 2026 年度安排核验，并按日缓存核验结果。 [上交所休市安排](https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml) · [深交所休市安排](https://www.szse.cn/disclosure/notice/general/t20251222_618087.html)

## 网络代理

点击左下角的 **设置 → 网络代理**，也可以从模型中心左下角进入。设置只影响当前 LeysenaAI 工作区，不修改 Windows 全局代理。

1. 启动本地代理软件，查看它的 HTTP、混合或 SOCKS5 监听端口。无需开启系统代理。
2. 选择 **自定义代理** 并填写代理软件实际提供的地址。HTTP 或混合端口的示例为 `http://127.0.0.1:7890`，SOCKS5 的示例为 `socks5://127.0.0.1:1080`。使用 HTTPS 代理服务器时可填 `https://主机:端口`。协议以代理服务器的设置为准。
3. 如有需要，打开 **国内模型接口和腾讯行情直连**，或单独填写代理用户名和密码。不要把账号或密码拼进地址。
4. 点击 **测试连接** 可以在保存前检查连通性。测试向界面显示的站点根路径发送 HEAD 请求，不附带模型密钥、聊天记录或附件。连通后仍需在模型中心单独验证 API 权限。
5. 点击 **保存并应用**。新请求立即生效，已建立的连接保持原设置。若不再需要代理，选择 **直接连接** 并保存。默认的 **跟随系统** 会沿用系统或环境变量的配置。

模型聊天、拉取目录、工具调用、网页读取、图片与文件下载、实时语音和定时任务共用该设置。回环地址上的本机服务始终直连。国内直连选项按内置服务域名匹配，不根据模型名称判断。自定义代理无法连接时不会自动改走直连。处理外部网页与图片链接时，应用仍需在本机解析域名以验证目标为公网地址。外部浏览器打开的网页使用浏览器自己的网络设置。

代理配置通过 Windows 当前用户加密后保存在工作区的 `network-proxy.json` 中。切换模式时会保留上次保存的自定义配置。要清除已保存的密码，请在自定义代理下关闭认证并保存。若配置损坏或无法解密，应用会暂停联网，重新保存网络设置后恢复。

## 接入模型

1. 打开 **模型中心 → 添加连接**，选择服务商预设或 **自定义 API**，核对 API 基础地址。
2. 点击 **拉取模型**，从服务商官网获取公开型号。本机和自定义服务会按所选协议在填写的网关查询公开模型列表。对于需要授权的网关，填入密钥后点击 **查账号模型**。
3. 按服务要求填写密钥并点击 **保存并使用默认模型**，此模型会用于当前和之后新建的会话。输入框右侧可以切换当前会话的模型，已保存的会话各自记住所选配置。正在生成时，切换会从下一轮生效。

模型中心、聊天模型菜单和工具设置会根据接口返回的状态、停用时间和已核实的厂商公告过滤型号。仅公告即将下线的型号会保留到生效日。查找和去重忽略大小写，选中后使用服务商返回的原始 ID，例如 `MiniMax-M4`。同名模型在不同平台的下线时间可能不同，会员目录单独按账号权限读取。

刷新目录不会修改已保存的连接、会话和定时任务。若原型号已下线，请手动切换。自定义网关未提供状态且没有对应公告时，应用会保留无法确认的私有型号。公开目录不代表账号已开通全部型号。

配置页和聊天模型菜单按服务商、模型 ID 显示适用的速度和思考选项。OpenAI 及通用自定义网关可以请求 `priority`。国内连接会按各家的字段发送思考档位或开关。详见 [DeepSeek](https://api-docs.deepseek.com/guides/thinking_mode/)、[Kimi K3.1](https://platform.kimi.com/docs/guide/kimi-k3-1-pro-quickstart)、[千问](https://help.aliyun.com/zh/model-studio/deep-thinking)、[混元](https://cloud.tencent.com/document/product/1823/131208)、[智谱](https://docs.bigmodel.cn/cn/guide/capabilities/thinking-mode)、[豆包](https://docs.volcengine.com/docs/ark/chat-api?lang=zh)、[MiniMax](https://platform.minimax.cn/docs/api-reference/text-openai-api) 和[硅基流动](https://docs.siliconflow.cn/docs/api/chat-completions-post)。

| 接入方式 | 服务预设 |
| --- | --- |
| 原生文本 API | OpenAI Responses、Anthropic Claude Messages、Google Gemini GenerateContent。 [OpenAI](https://developers.openai.com/api/reference/resources/responses/methods/create) · [Claude](https://platform.claude.com/docs/en/build-with-claude/streaming) · [Gemini](https://ai.google.dev/api/generate-content) |
| 国内 Chat Completions 接口 | DeepSeek、通义千问（百炼）、Kimi、腾讯混元（TokenHub）、智谱 GLM、豆包（火山方舟）、MiniMax、硅基流动。百炼等服务的工作空间或地域专用地址可以覆盖预设地址。 [百炼地址说明](https://help.aliyun.com/en/model-studio/compatibility-of-openai-with-dashscope) |
| 其他 Chat Completions 接口 | OpenRouter、Grok、Mistral、Ollama、LM Studio。 [OpenRouter](https://openrouter.ai/docs/api_reference/overview) · [Ollama](https://docs.ollama.com/api/openai-compatibility) |

自定义连接可使用上述四种协议，例如连接本机 `http://localhost:11434/v1`。模型目录查询优先使用当前协议的路径和鉴权方式。若无法读取，会尝试同一网关的版本化路径，Claude 和 Gemini 也可读取网关的 OpenAI 兼容目录。测试连接和对话使用表单中选定的接口协议与推理地址。

API 基础地址可以粘贴所选协议的标准推理 URL，程序会取出其基础地址。若网关未提供目录，可从网关控制台复制完整模型 ID，填入后点击 **测试连接**。可用模型取决于服务商接口和账号权限。对话与办公任务支持流式文本以及网关直接返回的完整 JSON 文本回复。

勾选 **记住此密钥** 后，Windows 会为当前用户加密保存密钥。已知服务的默认地址也可以使用界面提示的环境变量。联网模式会将当前请求、近期会话上下文及相关附件和截图发送到所选服务。

模型中心更换接口地址或协议时会清空刚输入的密钥。保存连接前，请核对地址和使用的账号。

会话、资料库、定时计划及任务成果存放在 `%LOCALAPPDATA%\LeysenaAI`。可用 `LEYSENAAI_DATA_DIR` 指定其他工作区目录。Windows 程序使用 `Assets\LeysenaAI.ico`，另有透明背景的 PNG 图标。

启动时无法解析的会话或资料会单独跳过并保留原文件。模型或定时任务配置无法解析时，重新保存会在同目录保留原文件的 `.bak` 备份。权限设置损坏时会回到 **请求批准**。

## 离线验证

在 Windows 项目根目录运行以下命令。测试使用临时工作区、本机 HTTP 和 WebSocket 模拟服务与虚拟音频数据，不需要真实密钥或麦克风。

```powershell
dotnet run --project .\tests\LeysenaAI.Checks\LeysenaAI.Checks.csproj --artifacts-path "$env:TEMP\LeysenaAI-appearance-build"
```

如需另行检查 14 个公开模型目录，可在上面的命令末尾加 ` -- --public-catalogs`。这项检查会联网访问公开文档或目录，不使用账号密钥。

## 源码导航

应用从 [App.xaml.cs](LeysenaAI/App.xaml.cs) 启动。界面、业务逻辑和对应的 `WorkspaceSession.*.cs` 按功能放在一起，XAML 和同名后台代码放在同一目录。

| 要改的功能 | 源码入口 |
| --- | --- |
| 主窗口、输入框、消息操作 | [Shell](LeysenaAI/Shell) 中的 `MainWindow.xaml`、`MainWindow.Composer.cs` 和 `MainWindow.Messages.cs` |
| 配色、共用控件样式和图标 | [Themes](LeysenaAI/Themes) 与 [Assets](LeysenaAI/Assets)。主窗口专用样式在 [MainWindow.Styles.xaml](LeysenaAI/Shell/MainWindow.Styles.xaml) |
| 工作区、导航、会话历史和分组 | [Workspace](LeysenaAI/Workspace) 中的 `WorkspaceSession.cs` 负责初始化，`WorkspaceStore.cs` 负责本地存储 |
| 消息发送、流式显示、取消和重试 | [Chat](LeysenaAI/Chat) 中的 `WorkspaceSession.Messages.cs` 和 `WorkspaceSession.Generation.cs` |
| 任务中心、执行状态与文件操作 | [Tasks](LeysenaAI/Tasks) 中的 `TaskCenterPage.xaml`、`TaskCenterRow.cs`、`WorkspaceSession.TaskCenter.cs` 和 `FileActivity.cs` |
| 成果库、版本管理、文件转换与批量导出 | [Artifacts](LeysenaAI/Artifacts) 中的 `ArtifactPage.xaml`、`WorkspaceSession.Artifacts.cs`、`ArtifactCatalog.cs`、`ArtifactFormats.cs` 和 `ArtifactExport.cs` |
| 服务商预设、模型切换和连接配置 | [Models](LeysenaAI/Models) 中的 `ModelSettings.cs`、`ModelPicker.xaml` 和 [Settings](LeysenaAI/Models/Settings) |
| 模型目录和停用规则 | [Catalog](LeysenaAI/Models/Catalog) 中的 `ModelClient.Catalog.cs` 读取网关，`OfficialModelCatalog.cs` 读取官网，`ModelAvailability.*.cs` 按服务商记录生效日期 |
| 模型请求、协议和流式响应解析 | [Protocol](LeysenaAI/Models/Protocol) 中的 `ModelClient.cs`、`ModelStream.cs` 和 `ModelExchange.*.cs` |
| 账号授权、用量、额度和预算 | [Accounts](LeysenaAI/Accounts) 和 [Usage](LeysenaAI/Usage)，其中 `Quotas` 管理额度，`Balances` 查询余额 |
| 工具选择、调用和操作审批 | [Tools](LeysenaAI/Tools) 中的 `ToolRouting.cs`、`WorkspaceSession.ToolRouting.cs` 和 `WorkspaceSession.ToolExecution.cs` |
| 代理、连接池和网页读取 | [Network](LeysenaAI/Network) |
| 项目对话、代码工作区和变更审阅 | [Projects](LeysenaAI/Projects) |
| 资料引用、附件、办公模板和导出 | [Library](LeysenaAI/Library) |
| 定时任务、会话绑定和运行记录 | [Schedules](LeysenaAI/Schedules) 中的 `ScheduledTasks.cs` 管理调度，`WorkspaceSession.Schedule*.cs` 负责创建、执行与投递 |

[离线测试入口](tests/LeysenaAI.Checks/Program.cs) 按模型、用量、定时任务和工作区组织检查。修改界面资源路径后，可运行上面的离线验证，检查明暗主题、菜单和窗口加载。
