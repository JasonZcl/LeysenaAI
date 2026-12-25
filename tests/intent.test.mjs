import test from "node:test";
import assert from "node:assert/strict";
import { matchingJobs, removalName } from "../src/intent.ts";
import { projectConversationPayload } from "../src/actions.ts";
import {
  assertDecisionInput,
  boundProject,
  inputFor,
} from "./decision-input.mjs";
const requests = [
  ["生成一份会议纪要", 1],
  ["整理纪要", 1],
  ["请将以下会议内容整理成会议纪要", 1],
  ["提炼摘要", 2],
  ["帮我把附件整理成一页摘要", 2],
  ["提炼会议纪要的摘要", 2],
  ["起草周报", 3],
  ["根据会议纪要写一份项目周报", 3],
  ["帮我整理这个项目的周报", 3],
  ["整理本周周报，导出为 PDF", 7],
  ["生成一份 Word 版会议纪要", 5],
  ["帮我做一个包含商品、单价和数量的 Excel 表格", 6],
  ["请生成 Excel 采购明细", 6],
  ["请做一张包括商品，单价，数量的 eXceL 表格。", 6],
  ["请用 Excel 做个采购清单", 6],
  ["制作一份按类别分组的 Excel 表格", 6],
  ["把上面的数据保存为 .XLSX", 6],
  ["可以帮我生成一份采购工作簿吗？", 6],
  ["生成一份电子表格", 6],
  ["Create an Excel workbook from the supplied CSV file.", 6],
  ["Convert this Word file to an Excel spreadsheet.", 6],
  ["写一份 Word 格式的采购报告", 5],
  ["把 PPT 转成 Word 文档", 5],
  ["把 PDF 转为 .DoCx", 5],
  ["请用 Word 格式输出", 5],
  ["用 Word 写一份采购合同", 5],
  ["Export this report as a Word document.", 5],
  ["生成一份采购流程说明，导出为 PDF 文件", 7],
  ["Word 转 PDF", 7],
  ["不要 Excel，帮我生成 PDF。", 7],
  ["Export the Excel workbook as a PDF.", 7],
  ["Turn an existing CSV into a PDF.", 7],
  ["把 Excel 另存为 CSV", 8],
  ["请导出 Excel 中的数据为 CSV。", 8],
  ["请生成一个 csv 文件", 8],
  ["Please export the table as .CSV.", 8],
  ["把采购记录从 Word 转成一份 PPT", 4],
  ["我是一个产品经理但是讲采购智能体，你帮我生成一个幻灯片", 4],
  ["帮我做一份 8 页的采购智能体 PPT", 4],
  ["帮我把这份资料整理成pptx", 4],
  ["根据上面的对话生成一套演示文稿", 4],
  ["请以 PowerPoint 格式导出", 4],
  ["请直接导出为 .PpTx", 4],
  ["我需要一份介绍新产品的幻灯片", 4],
  ["请将材料改成演示文稿。", 4],
  ["用 PPT 格式输出", 4],
  ["能不能帮我制作一份介绍采购工具的 PPT", 4],
  ["做一份幻灯片，说明如何操作采购智能体", 4],
  ["把这份文案转成 PPT", 4],
  ["根据下面的大纲制作一套幻灯片", 4],
  ["可以帮我做一份介绍采购智能体的 PPT 吗？", 4],
  ["Please create a PowerPoint presentation on procurement.", 4],
  ["Make a 10-slide deck for our customers.", 4],
];
const ordinary = [
  "幻灯片没问题了   你检查一下生成excel word这些有没有问题",
  "请分析这份 Excel 表格",
  "Excel 生成错误怎么办？",
  "你能做 Excel 吗？",
  "帮我检查生成 PDF 的问题",
  "如何生成 Word 文档",
  "不要生成 PDF，直接回复",
  "请生成一份 Word 大纲",
  "给我写一个 Excel 公式",
  "写个导出 Word 的脚本",
  "用 Python 创建 xlsx 文件",
  "请写一个生成 PDF 的程序",
  "修复生成 CSV 的功能",
  "开发 Excel 导出工具",
  "请生成 WordPress 文档",
  "导出 PDF 的方法",
  "Write a 300-word summary.",
  "Write a 200 word article about procurement.",
  "Write a Python script to create a CSV file.",
  "How do I generate a spreadsheet?",
  "Generate a Word document outline",
  "Write an Excel formula to add two columns.",
  "为什么不能生成幻灯片，是模型的问题吗？",
  "请分析这份 PPT 的不足",
  "会议纪要",
  "请分析这份周报",
  "怎么写周报",
  "请不要生成会议纪要",
  "提炼摘要功能为什么没了",
  "帮我写一个生成周报的脚本",
  "给项目加周报功能",
  "给项目添加一个起草周报按钮",
  "修复 PDF 导出",
  "修复生成会议纪要失败的问题",
  "你能做PPT吗？",
  "如何制作一个演示文稿",
  "不要生成PPT，只需要文字",
  "请帮我做一份 PPT 大纲",
  "生成一份幻灯片的演讲稿",
  "请写介绍PPT制作方法的文章",
  "做一张 PPT 封面图",
  "给上面的PPT提建议",
  "帮我写一个可以生成 PPT 的程序",
  "我想开发PPT生成器",
  "修复导出 PPT 的功能",
  "用python生成pptx",
  "写个工具生成PPT",
  "帮我写生成 PPT 的 Python 脚本",
  "给我制作一个 PPT，只需要大纲",
  "给我讲讲生成幻灯片的原理",
  "请生成一份讲稿用于 PPT",
  "请生成 PPTXGenJS 示例",
  "How do I create a presentation?",
  "Please make a slide deck outline",
  "Write a Python script to create a PowerPoint",
];
test("office requests reach the model without a locally selected output format", () => {
  for (const [body, workflow] of requests) {
    assertDecisionInput(body);
    assertDecisionInput(body, boundProject, "fullAccess");
    for (const explicit of [
      { workflow },
      { workflow: 0 },
      ...["search", "compute", "code", "web", "image", "auto"].map((tool) => ({
        tool,
      })),
    ])
      assert.equal(
        projectConversationPayload(
          inputFor(body, explicit),
          boundProject,
          "fullAccess",
        ),
        undefined,
        body,
      );
  }
});
test("questions, outlines and code requests preserve the user's wording", () => {
  for (const body of ordinary) assertDecisionInput(body);
});
test("Recognize a single scheduled task in this chat", () => {
  for (const [s, name] of [
    ["删除这个定时任务", ""],
    ["帮我把绑定到这个会话的定时任务删掉", ""],
    ["删除定时任务", ""],
    ["删除当前对话的定时任务", ""],
    ["请移除本会话里绑定的定时计划。", ""],
    ["把定时任务「股票」删除", "股票"],
    ["删除股票定时任务", "股票"],
    ["帮我删除定时任务每日简报", "每日简报"],
    ["请将本对话的定时任务 “PingCode 日报” 删掉", "PingCode 日报"],
  ]) {
    assert.equal(removalName(s), name, s);
    assertDecisionInput(s);
  }
});
test("Refuse negated, ambiguous or unrelated removal requests", () => {
  for (const s of [
    "删除",
    "删掉它",
    "不要删除定时任务",
    "请把定时任务解绑",
    "删除定时任务的绑定",
    "仅删除这个定时任务的历史记录",
    "删除定时任务消息",
    "删除当前对话",
    "删除其他会话的定时任务",
    "如何删除定时任务",
    "删除定时任务吗",
    "删除定时任务？",
    "假如删除定时任务",
    "删除定时任务的示例",
    "「删除这个定时任务」",
    "删除定时任务「」",
    "删除定时任务「股票」和「天气」",
    "删除全部定时任务",
    "把所有定时任务删掉",
    "删除这两个定时任务",
    "删除定时任务\n然后通知我",
  ]) {
    assert.equal(removalName(s), null, s);
    assertDecisionInput(s);
  }
});
test("Never substitute a different task for a missing name", () => {
  const jobs = [
    { name: "股票", delivery: "a" },
    { name: "股票", delivery: "b" },
    { name: "股票周报", delivery: "a" },
  ];
  assert.deepEqual(matchingJobs(jobs, "a", "删除股票定时任务"), [jobs[0]]);
  assert.deepEqual(matchingJobs(jobs, "a", "删除定时任务「天气」"), []);
  assert.deepEqual(matchingJobs(jobs, "a", "删除当前会话的定时任务"), [
    jobs[0],
    jobs[2],
  ]);
  assert.deepEqual(matchingJobs(jobs, "", "删除定时任务"), []);
  assertDecisionInput("把之前的定时任务绑定到这个会话里");
});
