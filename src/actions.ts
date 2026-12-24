import type { ApprovalMode } from "./approval";

export type CodeMode = "inspect" | "preview" | "apply";
function readOnlyCode(text: string) {
  return /(?:先|只|仅|仅仅)\s*(?:需要|进行|做)?\s*(?:阅读|看看|看一下|分析|解释|检查)|(?:不要|别|不用|不必|不能|无需|禁止|不允许|不可以|不)\s*(?:再|直接|自动|进行|实际|对.{1,16}进行)?\s*(?:修改|更改|改|写|保存|应用|动|修复|重构|更新|优化|添加|新增|执行|调整|实现|补充|完善)|只读|仅供参考|不做(?:任何)?改动|不写文件|先别动|(?:怎么|如何|怎样).{0,12}(?:改|优化|修复|实现|重构)|\b(?:read.only|(?:do not|don't|never) (?:edit|modify|change|write|apply|fix|update|refactor|implement|add|save|make changes)|without changing|explain|how (?:can|do|would))\b/i.test(
    text,
  );
}
export function codeMode(text: string): CodeMode {
  if (readOnlyCode(text)) return "inspect";
  if (
    /先(?:给|看)|预览|差异|暂不|(?:只|仅)(?:需要|要)?(?:出|生成|提供|给我)(?:一[个份])?(?:方案|差异|改动|建议)|(?:修改|优化|改进|修复)(?:方案|建议|思路)|preview only|show (?:the )?diff first/i.test(
      text,
    )
  )
    return "preview";
  return /修改|更改|改(?:动|成|一下|为|进|好|了)|完善|修复|实现|重构|更新|补齐|补充|添加|新增|优化|调整|写回|应用|直接改|开始执行|\b(?:fix|edit|implement|refactor|add|improve|update|change|apply|modify)\b/i.test(
    text,
  )
    ? "apply"
    : "inspect";
}
// A project task can be a bug report or a description of the desired result,
// without an explicit "edit" verb. Keep questions and inspection requests
// separate from the permission to act on those tasks.
function fullAccessReadOnly(text: string) {
  const request = text.trim();
  if (
    !request ||
    /^(?:你好|谢谢|好的?|收到|明白了|停下|暂停|取消|先等等|不用了|算了|结束|停止|hello|thanks?|ok|stop|cancel)[！!。.\s]*$/i.test(
      request,
    )
  )
    return true;
  if (
    /(?:不要|(?<![特区分识])别|勿|无需|不必|不用|不准|不需要|没让你|禁止|不允许|不可以|先不|暂不|不能)[^，,。；;！!\n]{0,14}(?:改|写|动|执行|操作|处理|修|解决|保存|覆盖|应用|落盘|删除|运行)|(?:只|仅)(?:需|要|想|做|进行)?\s*(?:看|查|读|分析|排查|诊断|审查|审阅|检查|解释|回答|讨论|评估)|\b(?:do not|don['’]t|never|without)\b.{0,24}\b(?:edits?|changes?|writes?|touch|apply|save|modify|fix|alter|writing|editing|modifying)\b/i.test(
      request,
    )
  )
    return true;
  if (/[?？]$|(?:吗|么呢|行不行)[。！!\s]*$/i.test(request)) return true;
  const question =
    /(?:请问|为什么|为啥|怎么办|怎么解决|怎么处理|如何|怎样|是否|能否|哪里需要|什么原因|失败原因|这是怎么|这是什么)|^(?:怎么|什么|哪[里个些]|解释|说明一下|告诉我|教我|what\b|why\b|how\b|where\b|which\b|explain\b)/i.test(
      request,
    );
  const review =
    /^(?:请|再|帮我|麻烦|继续|给我|please\s+)*\s*(?:检查|分析|看一下|看看|排查|查找|查一下|审查|审阅|评估|找出|定位|阅读|解读|诊断|了解|总结|inspect\b|review\b|audit\b|analy[sz]e\b|diagnose\b|investigate\b|summarize\b|describe\b)/i.test(
      request,
    );
  const alsoEdit =
    /(?:并且?|然后|再|直接|顺便|帮我|[，,。；;？?\n])\s*(?:请|帮我|直接)?(?:改|修改|优化|修复|解决|处理|修好|搞定|修正|实现|运行)|\band\s+(?:fix|resolve|correct|implement|update)\b/i.test(
      request,
    );
  return (question || review) && !alsoEdit;
}

function fullAccessPreview(text: string) {
  return /(?:先|仅|只|给我|提供|给出).{0,10}(?:方案|建议|思路|计划|补丁|diff)|(?:等我|需要我|经我|让我)(?:确认|批准|同意)|\b(?:suggestions?|plan first|show (?:me )?(?:the )?diff|wait for (?:my )?approval)\b/i.test(
    text,
  );
}

// Project execution has more verbs than the legacy selected-file editor. Keep
// negation and explanations ahead of runnable intent, including bare commands.
export function projectCodeMode(
  text: string,
  approval: ApprovalMode = "ask",
): CodeMode {
  if (
    (approval === "fullAccess" && fullAccessReadOnly(text)) ||
    readOnlyCode(text) ||
    /\b(?:without|not\s+yet)\s+(?:running|executing|installing|uninstalling|building|compiling|deleting|removing|renaming|moving|committing|pushing|pulling|merging|deploying|starting|testing)\b/i.test(
      text,
    ) ||
    /(?:不要|别|不用|不必|不能|无需|禁止|不允许|不可以|先不|暂不|先别|不)\s*(?:再|去|直接|自动|实际|帮我|替我|进行)?\s*(?:git\s*)?(?:删除|移除|运行|执行|安装|卸载|构建|编译|打包|重命名|移动|提交|推送|拉取|合并|部署|启动|测试)|(?:怎么|如何|怎样|为什么|是否需要).{0,32}(?:删除|移除|运行|执行|安装|卸载|构建|编译|打包|重命名|移动|提交|推送|拉取|合并|部署|启动|测试)|(?:只|仅|先)(?:需要|想|要)?(?:阅读|查看|检查|分析|解释|了解|说明)|\b(?:do\s+not|don['’]t|never|without|not\s+yet)\s+(?:(?:actually|automatically|directly)\s+)?(?:git\s+)?(?:run|execute|install|uninstall|build|compile|delete|remove|rename|move|commit|push|pull|merge|deploy|start|test)\b|\bhow\b.{0,80}\b(?:run|execute|install|uninstall|build|compile|delete|remove|rename|move|commit|push|pull|merge|deploy|start|test)\b/i.test(
      text,
    )
  )
    return "inspect";
  const mode = codeMode(text);
  if (
    mode === "preview" ||
    (approval === "fullAccess" && fullAccessPreview(text)) ||
    /先看(?:一下)?(?:命令|操作)|先(?:展示|列出)(?:命令|操作)|\b(?:show|preview)\b.{0,30}\b(?:commands?|diff|plan)\b.{0,12}\bfirst\b|\b(?:preview|plan)\s+only\b/i.test(
      text,
    )
  )
    return "preview";
  if (
    mode === "apply" ||
    /删除|移除|运行|执行|安装|卸载|构建|编译|打包|重命名|移动|提交|推送|拉取|合并|部署|启动|\b(?:run|execute|install|uninstall|build|compile|delete|remove|rename|move|commit|push|pull|merge|deploy|start)\b|^(?:(?:请|帮我|继续)\s*)?测试(?:一下|项目|代码|功能|接口|\s|$)|^\s*(?:npm|pnpm|yarn|bun|cargo|dotnet|pytest|make|cmake|mvn|gradle|pip|uv)\s+(?:run\s+)?(?:test|check|build|install|add|remove|restore|publish)\b/i.test(
      text,
    )
  )
    return "apply";
  if (approval === "fullAccess" && !followup(text)) return "apply";
  return "inspect";
}
export function inheritsProjectAgent(
  lastTool: string | undefined,
  tool: string | undefined,
  choice: boolean | undefined,
  bound: boolean,
) {
  return lastTool === "agent" && !tool && choice !== false && bound;
}
export type CodeContext = {
  paths: string;
  mode: string;
  body: string;
  agent?: boolean | number;
};
export function requireCodeContext(context: CodeContext[] | null) {
  const previous = context?.[0];
  if (!previous)
    throw Error(
      "项目或代码目录已变更，无法继续之前的任务。请重新选择项目编程，并明确本轮要处理的任务；也可切换为普通对话。",
    );
  return previous;
}
export function projectStepOutput(value: unknown) {
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "applying" in value
  ) {
    const { applying: _applying, ...output } = value;
    return Object.keys(output).length ? output : null;
  }
  return value;
}
export function projectCommandResult(value: unknown) {
  const result =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const output = typeof value === "string" ? value : result.output;
  const text = typeof output === "string" ? output : "";
  return {
    text: text
      .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      .replace(/\r\n?/g, "\n")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ""),
    error: typeof result.error === "string" ? result.error : "",
    message: typeof result.message === "string" ? result.message : "",
    exitCode:
      typeof result.exit_code === "number" || result.exit_code === null
        ? result.exit_code
        : undefined,
    durationMs:
      typeof result.duration_ms === "number" && result.duration_ms >= 0
        ? result.duration_ms
        : undefined,
    timedOut: result.timed_out === true,
    cancelled: result.cancelled === true,
    truncated: result.truncated === true,
  };
}
export function declinesWeb(text: string) {
  return /(?:不要|不必|不用|无需|禁止|别|不允许|不可以|不)\s*(?:再|去|直接)?\s*(?:联网|上网|访问|打开|读取|浏览|搜索|看网页|抓取|请求网页)|\b(?:do not|don't|without)\s+(?:browse|open|visit|fetch|access|search)/i.test(
    text,
  );
}
export function wantsPage(text: string) {
  return (
    !declinesWeb(text) &&
    /https?:\/\//i.test(text) &&
    /(?:读取|阅读|打开|访问|查看|看看|看一下|浏览|总结|概述|解读|提炼|分析|read|visit|fetch|browse|summari[sz]e|analy[sz]e).*(?:网页|链接|网站|https?:|page|link|website)/is.test(
      text,
    )
  );
}
export function followup(text: string) {
  return /^(?:继续(?:做|完善|改|修改|优化|执行|实现|处理)?|接着(?:做|改|完善)|按(?:这个|上面)(?:方案)?(?:改|做|执行)|(?:我觉得|那就|请|帮我)?(?:可以)?直接(?:改|修改|写回|应用|执行)(?:吧|了)?|开始(?:修改|执行)|continue|proceed|go ahead)[。！!\s]*$/i.test(
    text.trim(),
  );
}
export function continuesCodeTask(
  lastTool: string | undefined,
  tool: string | undefined,
  choice: boolean | undefined,
  body: string,
) {
  if (tool || choice === false) return false;
  return lastTool === "agent" || (lastTool === "code" && followup(body));
}
export function codeContinuation(
  text: string,
  previous: string,
  approval: ApprovalMode = "ask",
): CodeMode {
  const requested = projectCodeMode(text, approval);
  if (requested !== "inspect") return requested;
  if (
    approval === "fullAccess" &&
    /^(?:继续处理|继续改|接着改)[。！!\s]*$/.test(text.trim())
  )
    return "apply";
  if (/^按(?:这个|上面)(?:方案)?(?:改|做|执行)[。！!\s]*$/i.test(text.trim()))
    return "apply";
  // A bare continuation keeps the previous scope; a new read-only request wins.
  if (followup(text))
    return previous === "apply" || previous === "preview"
      ? previous
      : "inspect";
  return "inspect";
}

export function resolveCodeMode(
  text: string,
  approval: ApprovalMode,
  agent: boolean,
  previousMode?: string,
): CodeMode {
  const continuing = !!previousMode && followup(text);
  if (agent) {
    return continuing
      ? codeContinuation(text, previousMode, approval)
      : projectCodeMode(text, approval);
  }
  if (continuing) {
    if (approval === "fullAccess")
      return codeContinuation(text, previousMode, approval);
    return previousMode === "inspect" && /^继续[。！!\s]*$/.test(text)
      ? "inspect"
      : "preview";
  }
  if (approval === "fullAccess") {
    if (readOnlyCode(text) || fullAccessReadOnly(text)) return "inspect";
    if (fullAccessPreview(text)) return "preview";
    if (
      codeMode(text) === "inspect" &&
      /(?:解决|处理|修好|修正|搞定|有\s*bug|不起作用|没反应|换成|换为|改下|\b(?:resolve|broken)\b)/i.test(
        text,
      )
    )
      return projectCodeMode(text, approval);
  }
  return codeMode(text);
}
export function wantsCode(text: string) {
  return (
    /代码|源码|源文件|代码库|仓库|项目功能|项目结构|工作区|编译|函数|组件|接口|重构|单元测试|\b(?:source|code|repo|codebase|refactor|Dockerfile|Makefile)\b|[\w-]+\.(?:cs|csproj|slnx|fs|fsproj|vb|vbproj|props|targets|xaml|pyi?|tsx?|jsx?|[cm]js|vue|rs|go|java|md)\b/i.test(
      text,
    ) ||
    /(修改|重构|修复|分析|检查|优化|实现|添加|调整).*(项目|文件|模块|界面|页面|报错|\b(?:feature|module|bug|tests?)\b)/.test(
      text,
    )
  );
}

// Keep credential file names out of local suggestions and remote selectors.
export function automaticCandidate(path: string) {
  // Match the native file policy. Ignore only an exact component filename
  // here, so a sensitive parent directory still prevents recommendations.
  const candidate = path.replace(
    /(^|[\\/])appsettings\.(?:tsx|jsx|vue|svelte)$/i,
    "$1",
  );
  return !/(?:^|[\\/\s._-])(?:secrets?|credentials?|tokens?|passwords?|api[-_]?keys?|private[-_]?keys?|service[-_]?account|appsettings|local\.settings)(?:$|[\\/\s._-])/i.test(
    candidate,
  );
}
