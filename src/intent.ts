// Match the requested output, preserving explicitly chosen tools and workflows.
const formatName =
  /幻灯片|演示文稿|(?<Sheet>电子表格|工作簿)|(?<![a-z0-9_])(?:(?<Word>word|docx?)|(?<Excel>excel|xlsx?|spreadsheet|workbook)|(?<Pdf>pdf)|(?<Csv>csv)|pptx?|power\s*point(?:\s+presentation)?|slide\s*deck|slides?|presentation)(?![a-z0-9_])/gi;
const createFile =
  /(?:生成|制作|创建|做|起草|写|设计|输出|导出|保存为|另存为|制成|整理成|整理为|转成|转为|转换成|转换为|改成|改为|变成|(?:来|给我|我要|想要|需要)(?:一|个|份|套|张)|\b(?:make|create|prepare|generate|design|build|produce|export|write|save as|put together)\b)[^。！？!?；;\r\n]{0,128}$/i;
const conversionTarget =
  /(?:(?:转(?:换)?(?:成|为)?|做成|变成|改成|整理成|制成|输出为|(?:导出|另存|保存)[^。！？!?；;\r\n]{0,64}[为成])\s*(?:一[份个张套])?|->|→|\b(?:convert|turn|export|save)\b[^。！？!?；;\r\n]{0,96}\b(?:into|to|as)\b(?:\s+an?)?)\s*\.?$/i;
const formatRequest =
  /^(?:的?(?:格式|形式)|文档|文件|表格)?\s*(?:输出|导出(?!为|成)|交付|发给我|给我做|帮我做|(?:生成|制作|写|做)一?[份个张]|呈现|保存)/i;
const wordLimit = /\b[0-9]+[-–]?$/i;
const otherRequest =
  /(?:只|仅|先)(?:需要|要|想|给我|提供|生成|写|做|列|输出|返回)?[^。！？!?，,；;\r\n]{0,8}(?:大纲|提纲|文案|讲稿|脚本|思路|建议|文字|文本)|(?:怎么办|怎么做|什么原因|有没有问题|是否有问题|有没有故障)[？?！!。\s]*$|\bonly (?:an? )?outline\b/i;
