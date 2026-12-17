using System.IO;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private sealed record CodeTurn(string Folder, string[] SelectedPaths, CodeRequestMode Mode, Action<CodeRunResult> OnResult);
    private sealed record CodeInput(CodeProject Project, CodeSnapshot[] Files);

    internal async Task SendCodeAsync(string directory, string[] selectedPaths, CodeRequestMode mode, Action<CodeRunResult> onResult)
    {
        if (!IsIdle)
            return;
        var conversation = Current;
        var prompt = conversation.Draft.Trim();
        if (prompt.Length == 0)
        {
            Notice = "请在聊天框描述要处理的代码。";
            return;
        }
        if (selectedPaths.Length > CodeProject.MaxSelection)
        {
            Notice = $"每轮最多选择 {CodeProject.MaxSelection} 个源文件。";
            return;
        }

        var settings = Settings;
        var request = new ChatMessage
        {
            IsUser = true, Text = prompt, Attachments = conversation.DraftAttachments.ToArray(),
            Images = conversation.DraftImages.ToArray()
        };
        if (!ValidateRequest(request, settings))
            return;

        conversation.Draft = "";
        conversation.DraftAttachments.Clear();
        conversation.DraftImages.Clear();
        var reply = await RunAsync(conversation, request, settings, code: new CodeTurn(directory, selectedPaths, mode, onResult));
        if ((reply.State is ReplyState.Failed or ReplyState.Canceled) && string.IsNullOrEmpty(conversation.Draft))
        {
            conversation.Draft = prompt;
            if (conversation.DraftAttachments.Count == 0)
            {
                foreach (var attachment in request.Attachments)
                    conversation.DraftAttachments.Add(attachment);
            }
            if (conversation.DraftImages.Count == 0)
            {
                foreach (var image in request.Images)
                    conversation.DraftImages.Add(image);
            }
        }
    }

    private async Task<CodeInput> PrepareCodeInputAsync(CodeTurn code, ChatMessage request, ModelSettings settings,
        ChatMessage[] history, ChatMessage reply, CancellationToken token)
    {
        try
        {
            var project = await Task.Run(() => CodeProject.Open(code.Folder, token), token);
            var automatic = code.SelectedPaths.Length == 0;
            var paths = automatic ? await ChooseProjectFilesAsync(project, request.Text, settings, history, reply, token) : code.SelectedPaths;
            var sensitive = paths.Where(CodeRequest.ExcludesAutomaticRead).ToArray();
            if (sensitive.Length > 0 && !await ApproveOperationAsync(reply, "向模型发送配置文件",
                $"本轮将把所选文件内容发送给 {settings.Model}（{settings.BaseUrl}）。", sensitive,
                "这些文件可能含有密钥或凭据，请确认内容可分享。", token))
                throw new OperationCanceledException();
            reply.Notice = "正在读取源文件并处理请求…";
            var files = await Task.Run(() => project.ReadSelection(paths, token, fitContext: automatic), token);
            return new CodeInput(project, files);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            throw new InvalidDataException("无法读取项目目录或源文件，请检查项目设置中的路径和文件权限。", error);
        }
    }

    private async Task<string[]> ChooseProjectFilesAsync(CodeProject project, string prompt, ModelSettings settings,
        ChatMessage[] history, ChatMessage reply, CancellationToken token)
    {
        var candidates = project.Files.Where(path => !CodeRequest.ExcludesAutomaticRead(path)).ToArray();
        if (candidates.Length == 0)
            throw new InvalidDataException("项目目录里没有可读取的源文件。");

        var normalizedPrompt = prompt.Replace('\\', '/');
        var mentioned = candidates.Where(path => normalizedPrompt.Contains(path, StringComparison.OrdinalIgnoreCase) ||
            normalizedPrompt.Contains(Path.GetFileName(path), StringComparison.OrdinalIgnoreCase)).ToArray();
        if (mentioned.Length is > 0 and <= CodeProject.MaxSelection)
            return mentioned;
        if (candidates.Length <= CodeProject.MaxSelection)
            return candidates;

        reply.Notice = "正在定位相关源文件…";
        var ordered = candidates.OrderByDescending(path => FileRelevance(path, normalizedPrompt)).ToArray();
        var used = 0;
        var manifest = ordered.TakeWhile(path => (used += path.Length + 1) <= 27_000).ToArray();
        var selection = new ChatMessage
        {
            IsUser = true, Text = prompt + "\n\n项目相对路径列表：\n" + string.Join('\n', manifest)
        };
        var answer = await _model.ReplyAsync(settings, history.TakeLast(6).ToArray(), selection, _ => { }, token,
            instructionsOverride: CodeRequest.FileSelectionInstructions, exchange: Track(settings, reply, "定位源文件"));
        var chosen = CodeRequest.ReadFileChoices(answer, manifest);
        return chosen.Length > 0 ? chosen : ordered.Take(CodeProject.MaxSelection).ToArray();
    }

    private static int FileRelevance(string path, string prompt)
    {
        if (prompt.Contains(path, StringComparison.OrdinalIgnoreCase) ||
            prompt.Contains(Path.GetFileName(path), StringComparison.OrdinalIgnoreCase))
            return 20;

        var score = Path.GetFileNameWithoutExtension(path).Equals("README", StringComparison.OrdinalIgnoreCase) ? 2 : 0;
        foreach (var (term, filePart) in CodeTopicHints)
        {
            if (prompt.Contains(term, StringComparison.OrdinalIgnoreCase) && path.Contains(filePart, StringComparison.OrdinalIgnoreCase))
                score += 5;
        }
        return score;
    }

    private static readonly (string Term, string FilePart)[] CodeTopicHints =
    [
        ("项目", "project"), ("project", "project"), ("代码工作区", "codeworkspace"),
        ("聊天", "chat"), ("模型", "model"), ("资料", "library"), ("定时", "schedule"),
        ("导出", "export"), ("界面", "window"), ("界面", ".xaml"), ("测试", "test")
    ];

    private async Task ApplyCodeResponseAsync(CodeTurn code, CodeInput input, string text, ChatMessage reply, bool usesWebSources,
        CancellationToken token)
    {
        var proposal = CodeProposal.Read(text, input.Files);
        if (proposal.Changes.Count == 0)
        {
            reply.Text = proposal.Summary;
            reply.Notice = "本轮没有生成文件改动。";
            code.OnResult(new CodeRunResult(input.Project, proposal));
            return;
        }

        var result = new CodeRunResult(input.Project, proposal);
        reply.CodeResult = result;
        var files = proposal.Changes.Select(change => change.Source.Path).ToArray();
        var reason = CodeApprovalReason(proposal) ?? (usesWebSources ? "改动参考了外部网页，请核对差异。" : null);
        var writeBack = code.Mode == CodeRequestMode.Apply &&
            await ApproveOperationAsync(reply, "写回项目文件", input.Project.Root, files, reason, token);
        if (writeBack)
        {
            reply.Notice = "正在检查文件并写回…";
            result = await Task.Run(() => input.Project.ApplyProposal(proposal, token), token);
        }
        reply.CodeResult = result;
        reply.CodeArtifacts = ArtifactCode.Capture(result, input.Files);
        reply.Notice = "";
        code.OnResult(result);

        var paths = string.Join("\n", files.Select(path => $"- {path}"));
        if (result.ApplyIssue is { } issue)
        {
            reply.Text = $"已写回 {result.AppliedFiles.Count} / {proposal.Changes.Count} 个文件。\n\n{paths}";
            reply.Notice = issue;
            reply.State = result.AppliedFiles.Count > 0 ? ReplyState.Partial : ReplyState.Failed;
            return;
        }
        var title = writeBack ? $"已写回 {result.AppliedFiles.Count} 个文件。" :
            $"已生成 {proposal.Changes.Count} 个文件的改动预览。";
        reply.Text = $"{title}\n\n{paths}\n\n{proposal.Summary}";
    }
}
