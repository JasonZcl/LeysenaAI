# LeysenaAI 模型兼容性修复与复测

## 0.5.0 邀请试用复核

2026-12-29 · Windows x64 · 仅匿名探测及本地测试

**各模型不具备相同的工具、权限和计费接口。** 应用按连接路径列出可用方式，能另选服务的工具可在 **设置 → 工具与权限** 中单独绑定。使用前在 **设置 → 模型连接 → 连接自检与功能支持** 检查当前型号。运行 `npm run build:site` 后，可离线打开 `release/site/compatibility.html`，选择两种连接逐项比较，也可以只看差异。

| 检查 | 结果和适用范围 |
| --- | --- |
| 连接方式 | 17 个预设、18 条账号登录路径、3 种附加自定义协议，共 38 种。经 OpenRouter 登录的不同品牌按实际网关处理。 |
| 功能说明 | 每种连接核对 22 类功能，共 836 项。用独立的预期表验证功能说明和工具限制，再逐项打开桌面版的 38 种组合。 |
| 请求与返回 | 35 条协议及别名路径，400 个本地用例，343 次请求被不转发的回环服务接收。未发现缺少工具成功证据却声称成功、绘图携带文字附件或切协议后使用不兼容参数。 |
| 定时搜索 | 38 种主连接分别搭配跟随主连接及 38 种指定连接，共 1,482 组。1,157 组在内存数据库保存，325 组按限制拒绝。界面预判和实际保存结果一致。 |
| 公开地址 | 14 个 HTTPS 基础地址收到匿名 HEAD 响应。只验证网络路径，不能由状态码推断授权、余额、模型目录或真实生成能力。详见 [验收记录](PILOT.md)。 |

各层有重复覆盖，不能相加计算真实厂商调用量。测试未登录厂商、未使用个人浏览器或已有设计包，也没有向模型发送生成请求。未验证具体套餐、地区、付费配额、麦克风和实时生成质量。

### 试用时的限制

- 四个 ACP 客户端连接接受文字及提取的文本资料，不能直接看图或执行定时任务。模型列表、登录和客户端内的权限由对应客户端管理。
- ChatGPT 会员与缺少 API 密钥的会员回退连接，仅支持在同一连接和型号上单独搜索。不可把它们当作其他模型的独立搜索或云端计算服务。
- 实时语音需要另有可用的 OpenAI 官方 API。主模型缺少绘图、参考图编辑、搜索或云端计算时，可明确指定另一条兼容 API。接收输入的服务可能增加，费用也可能分开计算。
- 看图、流式、思考或速度选项需具体型号支持。Ollama、LM Studio 和自定义接口还取决于服务端实现。兼容协议不能保证全部扩展可用。
- 历史、资料管理、已有内容的文档导出、备份和手动浏览在应用侧完成。Stitch 快捷导出依赖 Windows 和已登录的 Chrome。本轮只验证新造的离线页面和模拟服务。

复跑时分别使用 `npm run test:unit`、`npm run test:providers`、`npm run test:chat` 和 `npm run test:canvas`。前端判断见 [兼容规则](src/compatibility.ts)，预期表见 [契约测试](tests/compatibility.test.mjs)，应用内检查见 [试用场景](src/smoke-pilot.ts)。`npm run check:public` 单独联网，不在默认回归内。历史版本的实测数据与本次口径分别保留。

## 0.3.0 至 0.4.0 适配记录

2026-12-28 · Windows x64 · v0.3.0 工作区

**C01 至 C12 已完成修复和本机回归。** 覆盖 17 个连接预设及 6 种账号登录渠道。协议回放使用真实的前端能力判断、Rust 请求适配器和本机模拟响应。未登录模型厂商账号，未发送付费请求，未测试麦克风或实际套餐额度。模型权限、可用地区、模型版本和自定义网关行为仍需在对应环境验证。

## 如何使用

1. 在“设置 → 工具与权限”把智能工具设为“跟随聊天连接”，并留空这一行的模型 ID。支持双工具且没有单独绑定搜索、计算时，客户端会把两项工具都提供给模型。否则主模型先判断需要哪一项，最多依次调用搜索、计算，再由主模型作答。选路可能多一次模型调用。
2. 若原连接不具备所需能力，在相应工具下单独绑定 API。例如使用 DeepSeek 对话、Kimi 搜索和支持计算的 API 做数据分析。若只是百炼的默认型号不支持计算，可在同一连接下另填数据分析模型 ID，无需切换对话型号。选路后若服务缺失，应用会提示并保留草稿。显式指定的智能工具连接必须具备两项能力。
3. 确认发送范围。独立搜索或计算通常接收本轮提问及附件，组合时计算还接收检索结果。Kimi 检索只接收核对后的检索词。绘图只接收提示词和参考图。主模型总结时可以使用本次对话允许的上下文。
4. 对必须使用工具的任务，单独选择搜索或数据分析。没有成功记录的指定工具会报错。智能模式允许直接回答并标明本轮没有工具执行记录。计算引用的链接可保留，链接本身无法证明代码执行成功。

## 连接与工具

