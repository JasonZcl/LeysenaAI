export type CodeMode = "inspect" | "preview" | "apply";
export function codeMode(text: string): CodeMode {
  if (
    /(?:先|只|仅|仅仅)\s*(?:需要|进行|做)?\s*(?:阅读|看看|看一下|分析|解释|检查)|(?:不要|别|不用|不必|不能|无需|禁止|不允许|不可以|不)\s*(?:再|直接|自动|进行|实际|对.{1,16}进行)?\s*(?:修改|更改|改|写|保存|应用|动|修复|重构|更新|优化|添加|新增|执行|调整|实现|补充|完善)|只读|仅供参考|不做(?:任何)?改动|不写文件|先别动|(?:怎么|如何|怎样).{0,12}(?:改|优化|修复|实现|重构)|\b(?:read.only|(?:do not|don't|never) (?:edit|modify|change|write|apply|fix|update|refactor|implement|add|save|make changes)|without changing|explain|how (?:can|do|would))\b/i.test(
      text,
    )
  )
    return "inspect";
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
  return /^(?:继续(?:做|完善|改|修改|优化|执行|实现|处理)?|接着(?:做|改|完善)|按(?:这个|上面)(?:方案)?(?:改|做|执行)|直接(?:改|写回|应用|执行)|开始(?:修改|执行)|continue|proceed|go ahead)[。！!\s]*$/i.test(
    text.trim(),
  );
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
  return !/(?:^|[\\/\s._-])(?:secrets?|credentials?|tokens?|passwords?|api[-_]?keys?|private[-_]?keys?|service[-_]?account|appsettings|local\.settings)(?:$|[\\/\s._-])/i.test(
    path,
  );
}