const questionEnding = /(?:吗|么)[？?！!。\s]*$/i;
const notACommand =
  /(?:如何|怎么|怎样|为什么|为何|教我|教程|支持(?=生成|制作|导出|做)|无法|(?<!能)不能|不要|不想|不必|不用|无需|别(?=给|帮|生成|制作|做|创建|输出|导出|写|用)|不需要|不做|禁止|是否可以|能否直接|修复|排查|检查(?:一下)?(?:之前)?生成|\b(?:how (?:can|do|to|would)|why|do not|don't|without|teach me)\b)[^。！？!?，,；;\r\n]{0,80}$/i;
const otherSubject =
  /^(?:(?:表格|文件|文档|document|file|worksheet|spreadsheet|workbook)\s*)?(?:生成|制作|导出)?(?:的|用的|所需的)?\s*(?:大纲|提纲|文案|讲稿|演讲稿|发言稿|脚本|思路|建议|图片|背景图|封面图|插图|图标|方法|教程|步骤|功能|插件|代码|工具|软件|程序|生成器|原理|怎么|如何|失败|报错|转为|转成|转换|改为|改成|宏|公式|函数|(?:python|vba|js)\s*(?:代码|脚本|程序|宏)|outline\b|script\b|generator\b|plugin\b|code\b|formula\b|macro\b|function\b|count\b)/i;
const otherOutput =
  /(?:(?:代码|脚本|插件|程序|函数|工具)(?:来|自动|用于|用来)?(?:生成|导出|制作|做)|(?:生成|写|列|起草|给我)(?:一份|一个|一篇)?(?:大纲|提纲|讲稿|文案)|(?:使用|用)\s*(?:python|vba|js)|\b(?:code|script|function|outline|python|vba)\b)[^。！？!?，,；;\r\n]{0,32}$/i;

// Match the requested deliverable, not an input document or a feature name.
// An explicit export format (e.g. "把周报导出为 PDF") still takes precedence.
function writingRequest(prompt: string) {
  for (const match of prompt.matchAll(/纪要|摘要|周报/g)) {
    const before = prompt
      .slice(Math.max(0, match.index! - 96), match.index!)
      .trimEnd();
    const end = match.index! + match[0].length;
    const after = prompt.slice(end, end + 48).trimStart();
    if (
      !/(?:整理|生成|撰写|编写|起草|写|提炼|提取|做|汇总|总结|输出|给我|我要|需要|改成|转换?成)[^。！？!?，,；;\r\n]{0,32}$/.test(
        before,
      ) ||
      notACommand.test(before) ||
      otherOutput.test(before) ||
      otherSubject.test(after) ||
      /(?:修复|实现|开发|重构|优化|程序|脚本|按钮|模块|分析|检查|查看|评价|翻译|阅读|润色)[^。！？!?，,；;\r\n]*$/.test(
        before,
      ) ||
      /^的?(?:按钮|模块|页面|入口|模板|示例|范文|标题|里|中|摘要|整理|生成|导出|怎么|为什么|如何)/.test(
        after,
      )
    )
      continue;
    return match[0] === "纪要" ? 1 : match[0] === "摘要" ? 2 : 3;
  }
}

export function detect(
  prompt: string,
  selected: number | null,
  tool = "",
): number | null {
  if (
    tool ||
    (selected !== null && selected !== 0) ||
    otherRequest.test(prompt)
  )
    return selected;
  if (questionEnding.test(prompt) && !/帮我|替我/.test(prompt)) return selected;
  let requested: number | undefined;
  for (const m of prompt.matchAll(formatName)) {
    const end = m.index! + m[0].length;
    const before = prompt.slice(Math.max(0, m.index! - 144), m.index).trimEnd();
    const after = prompt.slice(end, end + 80).trimStart();
    if (
      otherSubject.test(after) ||
      otherOutput.test(before) ||
      notACommand.test(before)
    )
      continue;
    const tags = m.groups!;
    if (tags.Word && wordLimit.test(before)) continue;
    if (
      !conversionTarget.test(before) &&
      (requested !== undefined ||
        (!createFile.test(before) && !formatRequest.test(after)))
    )
      continue;
    requested = tags.Word
      ? 5
      : tags.Excel || tags.Sheet
        ? 6
        : tags.Pdf
          ? 7
          : tags.Csv
            ? 8
            : 4;
  }
  return requested ?? writingRequest(prompt) ?? selected;
}

// null means the command is ambiguous. An empty name means the current chat's task.
const command =
  /^(?:(?:请你?|麻烦你?|你?帮我|给我|为我|帮忙)\s*)*(?:(?:删除|移除|删掉|删去|删了|删)(?:一下)?\s*(.+?)|(?:把|将)\s*(.+?)\s*(?:删除|移除|删掉|删去|删了|删))(?:吧)?$/;
const target =
  /^(?:(?:(?:已|刚刚|刚才)?(?:绑定|关联)(?:到|在|至)?)?(?:(?:当前的?|这个?|本次?|此)(?:会话|对话|聊天)(?:窗口|框)?(?:里面|里|中)?|这里|这儿|当前)?(?:(?:已|刚刚|刚才)?(?:绑定|关联))?的?\s*)?(?:这(?:一个|个|项|条)|此)?\s*(?:(?:定时任务|计划任务|定时计划|自动化任务|定时提醒)\s*(.*)|(.+?)\s*(?:定时任务|计划任务|定时计划|自动化任务|定时提醒))$/;
const quoted =
  /^(?:「([^「」]+)」|『([^『』]+)』|“([^“”]+)”|"([^"]+)"|《([^《》]+)》)$/;
const unclear =
  /^的|的$|不|别|没|勿|禁止|取消|暂停|解除|解绑|绑定|关联|会话|对话|聊天|记录|历史|消息|结果|通知|卡片|推送|所有|全部|每个|批量|这些|那些|其他|其它|任意|[一二三四五六七八九十两多几\d]+[个条项]|和|以及|或者|并|再|也|吗|呢|能否|是否|可以|怎样|怎么|如何|哪里|如果|示例|举例|功能|方法|教程|步骤|说明|删|移除|定时任务|计划任务|定时计划|自动化任务|定时提醒/;
export function removalName(input: string): string | null {
  if (input.length > 240 || /[\r\n]/.test(input)) return null;
  const match = command.exec(input.trim().replace(/[。！!]+$/, ""));
  if (!match) return null;
  const task = target.exec((match[1] || match[2]).trim());
  if (!task) return null;
  let name = (task[1] ?? task[2]).trim();
  if (!name) return "";
  const title = quoted.exec(name);
  if (title) name = title.slice(1).find(Boolean)!.trim();
  else if (!/^[\p{L}\p{M}\p{N}_ .·-]+$/u.test(name) || unclear.test(name))
    return null;
  return name.length && name.length <= 80 ? name : null;
}
export function matchingJobs<T extends { name: string; delivery?: string }>(
  jobs: T[],
  chat: string,
  input: string,
) {
  const name = removalName(input);
  return !chat || name === null
    ? []
    : jobs.filter((j) => j.delivery === chat && (!name || j.name === name));
}
function bindingTarget(body: string) {
  const quoted = [
    ...body.matchAll(/[「“"《『【]([^」”"》』】]+)[」”"》』】]/g),
  ];
  if (quoted.length)
    return {
      name: quoted.length === 1 ? quoted[0][1].trim() : "",
      all: false,
      generic: false,
    };
  const subject = body
    .trim()
    .replace(/^(?:(?:请你?|麻烦你?|你?帮我|给我|把|将|让)\s*)+/, "")
    .split(
      /(?:绑定|改绑|关联|迁移|转移|接入|发送到|投递|转发到|转到|推送到|同步到)/,
    )[0]
    .replace(/(?:的(?:结果|输出|消息|报告))?(?:都|一起)?\s*$/, "")
    .trim();
  const name = subject
    .replace(/^(?:之前|已有|原来|当前|刚才|上次|以前)的?/, "")
    .replace(
      /^(?:定时任务|计划任务|定时计划|自动化任务|定时提醒|任务)\s*|(?:定时任务|计划任务|定时计划|自动化任务|定时提醒|任务)$/g,
      "",
    )
    .trim();
  return {
    name,
    all: /^(?:所有|全部|每一个|每个)的?$/.test(name) && name !== subject,
    generic: !name,
  };
}
export function bindingJobs<T extends { name: string }>(
  jobs: T[],
  body: string,
): T[] {
  const target = bindingTarget(body);
  if (target.all) return jobs;
  const found = target.generic
    ? jobs
    : jobs.filter(
        (j) => j.name.trim().toLowerCase() === target.name.toLowerCase(),
      );
  return found.length === 1 ? found : [];
}
export function scheduleIntent(
  body: string,
  jobs: { name: string }[] = [],
): "list" | "bind" | "remove" | "new" | null {
  const b = body.trim();
  if (removalName(body) !== null) return "remove";
  if (
    /^(?:(?:请|帮我|给我|麻烦|你|能不能|可以)\s*)*(?:列出|显示|查看|看看|查询|查查|看一下|打开)?(?:一下|我|有|之前|已有|现在|当前|创建过?的|全部|所有|哪些|的|\s)*(?:定时任务|计划任务|定时计划|自动化任务)(?:列表|有哪些|有几个|是什么|吗|呢|[ ？?。！!])*$/.test(
      b,
    )
  )
    return "list";
  if (/删除|删掉|删去|删了|移除|解绑|不要|禁止|如何|怎么|[?？]$/.test(b))
    return null;
  const request = b.replace(/^(?:(?:请你?|帮我|给我|从今天起)\s*)+/, "");
  if (/^(?:查看|查询|列出|显示|看看).{0,8}定时任务/.test(request))
    return "list";
  if (
    /^(?:创建|新建|新增|添加|设置|安排).{0,55}?(?:定时任务|定时提醒|计划任务|定时计划|自动化任务)(?!的(?:教程|示例|步骤|方法))|^提醒我/.test(
      request,
    ) ||
    /^(?:每(?:隔|天|周|星期|个工作日|工作日|日|[一二三四五六七八九十两\d]+\s*(?:分钟|小时))|明天|明早|明晚|后天|今天|今晚|下周).*(?:提醒|发送|生成|推送|执行|运行|播报|通知|汇报|汇总|查询|检查|报告|分钟|小时)/.test(
      request,
    )
  )
    return "new";
  const bare = bindingTarget(b).name.toLowerCase();
  const cmd = b.replace(/[「“"《『【][^」”"》』】]+[」”"》』】]/g, "「名称」");
  if (
    !/别|取消|停止|解除|是否|可以|如果|支持|示例|教程|解释|说明/.test(cmd) &&
    (/任务|计划|定时提醒|「名称」/.test(cmd) ||
      jobs.some((j) => j.name.toLowerCase() === bare)) &&
    /(?:绑定|改绑|关联|迁移|转移|接入|发送到|投递|转发到|转到|推送到|同步到).*(会话|对话|聊天|这里|这儿|这边)|(?:绑定|接收).{0,8}(定时任务|计划)|(?:任务|计划).*绑定/.test(
      cmd,
    )
  )
    return "bind";
  return /^定时任务/.test(request) ? "new" : null;
}