| 连接 | 默认协议 | 图片输入 | 联网搜索 | 云端计算 | 智能工具 | 文生图 | 参考图编辑 | 实时语音 | 定时计划 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OpenAI | Responses | 看模型 | 专用适配 | 专用适配 | 声明两项 | 专用适配 | 专用适配 | 专用适配 | 可保存 |
| DeepSeek | Chat | 看模型 | 专用适配 | 需另绑 API | 先判断 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 可保存 |
| 千问百炼 | Chat | 看模型 | 专用适配 | 专用适配 | 声明两项 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| Kimi | Chat | 看模型 | 检索后总结 | 需另绑 API | 先判断 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 可保存 |
| 腾讯混元 | Chat | 看模型 | 专用适配 | 需另绑 API | 先判断 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| 智谱 GLM | Chat | 看模型 | 专用适配 | 需另绑 API | 先判断 | 专用适配 | 需另绑 API | 另绑 OpenAI | 可保存 |
| 豆包方舟 | Chat | 看模型 | 通用匹配 | 需另绑 API | 先判断 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| MiniMax | Chat | 看模型 | 专用适配 | 需另绑 API | 先判断 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| 硅基流动 | Chat | 看模型 | 通用尝试 | 需另绑 API | 先判断 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| Claude | Messages | 看模型 | 专用适配 | 专用适配 | 声明两项 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 可保存 |
| Gemini | Gemini | 看模型 | 专用适配 | 专用适配 | 声明两项 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| OpenRouter API | Chat | 看模型 | 专用适配 | 需另绑 API | 先判断 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| Grok / xAI | Chat | 看模型 | 专用适配 | 专用适配 | 声明两项 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |
| Mistral | Chat | 看模型 | 专用适配 | 专用适配 | 声明两项 | 专用适配 | 需另绑 API | 另绑 OpenAI | 可保存 |
| Ollama | Chat | 看模型 | 通用尝试 | 需另绑 API | 先判断 | 通用尝试 | 通用尝试 | 另绑 OpenAI | 可保存 |
| LM Studio | Chat | 看模型 | 通用尝试 | 需另绑 API | 先判断 | 通用尝试 | 通用尝试 | 另绑 OpenAI | 可保存 |
| 自定义 API | Chat 默认 | 看模型 | 通用尝试 | 需另绑 API | 先判断 | 通用尝试 | 通用尝试 | 另绑 OpenAI | 可保存 |
| ChatGPT 会员 | Codex CLI | 看模型 | 单独搜索 | 需另绑 API | 先判断 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 可保存 |
| Google Antigravity | ACP | 本地拒绝 | 需另绑 API | 需另绑 API | 先判断 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 本地拒绝 |
| Qwen Code | ACP | 本地拒绝 | 需另绑 API | 需另绑 API | 先判断 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 本地拒绝 |
| Kimi Code | ACP | 本地拒绝 | 需另绑 API | 需另绑 API | 先判断 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 本地拒绝 |
| Mistral Vibe | ACP | 本地拒绝 | 需另绑 API | 需另绑 API | 先判断 | 需另绑 API | 需另绑 API | 另绑 OpenAI | 本地拒绝 |
| OpenRouter 登录 | OAuth + Chat | 看模型 | 专用适配 | 需另绑 API | 先判断 | 专用适配 | 专用适配 | 另绑 OpenAI | 可保存 |

- **专用适配** 表示有对应请求和结果处理逻辑。型号需要支持该功能。**声明两项** 表示可以同时发送搜索和计算声明，是否使用由服务决定。
- **先判断** 表示工具跟随聊天时，主模型先选择本轮所需能力。**需另绑 API** 表示应用会要求选择可提供该能力的连接。不会把搜索结果冒充计算结果。
- **通用匹配** 表示服务文档包含对应兼容字段。**通用尝试** 表示客户端可以发出请求，调用成功需要服务实现相应端点并返回可识别结果。
- **可保存** 只说明计划绑定合法。执行还需应用正在运行、具备模型和联网权限。纯会员搜索限同一连接和型号。ACP 支持文字及文字资料，可用独立 API 做工具协作，仍不接收聊天图片和后台任务。
- 此表按默认协议统计。自定义连接可改选 Responses、Messages 或 Gemini，能力会随协议、地址与模型变化。共用的 [地址、绘图型号及限制表](src-tauri/tool-providers.json) 不改变用户的请求目的地。

## 12 项修复记录

### C01　Gemini 绘图与编辑

仅以本轮提示词和参考图构造绘图消息，不序列化文字附件、系统提示或此前消息。

