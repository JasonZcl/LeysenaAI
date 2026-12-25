import type { ApprovalMode } from "./approval";
import type { Draft, Msg } from "./core";
import { detect } from "./intent.ts";
import {
  projectCommandIntent,
  withoutApprovalRequests,
} from "./project-command.ts";

export type CodeMode = "inspect" | "preview" | "apply" | "browser";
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
    /(?:不要|(?<![特区分识])别|勿|无需|不必|不用|不准|不需要|没让你|禁止|不允许|不可以|先不|暂不|不能)[^，,。；;！!\n]{0,14}(?:改|写|动|执行|操作|处理|修|解决|保存|覆盖|应用|落盘|删除|运行)|(?:只|仅)(?:需|要|想|做|进行)?\s*(?:看|查|读|分析|排查|诊断|审查|审阅|检查|解释|描述|识别|回答|讨论|评估)|\b(?:do not|don['’]t|never|without)\b.{0,24}\b(?:edits?|changes?|writes?|touch|apply|save|modify|fix|alter|writing|editing|modifying)\b/i.test(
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
    /(?:并且?|然后|再|直接|顺便|帮我|[，,。；;？?\n])\s*(?:请|帮我|直接)?(?:改|修改|优化|修复|解决|处理|修好|搞定|修正|实现|运行|(?:重新)?(?:打包|构建|编译))|\band\s+(?:fix|resolve|correct|implement|update)\b/i.test(
      request,
    );
  return (question || review) && !alsoEdit;
}

function fullAccessPreview(text: string) {
  return /(?:先|仅|只|给我|提供|给出).{0,10}(?:方案|建议|思路|计划|补丁|diff)|(?:等我|需要我|经我|让我)(?:确认|批准|同意)|\b(?:suggestions?|plan first|show (?:me )?(?:the )?diff|wait for (?:my )?approval)\b/i.test(
    text,
  );
}

// "不用再问我，直接改" negates a confirmation, not the edit. A preliminary
// inspection is also different from an instruction to *only* inspect.
function projectDirective(text: string) {
  return withoutApprovalRequests(text)
    .replace(
      /先(?=(?:检查|分析|排查|看看|看一下|阅读)[^。！？?\n]{0,30}(?:然后|接着|再|并且?|之后|后)\s*(?:帮我|直接)?(?:改|修改|修复|解决|优化|处理|实现|运行|测试|重新打包|打包|构建|编译))/g,
      "",
    )
    .replace(
      /(?:为什么|为啥|怎么)不能(?:直接)?(?:写代码|改代码|修改代码|编辑文件)(?=[^。！？?\n]*(?:你|请|帮我|直接|赶紧|快点)+(?:改|优化|修复|处理|实现))/,
      "",
    )
    .trim();
}

// Project execution has more verbs than the legacy selected-file editor. Keep
// negation and explanations ahead of runnable intent, including bare commands.
export function projectCodeMode(
  text: string,
  approval: ApprovalMode = "ask",
): CodeMode {
  // A rejected web operation is not an instruction to run a project task.
  // Ignore URL contents when distinguishing it from separate development work.
  if (declinesWeb(text)) {
    const request = browserDirective(text);
    if (!wantsCode(request) && !wantsProjectWork(request)) return "inspect";
    text = request;
  }
  if (approval === "fullAccess") text = projectDirective(text);
  const command = projectCommandIntent(text);
  if (
    command === "advice" ||
    command === "inspect" ||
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
    command === "execute" ||
    /删除|移除|运行|执行|安装|卸载|构建|编译|打包|重命名|移动|提交|推送|拉取|合并|部署|启动|\b(?:run|execute|install|uninstall|build|compile|delete|remove|rename|move|commit|push|pull|merge|deploy|start)\b|^(?:(?:请|帮我|继续)\s*)?测试(?:一下|项目|代码|功能|接口|\s|$)/i.test(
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
function declinesBrowser(text: string) {
  return /(?:不要|不必|不用|无需|禁止|不允许|不可以|不能|不准|不需要|别|勿|先不|暂不|不)\s*(?:再|去|直接|自动|尝试)?\s*(?:使用|调用|启动|打开|通过|用|在|让)?\s*(?:独立|内置|项目|你的|这个)?浏览器|\b(?:do\s+not|don['’]t|never|without)\s+(?:(?:use|using|open|opening|launch|launching|via|in)\s+)?(?:(?:the|a|your|built-in|integrated|project)\s+)*browser\b/i.test(
    text,
  );
}
export function declinesWeb(text: string) {
  // A rejected browser request must not silently fall back to fetching the
  // same page through the ordinary web reader or automatic search tool.
  const request = browserDirective(text);
  return (
    declinesBrowser(request) ||
    /(?:不要|不必|不用|无需|禁止|别|勿|不允许|不可以|不能|不准|不需要|先不|暂不|不)\s*(?:再|去|直接|自动)?\s*(?:联网|上网|访问|打开|读取|浏览|搜索|看网页|抓取|请求网页)|\b(?:do\s+not|don['’]t|never|without)\s+(?:browse|browsing|open|opening|visit|visiting|fetch|fetching|access|accessing|search|searching)\b/i.test(
      request,
    )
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
  if (lastTool === "code") return followup(body);
  if (!inheritsProjectAgent(lastTool, tool, choice, true)) return false;
  return (
    followup(body) ||
    wantsCode(body) ||
    wantsProjectWork(body) ||
    /^(?:(?:请|你|帮我|再|接着|继续|先|只)\s*)*(?:看一下|检查|分析|排查|修复|调整|改一下|优化|试一下|重试|回滚|撤销|运行|测试|预览|看差异|看改动|只读|不要修改|为什么失败|改好了吗|还有问题吗|进度如何|结果呢|还是不行|没修好)(?:一下|了吗|吗|呢|吧|啊)?[！!？?。.\s]*$/.test(
      body.trim(),
    )
  );
}
export function codeContinuation(
  text: string,
  previous: string,
  approval: ApprovalMode = "ask",
): CodeMode {
  // Short follow-ups refer to the current browser task, not a grant of
  // workspace access. A new, explicit development task is routed separately.
  if (previous === "browser" && followup(text)) return "browser";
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
    return previous === "apply" ||
      previous === "preview" ||
      previous === "browser"
      ? previous
      : "inspect";
  return "inspect";
}

function browserDirective(text: string) {
  // URL paths and query parameters must never grant workspace capabilities.
  return text.replace(/https?:\/\/[^\s，。！？；、]+/gi, " URL ").trim();
}

function browserTaskMode(text: string, approval: ApprovalMode): CodeMode {
  const request = browserDirective(text);
  if (/[?？]$|(?:吗|行不行)[。！!\s]*$/.test(request)) return "inspect";

  // Previewing a live web page is not a request to preview a source diff.
  // Leave explicit code/diff/command previews under the existing policy.
  const task = request.replace(
    /预览(?=\s*(?:(?:当前|这个|本地|本机|开发|目标|项目|的)*\s*(?:页面|网页|网站|首页|站点|效果|地址|链接|URL)|$))/gi,
    "浏览",
  );
  const mode = projectCodeMode(task, approval);
  if (mode === "preview") return "preview";
  if (fullAccessPreview(task)) return "inspect";

  // Only explicit development work may retain project execution rights.
  // In particular, clicking a web page's delete/submit button, filling a form,
  // or testing a page does not itself authorize file or terminal operations.
  const workspaceTask =
    /(?:修复|修好|优化|重构|实现|完善|调整|修改|更改|编辑|更新|添加|新增|删除|移动|重命名)\s*(?:一下|这个|当前|本|项目中|项目里|的)*\s*(?:代码|源码|项目|文件|组件|模块|样式|接口|逻辑|页面|功能|布局|问题|错误|缺陷|bug)|(?:修复|修好|重构|优化|修改代码|实现功能)(?:完成)?(?:后|再|并|然后)|(?:启动|运行|构建|编译|打包|安装|执行)\s*(?:一下|这个|本地|本机|开发|项目|的)*\s*(?:服务器|服务|项目|命令|测试|依赖|脚本|构建|npm|pnpm|yarn|cargo)|\b(?:npm|pnpm|yarn|bun|cargo)\s+(?:run|start|dev|build|test|check|install)\b|\b(?:fix|refactor|implement|modify|edit|improve|build|compile)\s+(?:(?:the|this|a)\s+)?(?:code|project|app|component|page|layout|bug|issue|feature|file|module)\b|\b(?:start|run)\s+(?:the\s+)?(?:dev(?:elopment)?\s+server|project|tests?|build)\b/i.test(
      task,
    );
  if (workspaceTask && mode === "apply" && !fullAccessReadOnly(task))
    return "apply";
  return "browser";
}

export function resolveCodeMode(
  text: string,
  approval: ApprovalMode,
  agent: boolean,
  previousMode?: string,
): CodeMode {
  const continuing = !!previousMode && followup(text);
  if (agent) {
    if (continuing) return codeContinuation(text, previousMode, approval);
    if (wantsProjectBrowser(text)) return browserTaskMode(text, approval);
    return projectCodeMode(text, approval);
  }
  // Switching to selected files must not inherit browser capabilities.
  if (continuing && previousMode === "browser") return "inspect";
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

// A bound project can receive a task without a filename or a toolbar click.
// Keep unrelated chat (including document templates) out of the project runner.
function featureChange(text: string) {
  const ui =
    /功能|按钮|菜单|输入框|侧边?栏|工具栏|界面|页面|弹出?框|图标|样式|模块|导出|导入|选项卡|下拉框|导航栏|地址栏|标签页|标签栏|浏览器|对话框|\b(?:tabs?|toolbar|sidebar|address bar)\b/i;
  return (
    ui.test(text) &&
    /加(?!载)|新增|修改|改进|优化|完善|实现|移除|删除|调整|修复|重做|改造|简化|隐藏|去掉|换掉|改下|改一下|改成|换成|重构|缩小|放大|太占|遮住|挡住|挤掉|显示不全|放不下|只(?:能)?(?:打开|显示|创建)了?(?:浏览器)?\s*[一1]个|\b(?:fix|change|improve|resize)\b/i.test(
      text,
    )
  );
}

function issueFix(text: string) {
  return /(?:解决|处理|修复|修好|搞定|修正|改掉|修一下).{0,16}(?:问题|故障|错误|缺陷|阶段|这[些个]|上[述面])|(?:问题|故障|错误|缺陷|这[些个]|上[述面]).{0,16}(?:解决|处理|修复|修好|搞定|修正|改掉|修一下)/.test(
    text,
  );
}

// An image can be evidence for a project task. Detect the requested action
// before treating "图片" + "优化" as a request to edit the picture itself.
function projectFeedback(body: string, ongoing: boolean) {
  const text = browserDirective(body);
  if (
    /项目(?:里的?|中的?|的)?(?:代码|源码|文件|实现)/.test(text) ||
    featureChange(text) ||
    (issueFix(text) && /问题|故障|错误|缺陷/.test(text))
  )
    return true;
  if (!ongoing) return false;
  if (/压缩|裁剪|抠图|美化|润色|翻译|改写|总结|提炼/.test(text)) return false;
  return (
    /(?:占(?:用)?(?:太多|空间|位置|地方)|太占|挡住|遮住|挤在一起|显示不全|看不全|点不动|还是不行|没修好|没生效|没变化|又出现了)/.test(
      text,
    ) ||
    /(?:按|照|参考|根据|对照)(?:这[张个些]|第)?(?:截?图|图片|图中)[^。！？\n]{0,28}(?:改一下|改成|调整|改好|优化|修正|改进)/.test(
      text,
    )
  );
}
function wantsProjectWork(text: string) {
  return (
    projectCommandIntent(text) === "execute" ||
    featureChange(text) ||
    issueFix(text) ||
    /(?:先|请|帮我)?(?:检查|分析|排查|定位)[^。！？?\n]{0,30}(?:然后|接着|再|并且?|之后|后)\s*(?:帮我|直接)?(?:修改|修复|解决|优化|修好)|\b(?:fix|improve|add|remove|update|implement)\b.{0,36}\b(?:buttons?|features?|menus?|UI|sidebar|export|import)\b/i.test(
      text,
    ) ||
    /(?:这个|当前|本|整个)?项目(?:里|中|的|有|还|需|能|代|编|$)|(?:处理|检查|运行|构建|启动|打包|测试|完善|优化|修复|分析|改进)(?:这个|本|当前|整个)?项目|运行测试|跑(?:一下)?测试|安装依赖|测试失败|报错|闪退|没反应|不起作用|有\s*bug|\b(?:bug|broken|failing tests?|run (?:the )?tests?|build (?:the )?project)\b/i.test(
      text,
    ) ||
    /(?:直接|帮我|继续|接着|快点|赶紧|开始|抓紧|请你)(?:帮我|把它|全部|都|直接|继续|先|再|做完|快点)*(?:干完|搞定|改好|修改|改|优化|完善|修复|实现|执行|写回|处理完|操作)(?:[吧啊了下！!。，,\s]*$|.{0,16}阶段)|(?:按钮|侧栏|菜单|界面|页面).{0,12}(?:换成|改成|卡住|没用|失效|不显示)/i.test(
      text,
    )
  );
}

type CodeDraft = Pick<
  Draft,
  "body" | "tool" | "codeAgent" | "workflow" | "paths"
> & {
  files?: { length: number };
  images?: { length: number };
};

function contentRequest(draft: CodeDraft, feedback: boolean) {
  const { body } = draft;
  if (detect(body, null) !== null) return true;
  // A document or photo can mention a product feature without requesting
  // work on the product. Respect an explicit non-project target.
  const imageTask =
    /(?:处理|优化|修改|美化|裁剪|压缩)(?:一下)?(?:这|那)?[一二两三四]?[个张]?(?:图片|照片|截图)(?:本身|的画质|的清晰度|的亮度|的颜色|[，。！!\s]*$)|(?:只|仅)(?:需|要)?(?:看|分析|解释|描述|识别)(?:一下)?(?:这张)?(?:图片|截图|照片)/;
  const writingTask =
    /(?:优化|润色|改写|翻译|总结)[^，。！？!\n]{0,32}(?:邮件|信件|文章|文案|合同|简历)(?:本身|[，。！!\s]*$)/;
  if (imageTask.test(body) || writingTask.test(body)) return true;
  const hasAttachment = draft.files?.length || draft.images?.length;
  const content =
    /附件|图片|照片|截图|这份文件|这份资料|邮件|信件|文案|文章|材料|会议纪要|周报|摘要|表格|合同|简历/.test(
      body,
    );
  if (!hasAttachment && !content) return false;
  // A bug screenshot or specification can still be an implementation request.
  if (
    feedback ||
    /修复|实现|重构|运行测试|开发|(?:改动?|优化|完善|调整|修改)(?:当前|这个)?(?:项目|代码|源码|组件)/.test(
      body,
    )
  )
    return false;
  return /分析|检查|阅读|看看|看一下|总结|整理|提取|提炼|解释|评价|翻译|解读|改写|润色|写一|起草|撰写|优化|摘要|概括|汇总|是什么|\b(?:summari[sz]e|review|analy[sz]e|translate|rewrite)\b/i.test(
    body,
  );
}

// Explicit interactive browsing is different from fetching a URL as text.
// Do not infer instructions from URL paths, fragments or query parameters.
export function wantsProjectBrowser(text: string) {
  const request = text
    .replace(/https?:\/\/[^\s，。！？；、]+/gi, " URL ")
    .trim();
  if (
    !request ||
    declinesWeb(request) ||
    /(?:不要|不用|无需|禁止|不允许|不可以|不能|别|先不|暂不)\s*(?:再|去|直接|自动)?\s*(?:使用|调用|启动|打开|通过|用|在)?\s*(?:独立|内置|项目)?浏览器|\b(?:do not|don['’]t|never|without)\s+(?:(?:use|using|open|launch)\s+)?(?:the\s+|a\s+)?browser\b/i.test(
      request,
    ) ||
    /(?:如何|怎么|怎样|为什么|是否支持|能否支持|教我|介绍一下)|^(?:what|why|how|explain)\b/i.test(
      request,
    )
  )
    return false;
  const browser =
    /(?:使用|调用|通过|用|在|让|启动|打开)\s*(?:独立|内置|项目|你的|这个)?浏览器|浏览器(?:中|里)?\s*(?:打开|访问|查看|检查|测试|验证|点击|输入|填写|滚动|刷新|返回|预览)|\b(?:use|using|with|via|in|open|launch)\s+(?:(?:the|a|your|built-in|integrated|project)\s+)*browser\b/i.test(
      request,
    );
  const localPreview =
    /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?=[/?#\s，。！？；、]|$)/i.test(
      text,
    );
  const operation =
    /打开|访问|查看|检查|测试|验证|预览|点击|输入|填写|滚动|刷新|返回|前进|读取页面|网页快照|\b(?:open|visit|navigate|inspect|test|verify|preview|click|fill|scroll|reload|refresh|snapshot|go back)\b/i.test(
      request,
    );
  return operation && (browser || localPreview);
}

// Both the composer and prepare() use this decision. An explicitly selected
// file set must never gain a terminal just because full access is enabled.
export function codeRoute(
  draft: CodeDraft,
  approval: ApprovalMode | undefined,
  bound: boolean,
  lastTool?: string,
): { agent: boolean; inherit: boolean; fixedMode?: "browser" } | undefined {
  const { body, tool, codeAgent } = draft;
  // The browser picker selects a capability boundary, not a hint for the
  // intent classifier. A new selection never inherits project paths or mode.
  if (tool === "browser")
    return { agent: true, inherit: false, fixedMode: "browser" };
  if (tool === "code")
    return {
      agent: codeAgent === true,
      inherit:
        codeAgent === true &&
        bound &&
        lastTool === "agent" &&
        !draft.paths?.length &&
        followup(body),
    };
  if (!bound || tool || codeAgent === false || draft.workflow != null) return;
  if (projectCommandIntent(body) === "advice") return;
  const feedback = projectFeedback(body, lastTool === "agent");
  if (contentRequest(draft, feedback)) return;
  // Only an existing project-agent context or the user's full-access
  // preference can select project execution automatically. Browser actions
  // still require a separate native approval for every individual operation.
  if (
    !draft.paths?.length &&
    (approval === "fullAccess" || lastTool === "agent") &&
    wantsProjectBrowser(body)
  )
    return { agent: true, inherit: lastTool === "agent" };
  if (wantsPage(body)) return;
  if (
    (!draft.paths?.length &&
      continuesCodeTask(lastTool, tool, codeAgent, body)) ||
    (lastTool === "agent" && !draft.paths?.length && feedback)
  )
    return { agent: lastTool === "agent", inherit: true };
  const code = wantsCode(body);
  if (
    approval === "fullAccess" &&
    !draft.paths?.length &&
    (code || wantsProjectWork(body))
  ) {
    const inherit =
      lastTool === "code" &&
      /上[面次轮述]|前[面一]|刚才|这些|那[些个]|这\s*\d+\s*[项个]|继续|接着|报告|方案|直接帮我|按(?:照)?(?:这个|此|刚才)/.test(
        body,
      );
    return { agent: true, inherit };
  }
  if (code) return { agent: false, inherit: false };
}

// Recover a misrouted request only from consecutive user turns leading back
// to a verified project run. Never infer instructions from the assistant.
export function interruptedProjectTask(
  draft: CodeDraft,
  approval: ApprovalMode | undefined,
  messages: readonly Msg[],
) {
  if (
    approval !== "fullAccess" ||
    !followup(draft.body) ||
    draft.workflow != null ||
    draft.codeAgent === false ||
    (draft.tool && !(draft.tool === "code" && draft.codeAgent)) ||
    draft.paths?.length ||
    draft.files?.length ||
    draft.images?.length
  )
    return;
  let repeatedBuild: Msg | undefined;
  for (let i = messages.length - 1; i >= 2; i -= 2) {
    const reply = messages[i];
    const request = messages[i - 1];
    if (
      reply.user !== 0 ||
      request.user !== 1 ||
      request.id + 1 !== reply.id ||
      reply.state !== "done" ||
      request.state !== "done" ||
      reply.workflow != null ||
      request.workflow != null ||
      (reply.resumeKind !== "chat" && reply.resumeKind !== "inspection")
    )
      return;
    if (
      /^(?:继续|继续做|接着做|continue|proceed|go ahead)[。！!\s]*$/i.test(
        request.body.trim(),
      )
    ) {
      if (request.pictures || request.filenames !== "[]") return;
      continue;
    }
    const anchor = messages[i - 2];
    const build =
      projectCommandIntent(request.body) === "execute" &&
      /打包|构建|编译|安装包|\b(?:re)?build\b/i.test(request.body);
    const edit =
      (projectFeedback(request.body, true) || wantsCode(request.body)) &&
      (codeMode(request.body) === "apply" || issueFix(request.body));
    if (
      reply.resumeKind !== "chat" ||
      anchor.state !== "done" ||
      (!build && (repeatedBuild || !edit))
    )
      return;
    const original = {
      body: request.body,
      workflow: null,
      images: { length: request.pictures },
      files: { length: request.filenames === "[]" ? 0 : 1 },
    };
    const route = codeRoute(original, approval, true, "agent");
    if (
      route?.agent &&
      !wantsProjectBrowser(request.body) &&
      resolveCodeMode(request.body, approval, true) === "apply"
    ) {
      if (anchor.resumeKind === "project" || anchor.resumeKind === "inspection")
        return {
          anchorId: anchor.id,
          request: repeatedBuild ?? request,
          mode: "apply" as const,
        };
      if (
        !repeatedBuild &&
        build &&
        anchor.resumeKind === "chat" &&
        /按(?:照)?(?:这个|此|上面|之前|刚才).{0,12}打包/.test(request.body)
      ) {
        repeatedBuild = request;
        continue;
      }
    }
    return;
  }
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
