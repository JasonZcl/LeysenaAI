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
