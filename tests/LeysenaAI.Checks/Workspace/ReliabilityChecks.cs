using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows.Controls;
using LeysenaAI;

internal static partial class Checks
{
    private static async Task ReliabilityChecks(string root)
    {
        CheckKeyScope(Path.Combine(root, "key-scope"));
        CheckDamagedWorkspace(Path.Combine(root, "damaged"));
        await CheckMixedAttachments(Path.Combine(root, "mixed-attachments"));
        await CheckScheduleSafety(Path.Combine(root, "schedule-guard"));
        await CheckProjectPrivacy(Path.Combine(root, "project-privacy"));
        await CheckResponseLimits();
        Console.WriteLine("Credential scope, workspace recovery, schedule safety, project privacy and response limits passed.");
    }

    private static async Task CheckMixedAttachments(string data)
    {
        using var session = new WorkspaceSession(new WorkspaceStore(data));
        var current = session.Current;
        current.Draft = "请比较资料和截图";
        var files = new List<string>();
        for (var i = 0; i < TextAttachments.MaxCount + 2; i++)
        {
            var path = Path.Combine(data, $"材料{i}.txt");
            File.WriteAllText(path, $"材料 {i}");
            files.Add(path);
        }
        var image = Path.Combine("LeysenaAI", "Assets", "LeysenaAI.png");
        files.Add(image);
        await session.AttachAsync(files);
        Verify(current.DraftAttachments.Count == TextAttachments.MaxCount &&
            current.DraftImages is [{ Name: "LeysenaAI.png", IsValid: true }],
            "a full document quota must not discard later images in a mixed selection");
        Verify(session.Notice.Split("最多").Length == 2 && current.Draft == "请比较资料和截图",
            "one limit warning per category and no draft changes");

        current.DraftAttachments.Clear();
        await session.AttachAsync(Enumerable.Repeat(image, ImageAttachment.MaxPerTurn + 1).Append(files[0]));
        Verify(current.DraftImages.Count == ImageAttachment.MaxPerTurn && current.DraftAttachments.Count == 1 &&
            session.Notice.Split("最多").Length == 2 && session.IsIdle,
            "a full image quota still permits documents and reports the limit once");
    }

    private static void CheckKeyScope(string data)
    {
        using var session = new WorkspaceSession(new WorkspaceStore(data));
        var editor = new ModelSettingsWindow(session);
        try
        {
            editor.PresetBox.SelectedItem = ModelPresets.Find("custom");
            editor.AddressBox.Text = "https://first.example/v1";
            editor.ModelBox.Text = "test-model";
            editor.KeyBox.Password = "first-test";
            editor.RememberKeyBox.IsChecked = true;
            editor.AddressBox.Text = "https://first.example/v1/chat/completions";
            Verify(editor.KeyBox.Password == "first-test", "normalized equivalent API address keeps the typed key");
            editor.AddressBox.Text = "https://second.example/v1";
            Verify(editor.KeyBox.Password.Length == 0 && editor.RememberKeyBox.IsChecked != true, "typed key cannot follow a changed endpoint");
            editor.KeyBox.Password = "second-test";
            editor.ProtocolBox.SelectedIndex = 2;
            Verify(editor.KeyBox.Password.Length == 0, "typed key cannot follow a changed protocol");
            editor.ProtocolBox.SelectedIndex = 0;
            editor.KeyBox.Password = "third-test";
            editor.AddressBox.Text = "https://second.example/other";
            editor.SaveButton.RaiseEvent(new System.Windows.RoutedEventArgs(Button.ClickEvent));
            Verify(session.ConfiguredModels.Single().ApiKey == "", "path change does not persist a key from another gateway route");
            editor.KeyBox.Password = "correct-account-test";
            editor.RememberKeyBox.IsChecked = true;
            editor.SaveButton.RaiseEvent(new System.Windows.RoutedEventArgs(Button.ClickEvent));
            Verify(session.ConfiguredModels.Single().ApiKey == "correct-account-test" &&
                !File.ReadAllText(Path.Combine(data, "models.json")).Contains("correct-account-test"), "remembered key is protected");
            editor.ModelBox.Text = "updated-model";
            editor.SaveButton.RaiseEvent(new System.Windows.RoutedEventArgs(Button.ClickEvent));
            Verify(session.ConfiguredModels.Single().ApiKey == "correct-account-test", "same connection may reuse its saved key");
            editor.AddressBox.Text = "https://third.example/v1";
            editor.SaveButton.RaiseEvent(new System.Windows.RoutedEventArgs(Button.ClickEvent));
            Verify(session.ConfiguredModels.Single().ApiKey == "", "changed connection cannot reuse its saved key");
        }
        finally { editor.Close(); }
    }

