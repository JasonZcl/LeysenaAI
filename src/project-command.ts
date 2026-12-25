// Routing and tool-use guidance only. This never supplies a command or a
// permission, and the native runner still validates every proposed action.
export function withoutApprovalRequests(text: string) {
  return text.replace(
    /(?:不用|不必|无需|不要|不需要|别)(?:再|重复|反复|每次|先|一直)*(?:问我|询问我?|让我确认|我确认|确认|审批)/g,
    "",
  );
}

const packageVerb =
  /(?:打(?:一?个|下)?包|出包|构建|编译)(?:一下|下|一次|一遍|一份|一版|一个|个)?(?=吧|啊|呀|啦|到|在|放|输出|成|为|后|并|然后|直接|按照?|发给我|给我|测试|部署|[：:\s]|$|[a-z]:[\\/]|(?:这个|当前|本|整个|新|最新的?)?(?:项目|程序|应用|客户端|桌面端|安装包|正式版|发布版|免安装版|软件|前端|后端|app|exe|release|windows)|最新版本?)/i;
const installer =
  /(?:生成|制作|打出?|出|创建)\s*(?:一?[个份])?\s*(?:新的?|最新的?)?\s*(?:Windows\s*)?(?:安装包|安装程序|免安装版|发布包|可执行文件|\.?exe\b)|安装包(?:再|重新)打(?:一下|一份|一个)/i;
const englishBuild =
  /^(?:please\s+)?(?:rebuild|build|compile|repackage|package)(?:\s+(?:the\s+|this\s+)?(?:app|project|installer|release|binary|desktop|client)\b|[.!]?$)/i;
const otherTarget =
  /照片|图片|附件|(?:文件夹?|文档|资料).{0,8}打包|压缩包|行李|饭菜|外卖|快递|合同|发票|邮件|表格|简历|\b(?:zip|rar|7z)\b/i;
const run =
  /(?:运行|执行|跑)(?:一下|一遍|一次|一轮|下)?\s*(?:这个|这条|这些|上面的?)?\s*(?:全部|所有|项目|回归|单元|集成|自动化|打包|构建)?\s*(?:测试|命令|脚本|npm\b|pnpm\b|yarn\b|cargo\b|pytest\b|make\b)|测试(?:再|都|全部)?跑(?:一下|一遍|一次|一轮)|(?:启动|重启)(?:本地|开发|项目)(?:服务|环境)|安装(?:项目)?依赖|\b(?:run (?:the )?tests?|install (?:project )?dependencies)\b/i;
const literalCommand =
  /^(?:npm|pnpm|yarn|bun|cargo|dotnet|pytest|make|cmake|mvn|gradle|pip|uv)\s+(?:run\s+)?(?:test|check|build|install|add|remove|restore|publish|package|dev|start)\b/i;
const directions =
  /(?:告诉我|教我|给我(?!执行|运行)|发我|提供|只列出|只要|只需|只想看).{0,24}(?:命令|步骤|用法|方法|教程)|(?:命令|步骤|脚本).{0,8}(?:给我|发我|是什么|怎么写)|我(?:自己|自行)(?:来|操作|执行|运行|打包|提交|上传)|\b(?:show|give|tell) me (?:the )?(?:commands?|steps?)\b(?! first)/i;
const negative =
  /(?:别|不要|不用|不必|不需要|先不|暂不|禁止|无需|不能|勿|不允许)[^，,。；;\n]{0,10}(?:打(?:一?个)?包|出包|编译|构建|运行|执行|跑测试|生成安装包)|\b(?:do not|don't|never|without)\s+(?:rebuild|repackage|package)\b/i;
const status =
  /(?:打包|构建|编译)(?:好|完|成功|完成|了|进度|情况|结果)(?:了|没|没有|吗|呢|怎么样)*[。！？!?\s]*$/;
const question =
  /怎么|如何|为什么|怎样|教我|会不会|能不能|能否|是否|是不是|可不可以|[?？]|[吗么呢][。！!\s]*$|\b(?:why|how|explain)\b/i;

export function projectCommandIntent(body: string) {
  const text = withoutApprovalRequests(body)
    .replace(
      /https?:\/\/[^\s，。！？；、]+|“[^”]*”|「[^」]*」|"[^"]*"|\x60+[^\x60]*\x60+/gi,
      " ",
    )
    .trim();
  if (negative.test(text) || status.test(text)) return "inspect";
  // A build and a request for Git instructions can coexist. Only classify
  // the delegated clause. The complete original text still goes to the model.
  const parts = text.split(/[，,。；;！!\n]+|然后(?=把?\s*git)/i);
  const other = otherTarget.test(text);
  let task = false;
  let gitAdvice = false;
  for (const raw of parts) {
    const part = raw.trim().replace(/\s+/g, " ");
    if (directions.test(part)) {
      if (/git/i.test(part)) gitAdvice = true;
      continue;
    }
    if (
      /我(?:想(?!让你)|打算|准备|刚刚?|已经|正在)|已(?:经)?(?:重新)?打包|举例|翻译|解释|叫做|比如|例如/.test(
        part,
      )
    )
      continue;
    if (
      run.test(part) ||
      literalCommand.test(part) ||
      (!other &&
        (packageVerb.test(part) ||
          installer.test(part) ||
          englishBuild.test(part)))
    )
      task = true;
  }
  if (directions.test(text) && !(task && gitAdvice)) return "advice";
  if (task) return question.test(text) ? "inspect" : "execute";
}
