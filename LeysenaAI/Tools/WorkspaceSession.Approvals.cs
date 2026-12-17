using System.IO;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    public OperationApprovalMode ApprovalMode { get; private set; }

    public string ApprovalModeLabel => ApprovalMode switch
    {
        OperationApprovalMode.Ask => "请求批准",
        OperationApprovalMode.FullAccess => "完全访问",
        _ => "帮我批准"
    };

    public void SetApprovalMode(OperationApprovalMode mode)
    {
        if (!IsIdle || mode == ApprovalMode || !Enum.IsDefined(mode))
            return;
        try { _store.SaveApprovalMode(mode); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Notice = "无法保存操作权限，请检查工作区权限。";
            return;
        }

        ApprovalMode = mode;
        Notice = "";
        Notify(nameof(ApprovalMode));
        Notify(nameof(ApprovalModeLabel));
    }

    private bool RequiresApproval(string? reason) => ApprovalMode == OperationApprovalMode.Ask ||
        (ApprovalMode == OperationApprovalMode.Automatic && reason != null);

    private async Task<bool> ApproveOperationAsync(ChatMessage reply, string title, string detail,
        IReadOnlyList<string> targets, string? reason, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!RequiresApproval(reason))
            return true;

        var approval = new OperationApproval(title, reason == null ? detail : detail + "\n" + reason, targets);
        reply.Notice = "";
        reply.PendingApproval = approval;
        try { return await approval.WaitAsync(token); }
        finally { reply.PendingApproval = null; }
    }

    private async Task<TextAttachment[]?> PrepareWebSourcesAsync(ChatMessage request, ChatMessage reply, CancellationToken token)
    {
        var addresses = WebPageReader.RequestedAddresses(request.Text);
        if (addresses.Length == 0)
            return [];
        reply.ReadsWebPages = true;

        var reason = addresses.Any(address => address.Scheme != "https" || address.Query.Length > 0)
            ? "链接使用明文连接或包含查询参数。" : null;
        if (!await ApproveOperationAsync(reply, "读取网页", "读取的正文会提供给当前模型。",
            addresses.Select(address => address.AbsoluteUri).ToArray(), reason, token))
            return null;

        reply.Notice = "正在读取网页…";
        return await Task.WhenAll(addresses.Select(address => WebPageReader.ReadAsync(address, _store.Network, token)));
    }

    private static string? CodeApprovalReason(CodeProposal proposal)
    {
        foreach (var change in proposal.Changes)
        {
            var path = change.Source.Path;
            var file = Path.GetFileName(path);
            if (CodeRequest.ExcludesAutomaticRead(path))
                return "改动涉及凭据或令牌文件。";
            if (file.Equals("Dockerfile", StringComparison.OrdinalIgnoreCase) ||
                file.Equals("Makefile", StringComparison.OrdinalIgnoreCase) ||
                Path.GetExtension(file).ToLowerInvariant() is
                    ".ps1" or ".sh" or ".csproj" or ".fsproj" or ".vbproj" or ".props" or ".targets" or
                    ".json" or ".yaml" or ".yml" or ".toml")
                return "改动涉及脚本、构建文件或配置。";
            if (change.Source.Text.Length > 0 && string.IsNullOrWhiteSpace(change.Result))
                return "改动会清空已有文件。";
        }
        return null;
    }
}