    private static void CheckDamagedWorkspace(string data)
    {
        var valid = new Conversation { Title = "仍可访问", Messages = { new ChatMessage { Text = "正常消息" } } };
        using (var store = new WorkspaceStore(data))
        {
            store.Save(valid);
            store.SaveLibraryDocument(new LibraryDocument(Guid.NewGuid(), "正常.txt", "内容", DateTimeOffset.Now));
        }
        var damaged = new Dictionary<string, string>
        {
            ["appearance.json"] = "null",
            ["operation-approval.json"] = "null",
            ["models.json"] = """{"items":[null]}""",
            ["projects.json"] = "[null]",
            ["schedules.json"] = """{"jobs":[null],"runs":[]}""",
            [Path.Combine("Conversations", $"{Guid.NewGuid():N}.json")] = "{}",
            [Path.Combine("Library", $"{Guid.NewGuid():N}.json")] = "null"
        };
        foreach (var (name, text) in damaged) File.WriteAllText(Path.Combine(data, name), text);
        using var session = new WorkspaceSession(new WorkspaceStore(data));
        Verify(session.ApprovalMode == OperationApprovalMode.Ask && session.Appearance == Appearance.Standard, "safe defaults for damaged preferences");
        Verify(session.History.Single().Id == valid.Id && session.Library.Documents.Single().Name == "正常.txt", "isolate unreadable workspace records");
        Verify(session.Automation.Jobs.Count == 0 && session.Automation.Notice.Length > 0 &&
            session.ConfiguredModels.Count == 0 && session.Projects.Count == 0, "damaged settings cannot be executed");
        foreach (var (name, text) in damaged)
            Verify(File.ReadAllText(Path.Combine(data, name)) == text, "original files left untouched during recovery");
        session.SaveModel(Official, true);
        Verify(session.Automation.SaveJob(new ScheduledJob { Name = "新任务", Prompt = "一次性文档", ModelId = Official.Id }), "new schedule after recovery");
        foreach (var name in new[] { "models.json", "schedules.json" })
            Verify(Directory.EnumerateFiles(data, name + ".*.bak").Any(path => File.ReadAllText(path) == damaged[name]),
                "preserve damaged " + name + " before replacement");
    }

    private static async Task CheckScheduleSafety(string data)
    {
        var connection = new ModelSettings { PresetId = "custom", Provider = ModelProvider.Compatible,
            Model = "model-one", BaseUrl = "http://127.0.0.1:1/original" };
        var document = new LibraryDocument(Guid.NewGuid(), "周报.txt", "测试资料", DateTimeOffset.Now);
        var legacy = new ScheduledJob { Name = "旧计划", Prompt = "生成周报", ModelId = connection.Id, Enabled = false };
        using (var store = new WorkspaceStore(data))
        {
            store.SaveLibraryDocument(document);
            store.SaveModelProfiles(new ModelProfiles(connection.Id, [connection]));
            store.SaveAutomation(new AutomationData([legacy], []));
        }
        using (var session = new WorkspaceSession(new WorkspaceStore(data)))
        {
            var chat = session.Current;
            chat.Draft = "每隔30分钟生成库存简报";
            session.ReferenceLibraryDocuments([document]);
            Verify(session.TryScheduleFromChat() && session.Automation.Jobs.Count == 2, "create document schedule");
            Verify(session.Automation.Jobs.All(j => j.ExecutionEndpoint == ToolBinding.Fingerprint(connection) &&
                j.ModelSelection?.Model == connection.Model), "new and legacy document jobs pin the execution model and address");
            Verify(!session.HasAttachments && session.Automation.Jobs.First().DocumentIds.SequenceEqual([document.Id]),
                "submitted references leave the composer and stay with the scheduled job");
            session.SaveModel(connection with { BaseUrl = "http://127.0.0.1:1/changed", Model = "other" }, false);
        }
        using var reopened = new WorkspaceSession(new WorkspaceStore(data));
        var automation = reopened.Automation;
        Verify(automation.Jobs.Count == 2, "schedules persist after connection edit");
        foreach (var job in automation.Jobs)
        {
            var editor = new ScheduleEditorWindow(reopened, job);
            Verify(editor.ModelBox.SelectedItem == null, "changed address needs explicit reselection in the editor");
            editor.Close();
            await automation.RunNowAsync(job);
            Verify(automation.Runs.First() is { State: ReplyState.Failed, ConversationId: null } &&
                automation.Runs.First().Notice.Contains("连接"), "stop before creating a request for a changed connection");
        }
        var count = automation.Runs.Count;
        automation.RemoveJobs(new HashSet<Guid> { legacy.Id });
        await automation.RunNowAsync(legacy);
        Verify(count == automation.Runs.Count, "a stale card cannot run a removed job");

        var draft = reopened.Current;
        draft.Draft = "每隔20分钟生成文档";
        draft.DraftAttachments.Add(new TextAttachment("本地.txt", "尚未导入"));
        Verify(reopened.TryScheduleFromChat() && automation.Jobs.Count == 1 &&
            reopened.Notice.Contains("资料库") && reopened.HasAttachments && draft.Draft.Length > 0, "no silent loss of local files");
        draft.DraftAttachments.Clear();
        draft.DraftImages.Add(new ImageAttachment("截图.png", "image/png", [1]));
        Verify(reopened.TryScheduleFromChat() && automation.Jobs.Count == 1 &&
            reopened.Notice.Contains("截图") && reopened.HasImages && draft.Draft.Length > 0, "no silent loss of screenshots");
        draft.DraftImages.Clear();
        draft.Draft = "创建一个定时任务，生成库存简报";
        reopened.ReferenceLibraryDocuments([document]);
        Verify(reopened.TryScheduleFromChat() && draft.PendingSchedule != null && !reopened.HasAttachments, "collect timing separately");
        draft.Draft = "每天 09:00";
        Verify(reopened.TryScheduleFromChat() && automation.Jobs.Count == 2 && draft.PendingSchedule == null &&
            automation.Jobs.First().DocumentIds.SequenceEqual([document.Id]), "timing clarification retains documents");
        var jobEditor = new ScheduleEditorWindow(reopened, automation.Jobs.First());
        Verify(jobEditor.ModelBox.Items.Count == 1 && jobEditor.ModelBox.SelectedItem != null, "pinned model has no duplicate editor option");
        jobEditor.Close();
        reopened.RemoveModel(reopened.Settings);
        reopened.SaveModel(connection with { Id = Guid.NewGuid(), Model = "replacement" }, false);
        draft.Draft = "每天 09:00 生成简报";
        Verify(reopened.TryScheduleFromChat() && automation.Jobs.Count == 2 && draft.Draft.Length > 0,
            "removed chat model never falls back to another configured account");
    }

