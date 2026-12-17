using LeysenaAI;

internal static partial class Checks
{
    private static void PresentationIntentChecks()
    {
        const string screenshot = "我是一个产品经理但是讲采购智能体，你帮我生成一个幻灯片";
        foreach (var selected in new WorkflowKind?[] { null, WorkflowKind.Document })
        {
            foreach (var prompt in new[]
            {
                screenshot, "帮我做一份 8 页的采购智能体 PPT", "帮我把这份资料整理成pptx",
                "根据上面的对话生成一套演示文稿", "请以 PowerPoint 格式导出", "请直接导出为 .PpTx",
                "我需要一份介绍新产品的幻灯片", "请将材料改成演示文稿。", "用 PPT 格式输出",
                "能不能帮我制作一份介绍采购工具的 PPT", "做一份幻灯片，说明如何操作采购智能体",
                "把这份文案转成 PPT", "根据下面的大纲制作一套幻灯片",
                "可以帮我做一份介绍采购智能体的 PPT 吗？",
                "Please create a PowerPoint presentation on procurement.", "Make a 10-slide deck for our customers."
            })
                Verify(OfficeWorkflows.Resolve(selected, prompt, ChatTool.None) == WorkflowKind.Presentation,
                    $"presentation request: {prompt}");
            foreach (var prompt in new[]
            {
                "为什么不能生成幻灯片，是模型的问题吗？", "请分析这份 PPT 的不足", "生成一份会议纪要",
                "你能做PPT吗？", "如何制作一个演示文稿", "不要生成PPT，只需要文字", "请帮我做一份 PPT 大纲",
                "生成一份幻灯片的演讲稿", "请写介绍PPT制作方法的文章", "做一张 PPT 封面图", "给上面的PPT提建议",
                "帮我写一个可以生成 PPT 的程序", "我想开发PPT生成器", "修复导出 PPT 的功能", "用python生成pptx",
                "写个工具生成PPT", "帮我写生成 PPT 的 Python 脚本", "给我制作一个 PPT，只需要大纲",
                "给我讲讲生成幻灯片的原理", "请生成一份讲稿用于 PPT",
                "请生成 PPTXGenJS 示例", "How do I create a presentation?",
                "Please make a slide deck outline", "Write a Python script to create a PowerPoint"
            })
                Verify(OfficeWorkflows.Resolve(selected, prompt, ChatTool.None) == selected,
                    $"preserve ordinary request: {prompt}");
        }
        foreach (var tool in Enum.GetValues<ChatTool>().Where(t => t != ChatTool.None))
            Verify(OfficeWorkflows.Resolve(null, screenshot, tool) == null, "keep explicit tool mode");
        foreach (var selected in new[] { WorkflowKind.Meeting, WorkflowKind.Weekly, WorkflowKind.Summary, WorkflowKind.Presentation })
            Verify(OfficeWorkflows.Resolve(selected, screenshot, ChatTool.None) == selected, "retain explicit task type");
        Verify(OfficeWorkflows.Resolve(WorkflowKind.Presentation, "采购智能体", ChatTool.None) == WorkflowKind.Presentation &&
            OfficeWorkflows.Get(WorkflowKind.Presentation).FileName == "幻灯片.pptx" && (int)WorkflowKind.Weekly == 3,
            "explicit presentation selection and saved workflow compatibility");
        Console.WriteLine("Verified presentation routing for chat, document mode, explicit workflows, tools and non-generation requests.");
    }
}