- 修复前 · 四组绘图请求都附带了文字附件标记，超出确认框所列范围。
- 回归范围 · 官方与自定义 Gemini 各测生成和编辑。见 [image.rs L70](src-tauri/src/media/image.rs#L70)、[tools.tsx L339](src/tools.tsx#L339)。
- 接口依据 · [Gemini 原生图片生成](https://ai.google.dev/gemini-api/docs/image-generation)。

### C02　工具执行状态

按目标工具核对状态、编号和结果。失败停止后续调用。智能工具没有回执时保留提示，即使另由主模型总结。成功计算可保留引用。

- 修复前 · 五组反例被接受，包括工具不匹配、执行中、Claude 搜索错误和 Gemini 执行失败。
- 回归范围 · 错误、错配、中断和嵌套结果回放。见 [evidence.rs L295](src-tauri/src/media/evidence.rs#L295)、[media.rs L231](src-tauri/src/media.rs#L231)。
- 接口依据 · [OpenAI 网页搜索](https://developers.openai.com/api/docs/guides/tools-web-search)、[OpenAI 代码解释器](https://developers.openai.com/api/docs/guides/tools-code-interpreter)、[Claude 搜索工具错误](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)、[Claude 代码执行工具](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)、[Gemini 生成接口定义](https://ai.google.dev/api/generate-content)、[ChatGPT 会员 Codex App Server](https://developers.openai.com/codex/app-server/)。

### C03　DeepSeek 云端计算

按地址和型号禁用无效计算声明。保留独立搜索，确需执行代码时引导绑定计算 API。

- 修复前 · 程序发出 code_interpreter。官方说明该类型会被忽略，智能模式即使只生成正文也可能完成。
- 回归范围 · 主地址、别名和不同型号。见 [tool_providers.rs L83](src-tauri/src/tool_providers.rs#L83)、[tool-services.ts L27](src/tool-services.ts#L27)。
- 接口依据 · [DeepSeek Responses 支持表](https://api-docs.deepseek.com/guides/responses_api/)、[DeepSeek 网页工具](https://api-docs.deepseek.com/guides/web_tools/)。

### C04　智能工具缺少计算

支持的 6 个预设同发两个工具。其余由主模型先判断，按需调用已绑定服务，缺少能力时保留草稿。[工具选择器](src/control.tsx)区分服务限制和默认型号限制。可换型号的连接允许选择，提示填写支持相应工具的型号。

- 修复前 · 17 个预设中有 12 个只发搜索或检索。百炼、Mistral 单独计算有路径，智能模式仍缺少它。
- 回归范围 · 17 预设、组合调用和桌面分流。见 [tools.tsx L103](src/tools.tsx#L103)、[media.rs L88](src-tauri/src/media.rs#L88)。
- 接口依据 · [千问百炼 代码解释器](https://help.aliyun.com/zh/model-studio/qwen-code-interpreter)、[Grok / xAI 代码执行工具](https://docs.x.ai/developers/tools/code-execution)、[Mistral 网页搜索](https://docs.mistral.ai/studio/agents/agent-tools/websearch)、[Mistral 代码解释器](https://docs.mistral.ai/studio/agents/agent-tools/code-interpreter)。

### C05　参数随协议切换失效

按实际请求协议重验思考和服务等级。只放弃不适用的选项及原协议目录，保留原对话设置。

- 修复前 · 两个原本通过 Chat 校验的参数切到 Responses 后被拒。Grok 用合成目录，DeepSeek 为对照组。
- 回归范围 · 百炼、Grok 与 DeepSeek 三组校验。见 [media.rs L36](src-tauri/src/media.rs#L36)、[provider_audit.rs L128](src-tauri/src/checks/provider_audit.rs#L128)。
- 接口依据 · [千问百炼 Responses 兼容](https://help.aliyun.com/zh/model-studio/compatibility-with-openai-responses-api)。

### C06　百炼与 Grok 新地址

前后端共用地址表。按完整主机、地区和路径识别，保留原始请求目的地，不向其他域名转发凭据。

- 修复前 · 搜索退回通用字段，计算在本地被拒。百炼改图发到 /images/edits，与其兼容接口的要求不符。
- 回归范围 · 五个地区、两种 Grok 地址和相似域名。见 [tool_providers.rs L27](src-tauri/src/tool_providers.rs#L27)、[tool-services.ts L12](src/tool-services.ts#L12)。
- 接口依据 · [千问百炼 图像生成与编辑](https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference)、[Grok / xAI 代码执行工具](https://docs.x.ai/developers/tools/code-execution)。

### C07　硅基流动编辑

按型号判断参考图数量和尺寸。Edit-2509 使用 images 列表，接受 1 到 3 张，不传 image_size。

- 修复前 · 发送 image、image2、image3 和 image_size，未按编辑型号使用参考图数组并省略尺寸。
- 回归范围 · 验证三图字段和四图拦截。见 [image.rs L21](src-tauri/src/media/image.rs#L21)、[tool-services.ts L89](src/tool-services.ts#L89)。
- 接口依据 · [硅基流动 图片生成接口](https://api-docs.siliconflow.cn/docs/api/images-generations-post)。

### C08　腾讯混元绘图

按 v3、v3.5 和预览版生成对应路径与请求体。只读取最终图片，忽略中间历史和失败结果。

- 修复前 · 记录为通用 /images/generations 和 /images/edits。官方 Hy 接口使用专用路径和消息格式。
- 回归范围 · 三版生成与编辑，超量与异常返回。见 [image.rs L31](src-tauri/src/media/image.rs#L31)、[image.rs L182](src-tauri/src/media/image.rs#L182)。
- 接口依据 · [腾讯混元 Hy 生图指南](https://cloud.tencent.com/document/product/1823/135745)。

### C09　MiniMax 搜索和出图

搜索改用 Responses。H3 图片等候 630 秒，超时、中断和网关错误提示核对任务及费用，不自动重发。

- 修复前 · 只发通用 Chat 搜索参数，图片请求 240 秒超时，无法区分服务仍在执行或已拒绝。
- 回归范围 · 本机断流、网关、限流和取消。见 [image.rs L16](src-tauri/src/media/image.rs#L16)、[network.rs L424](src-tauri/src/network.rs#L424)。
- 接口依据 · [MiniMax 服务端工具](https://platform.minimax.io/docs/guides/server-tools)、[MiniMax H3 文生图](https://platform.minimax.io/docs/api-reference/image-generation-h3-generations)、[MiniMax H3 编辑](https://platform.minimax.io/docs/api-reference/image-generation-h3-edits)。

### C10　定时任务的会员绑定

编辑、保存、恢复和执行均检查连接及型号。无 API 密钥的会员回退连接也只允许本连接同型号单独搜索。

- 修复前 · 内存数据库允许保存。运行器会拒绝会员连接作为外部工具，非手动执行还会检查网络权限。
- 回归范围 · 全部 69 种绑定、重启与批量恢复。见 [store.rs L209](src-tauri/src/store.rs#L209)、[tool-services.ts L108](src/tool-services.ts#L108)。
- 接口依据 · [ChatGPT 会员 Codex App Server](https://developers.openai.com/codex/app-server/)。

### C11　Kimi 检索上下文

确认 1 到 240 字检索词，单独发给检索接口，由主模型结合原文和资料总结。定时计划支持独立检索词。

- 修复前 · 直接进入 search_pro，查询只取本轮正文前 240 个字符，没有历史或附件。直接返回结果条目时没有再总结。
- 回归范围 · 长问题、取消、改词、计划和总结。见 [tools.tsx L287](src/tools.tsx#L287)、[runner.rs L383](src-tauri/src/runner.rs#L383)。
- 接口依据 · [Kimi 联网搜索实践](https://platform.moonshot.cn/docs/guide/use-web-search)。

### C12　用量和工具费用

按实际请求入账并按消息汇总。区分零、未上报、部分上报与未定价。已知工具费可单独显示，不重复累加。

- 修复前 · 费用可能为空。工具费在已有基础估算时才会相加。使用备用服务时单条消息统计不涵盖每一笔调用。
- 回归范围 · 组合调用、回退、缓存及计价回归。见 [runner.rs L1673](src-tauri/src/runner.rs#L1673)、[runner.rs L1681](src-tauri/src/runner.rs#L1681)。
- 接口依据 · [OpenAI 价格说明](https://developers.openai.com/api/docs/pricing)、[Claude 提示词缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[Gemini UsageMetadata](https://ai.google.dev/api/generate-content)、[DeepSeek 上下文缓存](https://api-docs.deepseek.com/guides/kv_cache)。

## 功能边界

| 功能 | 实现范围 | 使用条件和限制 | 代码 |
| --- | --- | --- | --- |
| 添加连接与测试 | 17 个预设可配置，远端 API 按协议发送凭证。模型测试仅验证一条短文本返回。 | 自定义地址要求 HTTPS 或本机 HTTP，不接受账号、查询串或片段。独立签名、其他协议和特殊鉴权不能直接推定兼容。 | [model.rs L40](src-tauri/src/model.rs#L40) |
| 模型发现与切换 | 目录解析支持部分分页、退役标记和输出模态。地址映射覆盖 14 家服务和百炼业务空间。 | 安装客户端、模型目录、地区、权限与上下文长度均会影响结果。目录可见的型号仍需验证实际能力。 | [network.rs L296](src-tauri/src/network.rs#L296) |
| 会话与流式回复 | 四种协议支持文本、多轮和常见 JSON 及 SSE 响应。终止、重试和保留部分输出由客户端管理。 | 暂停接收不能保证远端暂停或停费。项目动作还需明确成功结束标记，只有 [DONE] 不够。 | [model.rs L467](src-tauri/src/model.rs#L467) |
| 文档、截图与资料库 | 本地抽取文件文字，按协议装入请求。聊天图片采用 data URL、Base64 或 inlineData。 | 本地上限为四份资料、四张图片。文字和资料共 128000 字符，单张 PNG 或 JPEG 最多 3 MB。视觉还取决于模型，ACP 只接文字。 | [model.rs L335](src-tauri/src/model.rs#L335) |
| 自动判断与智能工具 | 6 个预设能同时声明搜索和计算。其余 11 个在跟随聊天时由模型先选搜索、计算、两项或直接回答。 | 可能多一次模型判断。缺少所需服务会提示并保留草稿，已指定的智能服务需能同时提供两项。 | [tools.tsx L103](src/tools.tsx#L103) |
| 跨服务调用 | 独立工具接收当轮输入。Kimi 只收检索词，绘图只收提示词和图片。两步执行时计算还会收到搜索结果。 | 普通工具返回主模型总结。ACP 主连接支持绑定外部 API 处理文字请求。工具失败会停止后续调用。 | [runner.rs L830](src-tauri/src/runner.rs#L830) |
| 项目检查、预览与修改 | 模型输出结构化操作，宿主校验目录、文件、命令与审批后执行。客户端账号也可以走文字决策分支。 | 依赖严格输出和可靠结束状态。可聊天不保证能完成项目动作。代码工作区与远端代码解释器相互独立。 | [agent.rs L903](src-tauri/src/agent.rs#L903) |
| 选定文件与子任务 | 选定文件需确认范围。项目子任务使用当前连接并发读取、搜索、列目录，写入和运行命令留给主任务。 | 选定文件、独立浏览器、网页导出不能派发项目子任务。并发受供应商速率和上下文限制。 | [delegation.rs L231](src-tauri/src/agent/delegation.rs#L231) |
| 补充要求与排队 | 同轮补充只给运行中、项目和连接匹配的检查、预览或修改任务。普通排队、修改和排序由应用维护。 | 不能提高权限或改变目录。ACP 不收图片。浏览器和定时任务不能使用项目同轮补充。 | [steering.rs L190](src-tauri/src/runner/followups/steering.rs#L190) |
| 浏览器和网页导出 | 内置浏览和预览在主窗口右侧打开。Windows 可将网址交给现有 Chrome，或从输入框直接用已登录的 Chrome 全选导出 Stitch，无需连接模型、再次登录或提供密钥。同一项目复用一个右侧预览标签，支持全景画布、卡片和原图对照。 | 需要可访问该项目的 Chrome 会话。普通外部链接仅打开，自动点击限定在核对过的 Stitch 项目导出流程。还原原始位置需要能匹配的参考画布。可选的 Stitch 官方接口仍需密钥。 | [浏览器](src-tauri/src/browser/dock.rs)、[Chrome](src-tauri/src/web_tasks/chrome.rs) 和 [本机导出](src-tauri/src/web_tasks/local.rs) |
| 办公、改写与成果 | 模板生成和改写依赖文字回复。文档解析、版本、归档、导出和回收站由应用处理。 | 复杂表格与长文档受上下文和输出长度约束。能导出文件不保证所有模型都能生成合格结构。 | [export.ts](src/export.ts) |
| 图片结果与云端文件 | 只接收首张可识别的图片。计算文件记录来源连接，支持 OpenAI 容器和 Mistral 文件编号。 | 限 PNG、JPEG、WebP，单张最多 20 MB。私网图片地址受限。下载需有原服务权限，文件可能过期。 | [image.rs L182](src-tauri/src/media/image.rs#L182) |
| 实时语音 | 语音走 OpenAI 官方 API 的 WebRTC 会话。可单独为语音绑定连接，使用独立语音模型。 | 当前提供商能聊天或支持自家音频接口，都不能替代此入口。还需设备、网络、麦克风及账号权限。 | [network.rs L836](src-tauri/src/network.rs#L836) |
| 定时计划 | 保存时固定模型与搜索服务，恢复时重验。Kimi 可另存检索词。模拟验证 69 种保存组合和定时检索执行。 | ACP 不允许后台计划。纯会员只能在同一连接和型号上单独搜索。自动联网需相应权限，应用须运行。 | [store.rs L209](src-tauri/src/store.rs#L209) |
| 用量、预算和费用 | 分开记下选路、工具、总结和回退请求，再按消息汇总。部分用量、零用量、未计价和已知工具费分开显示。 | 缺少价格和回执时只展示已知部分。会员与 ACP 不估算 API 费。缓存写入和不同工具的真实计价以账单为准。 | [runner.rs L1673](src-tauri/src/runner.rs#L1673) |
| 余额、限流与套餐 | DeepSeek、Kimi、硅基有余额预设。智谱、MiniMax、OpenRouter 有专用查询。ChatGPT 从账号读取额度。 | 其他 API 支持手填相对路径和字段，取决于服务端。限流响应头表示窗口，不能当成余额或剩余套餐。 | [usage_status.rs L50](src-tauri/src/usage_status.rs#L50) |
| 会员接续与账号隔离 | ChatGPT 会员通过 Codex CLI。指定的回退模式在没有密钥，或官方余额耗尽且尚无正文等条件下接续。 | 只在相应请求路径生效。普通限流、服务错误、任意 API 或远程工具不保证自动切换。 | [runner.rs L917](src-tauri/src/runner.rs#L917) |
| 本地管理与迁移 | 分组、搜索、收藏、置顶、主题、历史版本、工作区和旧数据迁移不直接调用模型。 | 重试、重写或重新生成会再次依赖选定连接。旧版腾讯行情任务走独立数据源和日历，不代表模型会联网。 | [import.rs L266](src-tauri/src/import.rs#L266) |

## 认证、模型控制和用量

| 连接 | 认证方式 | 模型目录 | 思考控制 | 快速模式 | Token | 费用估算 | 余额或套餐 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| OpenAI | 密钥 / 环境变量 | 接口及官网 | 按型号 | 指定型号 | 看回执 | 部分内置 | 自定义查询 |
| DeepSeek | 密钥 / 环境变量 | 接口及官网 | 按型号 | 未提供 | 看回执 | 部分内置 | 余额预设 |
| 千问百炼 | 密钥 / 环境变量 | 接口及官网 | 按型号 | 未提供 | 看回执 | 需配单价 | 自定义查询 |
| Kimi | 密钥 / 环境变量 | 接口及官网 | 看目录 | 未提供 | 看回执 | 需配单价 | 余额预设 |
| 腾讯混元 | 密钥 / 环境变量 | 接口及官网 | 看目录 | 未提供 | 看回执 | 需配单价 | 自定义查询 |
| 智谱 GLM | 密钥 / 环境变量 | 接口及官网 | 按型号 | 未提供 | 看回执 | 需配单价 | 内置查询 |
| 豆包方舟 | 密钥 / 环境变量 | 接口及官网 | 按型号 | 未提供 | 看回执 | 需配单价 | 自定义查询 |
| MiniMax | 密钥 / 环境变量 | 接口及官网 | 看目录 | 未提供 | 看回执 | 需配单价 | 内置查询 |
| 硅基流动 | 密钥 / 环境变量 | 接口及官网 | 按型号 | 未提供 | 看回执 | 需配单价 | 余额预设 |
| Claude | 密钥 / 环境变量 | 接口及官网 | 按型号 | 未提供 | 看回执 | 部分内置 | 自定义查询 |
| Gemini | 密钥 / 环境变量 | 接口及官网 | 按型号 | 未提供 | 看回执 | 部分内置 | 自定义查询 |
| OpenRouter API | 密钥 / 环境变量 | 网关目录 | 看目录 | 未提供 | 看回执 | 需配单价 | 内置查询 |
| Grok / xAI | 密钥 / 环境变量 | 接口及官网 | 看目录 | 未提供 | 看回执 | 需配单价 | 自定义查询 |
| Mistral | 密钥 / 环境变量 | 接口及官网 | 看目录 | 未提供 | 看回执 | 需配单价 | 自定义查询 |
| Ollama | 本机配置 | 接口或手填 | 条件支持 | 指定型号 | 看回执 | 需配单价 | 自定义查询 |
| LM Studio | 本机配置 | 接口或手填 | 条件支持 | 指定型号 | 看回执 | 需配单价 | 自定义查询 |
| 自定义 API | 按协议 | 接口或手填 | 条件支持 | 指定型号 | 看回执 | 需配单价 | 自定义查询 |
| ChatGPT 会员 | Codex 登录 | 会员目录 | 账号目录 | 账号目录 | 会员事件 | 不估算 | 账号额度 |
| Google Antigravity | 本机登录 | 客户端 | 客户端 | 客户端 | 未接收 | 不估算 | 未对接 |
| Qwen Code | 本机登录 | 客户端 | 客户端 | 客户端 | 未接收 | 不估算 | 未对接 |
| Kimi Code | 本机登录 | 客户端 | 客户端 | 客户端 | 未接收 | 不估算 | 未对接 |
| Mistral Vibe | 本机登录 | 客户端 | 客户端 | 客户端 | 未接收 | 不估算 | 未对接 |
| OpenRouter 登录 | OAuth | 系列筛选 | 看目录 | 未提供 | 看回执 | 需配单价 | 内置查询 |

对话、项目与补充要求依赖模型输出格式和上下文。项目中执行本地代码与调用厂商的云端代码解释器分开处理。计费按请求归属原连接，单条回复再汇总各步骤。缺少数据的部分不会伪装成零消耗。OpenAI 工具费以本次成功搜索数和不同容器编号数估算。内置模型价格是静态快照，自定义价格优先，实际费用以厂商账单为准。

## 适配说明与文档

- OpenAI 图片请求与实时语音使用独立接口。用户单独绑定语音服务时，当前文字对话可继续使用其他连接。见 [OpenAI GPT Image 2.6 Flare](https://developers.openai.com/api/docs/models/gpt-image-2.6-flare)、[OpenAI WebRTC 接入](https://developers.openai.com/api/docs/guides/voice-webrtc)。
- 百炼支持五个业务空间地区及三种固定地址，按用户原地址发送。搜索使用 Chat 选项，计算与智能双工具使用 Responses。见 [千问百炼 联网搜索](https://help.aliyun.com/zh/model-studio/web-search)、[千问百炼 图像生成与编辑](https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference)、[千问百炼 Responses 兼容](https://help.aliyun.com/zh/model-studio/compatibility-with-openai-responses-api)。
- 混元的 Chat 搜索与图片生成分别适配。v3 最多三张参考图，v3.5 和预览版在客户端最多四张。见 [腾讯混元 TokenHub 联网](https://cloud.tencent.com/document/product/1823/132358)、[腾讯混元 Hy 生图指南](https://cloud.tencent.com/document/product/1823/135745)。
- 智谱当前提供搜索和 GLM-Image 文生图适配。编辑参考图需单独配置图片服务。见 [智谱 GLM 联网搜索](https://docs.bigmodel.cn/cn/guide/tools/web-search)、[智谱 GLM GLM-Image](https://docs.bigmodel.cn/cn/guide/models/image-generation/glm-image)。
- 方舟在 Chat 请求中使用 web_search_options，搜索成功须有可验证的执行记录、次数或结果。图片走 Seedream 兼容请求。见 [豆包方舟 方舟联网搜索](https://docs.volcengine.com/docs/ark/web-search?lang=zh)、[豆包方舟 图像生成接口](https://docs.volcengine.com/docs/ark/image-generation?lang=zh)。
- Gemini 搜索读取 groundingChunks。绘图独立构造输入，仅发送提示词和参考图。见 [Gemini Google 搜索](https://ai.google.dev/gemini-api/docs/grounding)、[Gemini 原生图片生成](https://ai.google.dev/gemini-api/docs/image-generation)。
- OpenRouter 的密钥和 OAuth 登录都按网关接口处理。选择某厂商系列时也受网关开放范围约束。见 [OpenRouter 网关搜索工具](https://www.openrouter.ai/docs/guides/features/server-tools/web-search)、[OpenRouter 网关图片接口](https://www.openrouter.ai/docs/api/api-reference/images/generate-an-image)、[OpenRouter 登录 OAuth PKCE](https://www.openrouter.ai/docs/guides/overview/auth/oauth)。
- Grok 两个官方地址沿用用户选定的主机。单图使用 image，多图使用 images，应用最多接受四张。见 [Grok / xAI 网页搜索工具](https://docs.x.ai/developers/tools/web-search)、[Grok / xAI 图片编辑](https://docs.x.ai/developers/model-capabilities/images/editing)、[Grok / xAI 多图编辑](https://docs.grok.com/developers/model-capabilities/images/multi-image-editing)。
- Mistral 支持 Conversations 搜索、计算与文生图。按已核验的 tool_file 下载，凭据只发往原服务的文件接口。见 [Mistral Conversations](https://docs.mistral.ai/api/endpoint/beta/conversations)、[Mistral 生成和下载图片](https://docs.mistral.ai/studio/agents/agent-tools/image-generation)。
- Ollama 和 LM Studio 只按已配置的兼容端点发送。对未实现的联网搜索、计算和图片服务，可单独绑定 API。见 [Ollama OpenAI 兼容接口](https://docs.ollama.com/api/openai-compatibility)、[LM Studio 兼容端点](https://lmstudio.ai/docs/developer/openai-compat)。
- 四种 ACP 客户端使用本机账号进行文字会话。客户端请求文件、终端或内部工具时仍会被拒绝。见 [Google Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/)、[Qwen Code 认证](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/)、[Kimi Code 命令说明](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-command.md)、[Mistral Vibe 接入说明](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides)。
- [Windows 启动器](src-tauri/src/cli.rs) 优先查找原生程序。对于 npm 全局安装的 [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/) 和 [Kimi Code](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/guides/getting-started.md)，也识别已核对的 JavaScript 入口，使用本机 Node.js 单独传递路径和参数。测试用本地临时脚本验证中文、空格和特殊字符路径，未安装或启动真实厂商客户端。

## 早期版本复测记录

| 检查 | 结果 | 核对重点 |
| --- | --- | --- |
| TypeScript 与生产前端构建 | 通过 | 类型、打包和共享服务表 |
| 前端与脚本单测 | 295 项通过 | 283 项前端测试、4 项 Windows 打包测试、8 项测试隔离及清理检查 |
| Rust 调试配置 | 412 项通过 | 请求、错误处理、账号、文件、计划、数据库、网页会话、设计包、画布匹配、离线源码、Chrome 和 Windows 客户端查找 |
| Rust 发布配置 | 412 项通过 | 逐项核对与调试配置一致 |
| Rust 桌面测试配置 | 425 项通过 | 与发布配置共有 407 项，另含 18 项测试专用用例。5 项 Windows 真实启动器查找测试由调试和发布配置覆盖 |
| 兼容性回放 | 400 个用例通过 | 0 个工具误判、0 个绘图文字附件越界、0 个协议选项冲突 |
| 计划保存 | 69 种组合符合预期 | 56 种保存，13 种在保存阶段阻止 |
| Windows 桌面回归 | 20 个场景、948 个检查点全部通过 | 含工具设置、智能工具分流、ACP、Kimi、用量、项目、浏览器、补充与排队 |
| 旧版合成数据迁移 | 1,200 条导入成功 | 1,000 个会话、40,000 条消息和 200 份资料，无跳过或重复 |
| Windows x64 本地打包 | 通过 | 已核对独立程序、NSIS 安装包、CRC 与安装包内程序内容 |

修复期间，桌面回归捕获过一次计算引用丢失，随后增加了单独的引用保留测试。另一次切换客户端账号时菜单加载超时，自动测试现在核对已生效的连接、型号和目录。多标签页测试出现过一次页面状态异常，隔离复跑四次均通过，模拟页增加了输入焦点隔离。

复跑时，Mistral 模拟进程在建立 ACP 会话时意外退出。Windows 的[测试版和正式版](src-tauri/src/acp.rs)现在共用无窗口启动设置。提供商专项连续 6 轮通过，每轮包含 4 种客户端和 17 个检查点。随后新增 5 个设置页检查点，最终按 22 个统计。复跑结果没有重复计入上表。

Windows 下客户端进程尚未退出时，临时工作目录可能仍被占用。现在 [Codex 与 ACP 客户端的退出逻辑](src-tauri/src/account.rs)会等待进程释放目录，后台最多等 3 秒。已验证连续 12 次客户端握手后释放工作目录，取消模拟账号请求时保留账号文件。最后 20 份报告均无页面横向溢出，相应测试目录下也没有遗留客户端的临时工作目录。[桌面测试](tests/chat-regression.mjs)和[迁移复测](tests/migration.mjs)现在使用[独立临时工作区](tests/test-workspace.mjs)，执行完毕会清理各自的模拟数据库、缓存和样本。调试时可用 `LEYSENA_KEEP_TEST_WORKSPACE=1` 保留现场。

Windows 已验证文件短暂占用、目录被替换、所有权标记变化、指向其他目录的链接、端口冲突和中途取消。前期检查的 9 个手动预览入口在关闭后都没有残留测试进程、监听端口或工作区。测试前端单独输出到 `src-tauri/target/smoke/frontend`，另建临时目录重建正式前端，25 个文件与原 `dist` 逐字节相同。

一次综合复测在打开模型决策会话时超时。此前脚本在侧栏出现标题后立即点击，当时没有记录首条回复的状态。[模型决策测试](src/smoke-decisions.ts)现在先确认首轮消息完成，再核对选中会话、回复编号、消息内容和发送按钮，保留原超时上限。专项连续 6 次通过，每次 18 个检查点。长对话滚动单独验证了 30 个检查点。两项均已计入综合场景，不重复累加。

### 桌面场景

| 分类 | 场景名称 | 通过的检查点 |
| --- | --- | ---: |
| 会话、搜索与恢复 | `chat-sync`、`chat-find`、`sidebar-pages`、`chat-retry`、`chat-recovery`、`read-progress` | 48 |
| 补充、排队和同轮调整 | `followups`、`project-steer` | 93 |
| 提供商与多步骤调用 | `provider-routing` | 22 |
| 项目和子任务 | `project-interrupted`、`project-images`、`project-continue`、`project-manual`、`subagents` | 133 |
| 网页导出、浏览器和多标签页 | `web-export`、`web-import`、`browser-links`、`external-browser`、`agent-tabs` | 194 |
| 完整流程 | `full` | 458 |

### 浏览器和网页导出

常规自动回归会拦截真实 Chrome 操作。新增检查覆盖没有模型连接时的快捷按钮、多个项目链接的歧义、项目编号不匹配、浏览器选择和重试。单元测试另外验证旧文件、未完成下载、重命名、并发下载和用户取消等情况。

综合场景曾在首个检查点前超时。Windows 等待链显示资源管理器和 WebView2 都在等待输入法锁。已移除隐藏测试窗口多余的任务栏调用。系统阻塞解除后，在保留原有超时限制的情况下，独立复跑的 458 个检查点全部通过。本次 20 个场景连续通过，共耗时 167.7 秒。

Windows 回归使用隐藏的测试主窗口，在真实 WebView2 中打开本机模拟站点。自动测试结束时按应用正常关窗流程退出。最后 20 组场景没有再出现 WebView2 注销窗口类的 1412 错误，也未残留测试进程、监听端口和临时工作区。检查主窗口数量、标签页边界、桌面缩放、收起与恢复、登录续接、同源内嵌页面和下载。一次并行编译期间，关闭标签再打开的检查超时。隔离复跑 3 次均通过。现在会先确认原生子视图已释放，再检查重开后的登录状态。

增加模拟登录检查后，发现测试脚本曾误把所有浏览器数据放到同一个目录。已修正测试程序识别方式，正式版同时按会话分配临时目录和独立的 WebView2 配置文件标识。强制共用测试目录时，`browser-links` 和 `agent-tabs` 的 99 个检查点也通过。通过本机服务的 HttpOnly 测试 Cookie 验证同组手动标签可以延续登录，关闭后重开和文档预览不会带入该状态。测试不读取个人浏览器数据。还检查了标签标题、同名页面的区分，以及网址参数和页面标题不会进入任务操作记录。

Windows 上单独完成了[真实 Chrome 导出](tests/live-stitch.mjs)。在空白工作区的聊天输入框粘贴真实 Stitch 项目链接与中文导出要求，点击“用 Chrome 导出全部页面”。应用复用现有登录标签，核对项目后全选并提交下载。新下载到自动匹配、静态检查、打包和右侧显示合计约 114 秒。再次点预览后只有一个离线标签。未使用旧 ZIP、模型、API Key 或模拟站点。

原包有 29 份不同的 HTML、29 张页面截图、11 张独立参考图、6 份配图和 1 份设计说明。解压目录、原始源码包中的 76 个文件与本次下载逐字节一致。原始源码包另加 1 个导航页。

本轮只从用户指定的参考画布提取分组、位置、页面名称、跳转别名、样式及字体许可。引用版本的页面和图像不参与新内容生成。测试工作区只预置布局数据。41 个元素的坐标、尺寸、分组逐个核对一致。无参考资料的多页设计使用自动布局。

[离线画布检查](tests/stitch-canvas-check.js) 在应用右侧实际运行了 1,056 个断言。覆盖 6 个流程、缩放、搜索、卡片切换、11 张参考图、1 份设计规范、29 页图标字体及原图对照。60 处点击跳转和 7 处键盘入口逐个验证目标页面及返回。7 个键盘入口对应可点击卡片。新生成的离线源码包通过完整性检查，解压后 29 页在禁用页面脚本的 WebView2 中逐页加载了本地样式和图片。应用预览只运行自带的控件逻辑。没有实际扫码、打印、提交单据或调用线上业务。

可选的 Stitch API 直连按 [Google 的接口示例](https://github.com/google-labs-code/stitch-skills/blob/main/plugins/stitch-design/skills/generate-design/SKILL.md) 使用只读工具。用本地模拟服务验证两种接口、拒绝访问、取消及重试。未对 API 通道使用真实密钥。没有把个人包、密钥或项目编号加入测试样例。

### 用例统计口径

- [兼容性回放](tests/provider-audit.mjs) 启动一个不转发流量的回环服务器。[Rust 测试入口](src-tauri/src/checks/provider_audit.rs) 使用合成密钥和临时内存数据库。测试配置允许模拟代理读取请求，正常运行仍校验正式地址。
- 35 条路由覆盖 17 个预设、3 个额外协议、DeepSeek 另一型号、Grok 另一域名、5 个百炼业务空间和 8 个备用地址。400 个用例中，342 个发出 343 次本机请求，额外一次为 Mistral 图片下载。244 个接受有效回包，98 个按预期拒绝异常回包或断流，另有 55 个在发出请求前拦截、3 个仅校验切换协议后的参数。
- 68 个发出绘图请求的用例均未携带文字附件标记。覆盖 Gemini 官方和自定义协议、混元三种版本、硅基流动参考图、Grok 多图、MiniMax 超时、Mistral 文件下载与异常响应。图片样例仅用于核对请求和响应结构，无法评估真实画质。
- 计划保存矩阵将 23 种连接分别作为文字主连接、本连接搜索和固定 OpenAI 主连接的搜索服务。56 项成功保存，13 项按规则拦截，包括 4 种 ACP 的 12 种组合和 1 种纯会员跨连接搜索。另有测试覆盖批量恢复、临时密钥失效和 Kimi 定时检索。
- 发布配置与调试配置会重复运行同一批测试，结果分别列出。其中四项测试默认跳过。兼容性回放、合成迁移、指定参考画布的导出分别运行，已有 ZIP 的可选测试本轮未启用。真实 Stitch 项目通过独立桌面流程新下载并验证。没有把重复运行次数相加作为用例数。
- 工具设置使用实际 React 设置组件、临时数据库和本机连接。百炼和 DeepSeek 地址只用于组件的连接判断。测试验证可选连接、型号提示、无效型号拦截、有效型号显示和保存后读回，未使用真实账号查询模型权限。
- 最初修复兼容性时涉及的 68 个前端、脚本、JSON 和 Rust 文件已按 Prettier、rustfmt 与修改前的代码逐段比对。8 个文件仍有原有格式差异，没有新增格式差异。`git diff --check` 通过。

### 复跑命令

使用 Node.js 24、Rust stable 和本机 Tauri 构建依赖。Windows PowerShell 可使用下面的命令。桌面测试需要本机 42971 端口可用。桌面场景和迁移测试会自动创建及回收各自的临时工作区，详见 [验证说明](README.md#验证)。

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:providers
node tests/provider-audit.mjs --strict --json
npm.cmd run test:chat
node scripts/native.mjs cargo test --locked --release --manifest-path src-tauri/Cargo.toml --features custom-protocol,smoke --target-dir src-tauri/target/smoke
npm.cmd run build
npm.cmd run test:release
npm.cmd run test:migration
npm.cmd run package
```

可选的真实导出与单文件画布复跑方式见 [Stitch 验证说明](README.md#验证)。真实项目、下载内容和布局资料留在本机，不进入应用二进制或自动化测试样例。

[桌面打包工作流](.github/workflows/desktop.yml) 也会在打包前执行兼容性回放。回放仅启动回环服务器，修复后继续保留错误、断流和本地拦截用例。

### 0.4.0 本地发布文件

2026-12-28 在 Windows x64 重新打包。设置页从 Tauri 配置读取版本号，[版本测试](tests/version.test.mjs) 检查 npm、Rust、Tauri 和两份锁文件中的应用版本。桌面回归会打开设置页，将显示的版本号与正在运行的应用版本进行比较。

下列文件均位于 `release/`。独立程序和安装包的 Windows 产品版本、文件版本均为 0.4.0。安装包通过 CRC 检查，解压得到的程序与独立版逐字节一致。两个文件均未签名，未运行安装向导。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `LeysenaAI.exe` | 22,311,936 | `87be504bfc50a4a8a320814a9f4deb572bbee2a5090d14f1fecf31608ee989bc` |
| `LeysenaAI_0.4.0_x64-setup.exe` | 8,785,019 | `0927f0d03ed1f23abcc7d6703b70503211f2bebbe40c8f1be4b64afbbf86d76f` |

### 0.3.0 本地发布文件（历史记录）

本次沿用 v0.3.0，在 `release/` 保存 x64 程序及当前用户安装包，没有发布到外部渠道。文件未签名，未运行安装向导。已核对安装包长度和 CRC，在内存中解压所含程序并比较全部 22,311,936 个字节，确认与独立程序完全一致。打包生成的 25 个前端文件与发布配置测试时的文件逐字节一致。在正式程序及 17 个前端脚本中，没有发现所检查的桌面自测开关、模拟服务地址、测试密钥或实际项目编号。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `LeysenaAI.exe` | 22,311,936 | `a4cb1f21631af2679db8cc8837cd0931f2210aaf1b5923098530b149163e2acf` |
| `LeysenaAI_0.3.0_x64-setup.exe` | 8,788,819 | `4f2bf631bf7784010ffebadf1798a0adc3b9f62342fe851c680ce38e8ae9ac62` |

打包时曾出现 Windows 文件占用错误 32 和拒绝访问错误 5。前者发生在 NSIS 已经生成安装包后，独立程序上仍留有 Tauri 写入的安装类型标记。在隔离目录复现后，使用保留原始程序的选项完成打包。Windows 只发布 NSIS 格式，未使用按安装类型区分的自动更新功能。因此 [常规打包脚本](scripts/windows-package.mjs) 在首次打包和重试时都传入 [Tauri 的 `--no-binary-patching` 选项](https://v2.tauri.app/reference/cli/)。自定义构建参数、其他打包格式和 macOS 仍使用原命令。如新增其他安装格式或接入相关自动更新功能，请重新核对这项设置。

调整后的 `npm run package` 首次尝试即成功。只有编译成功、已开始生成 NSIS 安装包后出现的文件占用错误 32 会触发一次重试。其他错误和重试失败仍会返回失败状态。最终打包日志包含跳过程序改写的预期提示，以及部分前端模块体积偏大和依赖中的 `use client` 指令提醒。

### 线上验证边界

模型提供商的回放使用本机模拟响应。Windows 上单独用已登录的 Chrome 访问了真实 Stitch 项目并导出。上线前可按实际连接使用独立测试账号和无敏感内容的图片或文件，逐个核对模型发现、视觉、搜索来源、计算回执、实时语音授权及账单。自定义代理的响应结构、厂商模型变更、OAuth 或客户端登录、真实语音设备、Windows 安装向导和其他操作系统需要另行验证。