    private static async Task CheckProjectPrivacy(string data)
    {
        foreach (var name in new[] { "secrets.json", "deploy/secrets.prod.yaml", "service-account.json",
            "config/client_secret_dev.json", "appsettings.Production.json", "credentials/team.json", "local.settings.json" })
            Verify(CodeRequest.ExcludesAutomaticRead(name), "sensitive project file skipped: " + name);
        Verify(!CodeRequest.ExcludesAutomaticRead("src/TokenParser.cs") &&
            !CodeRequest.ExcludesAutomaticRead("src/SettingsView.xaml"), "normal source code remains selectable");
        var project = Directory.CreateDirectory(Path.Combine(data, "src")).FullName;
        File.WriteAllText(Path.Combine(project, "secrets.json"), "{}");
        using var session = new WorkspaceSession(new WorkspaceStore(Path.Combine(data, "workspace")));
        session.SaveModel(new ModelSettings { PresetId = "custom", Provider = ModelProvider.Compatible,
            BaseUrl = "http://127.0.0.1:1/unused", Model = "test" }, true);
        session.Current.Draft = "检查配置";
        var sending = session.SendCodeAsync(project, ["secrets.json"], CodeRequestMode.Inspect, _ => { });
        var reply = session.Current.Messages.Last();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        while (reply.PendingApproval == null && !sending.IsCompleted) await Task.Delay(10, timeout.Token);
        Verify(reply.PendingApproval?.Targets.Single() == "secrets.json", "confirm before sharing manually selected sensitive files");
        reply.PendingApproval!.Decide(false);
        await sending.WaitAsync(timeout.Token);
        Verify(reply.State == ReplyState.Canceled && reply.Usage.Count == 0 &&
            session.Current.Draft == "检查配置", "declining file sharing leaves the draft intact");
    }

    private static async Task CheckResponseLimits()
    {
        var binding = ToolBinding.For(Official) with { Model = null! };
        try
        {
            ToolRouting.Resolve(Official, ChatTool.Search, binding, [Official]);
            throw new InvalidOperationException("damaged tool bindings cannot silently use a default model");
        }
        catch (AssistantException) { }

        var packet = """data: {"choices":[{"delta":{"content":"中文"},"finish_reason":"stop"}]}""";
        foreach (var ending in new[] { "\r\n", "\n", "\r" })
        {
            using var stream = new MemoryStream(Encoding.UTF8.GetBytes(":" + new string(' ', 8190) + ending +
                "data: " + ending + packet + ending + ending));
            var text = await ModelStream.ReadAsync(stream, ModelProvider.Compatible, false, _ => { }, default, "");
            Verify(text == "中文", "SSE line endings, split CRLF and UTF-8");
        }
        using var longLine = new MemoryStream(Encoding.UTF8.GetBytes("data: " + new string('x', 2_500_000)));
        try
        {
            await ModelStream.ReadAsync(longLine, ModelProvider.Compatible, false, _ => { }, default, "");
            throw new InvalidOperationException("oversized SSE line must be rejected");
        }
        catch (AssistantException) { Verify(longLine.Position < 2_100_000, "enforce the event limit before reading the entire line"); }
        var completion = "data: " + JsonSerializer.Serialize(new
            { type = "response.completed", response = new { output_text = new string('x', 120001) } }) + "\n\n";
        using var terminal = new MemoryStream(Encoding.UTF8.GetBytes(completion));
        var displayed = false;
        try
        {
            await ModelStream.ReadAsync(terminal, ModelProvider.OpenAI, false, _ => displayed = true, default, "");
            throw new InvalidOperationException("oversized final response must be rejected");
        }
        catch (AssistantException) { Verify(!displayed, "do not display or save oversized terminal text"); }
    }
}
