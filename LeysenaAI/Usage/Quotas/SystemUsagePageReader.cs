using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Automation;

namespace LeysenaAI;

// One user-initiated read of a foreground usage page. Never select tabs, focus windows
// or inspect an address bar, a login control or the browser's profile.
internal static class SystemUsagePageReader
{
    [DllImport("user32.dll")]
    private static extern nint GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(nint window, out int processId);

    private static readonly Condition Visible = new PropertyCondition(AutomationElement.IsOffscreenProperty, false);
    private static readonly Condition Documents = new AndCondition(Visible,
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
    private static readonly Condition StaticText = new AndCondition(Visible,
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
        new PropertyCondition(AutomationElement.IsPasswordProperty, false));
    private static readonly Condition Dialogs = new AndCondition(Visible,
        new PropertyCondition(AutomationElement.IsDialogProperty, true));
    private static readonly Condition Password = new AndCondition(Visible,
        new PropertyCondition(AutomationElement.IsPasswordProperty, true));

    internal static Task<PlanQuotaSnapshot?> ReadAsync(string expectedEmail, CancellationToken token) =>
        Task.Run(() => WaitForPageAsync(expectedEmail, token), token).WaitAsync(token);

    private static async Task<PlanQuotaSnapshot?> WaitForPageAsync(string email, CancellationToken token)
    {
        nint browser = 0;
        AutomationElement? active = null;
        string? origin = null;
        try
        {
            var started = Stopwatch.StartNew();
            while (!token.IsCancellationRequested && started.Elapsed < TimeSpan.FromSeconds(40))
            {
                await Task.Delay(450, token);
                var handle = GetForegroundWindow();
                if (browser != 0 && handle != browser) return null;
                if (handle == 0 || GetWindowThreadProcessId(handle, out var pid) == 0) continue;
                if (browser == 0)
                {
                    using var process = Process.GetProcessById(pid);
                    if (process.ProcessName.ToLowerInvariant() is not ("chrome" or "msedge" or "brave")) continue;
                    browser = handle;
                }

                var root = AutomationElement.FromHandle(handle);
                var documents = root.FindAll(TreeScope.Descendants, Documents);
                if (documents.Count > 1) return null;
                if (documents.Count == 0 && active == null) continue;
                if (documents.Count == 0) return null;
                var document = documents[0];
                if (active != null && !Automation.Compare(active, document)) return null;
                var url = DocumentUrl(document);
                if (url == null || !WebsiteQuotaWindow.IsUsagePage(url))
                {
                    if (active != null) return null;
                    continue; // Browser launch or sign-in redirect still in progress.
                }
                active ??= document;
                origin ??= url;
                if (origin != url || GetForegroundWindow() != browser) return null;
                var result = ReadUsagePanel(document, email, () => GetForegroundWindow() == browser, token);
                token.ThrowIfCancellationRequested();
                documents = root.FindAll(TreeScope.Descendants, Documents);
                if (GetForegroundWindow() != browser || documents.Count != 1 ||
                    !Automation.Compare(active, documents[0]) || DocumentUrl(documents[0]) != origin) return null;
                if (result != null) return result;
            }
        }
        catch (Exception error) when (error is ElementNotAvailableException or ElementNotEnabledException or COMException
            or InvalidOperationException or UnauthorizedAccessException or ArgumentException or Win32Exception
            or NotSupportedException or TimeoutException)
        {
            // Some browsers expose neither a stable document nor its full HTTPS URL.
        }
        return null;
    }

    private static string? DocumentUrl(AutomationElement document) =>
        document.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern) && pattern is ValuePattern value
            ? value.Current.Value : null;

    internal static PlanQuotaSnapshot? ReadUsagePanel(AutomationElement document, string email,
        Func<bool> stillCurrent, CancellationToken token)
    {
        var origin = DocumentUrl(document);
        if (origin == null || !WebsiteQuotaWindow.IsUsagePage(origin) || !stillCurrent()) return null;
        var scope = FindPanel(document);
        if (scope == null || scope.FindFirst(TreeScope.Descendants, Password) != null) return null;
        var nodes = scope.FindAll(TreeScope.Descendants, StaticText);
        if (nodes.Count > 160) return null;
        var lines = new List<string>();
        foreach (AutomationElement node in nodes)
        {
            token.ThrowIfCancellationRequested();
            if (!stillCurrent() || DocumentUrl(document) != origin) return null;
            if (InsidePanel(node, scope)) lines.Add(node.Current.Name);
        }
        return stillCurrent() && DocumentUrl(document) == origin ? ParseVisible(lines, email, DateTimeOffset.Now) : null;
    }

    private static AutomationElement? FindPanel(AutomationElement document)
    {
        var dialogs = document.FindAll(TreeScope.Descendants, Dialogs);
        if (dialogs.Count != 0) return dialogs.Count == 1 ? dialogs[0] : null;

        // A standalone usage page can have no dialog. Only accept the section enclosing
        // an exact plan heading, never the entire document or an unlabelled sidebar.
        static Condition Headings(params string[] names) => new AndCondition(StaticText, new OrCondition(names
            .Select(s => (Condition)new PropertyCondition(AutomationElement.NameProperty, s,
                PropertyConditionFlags.IgnoreCase)).ToArray()));
        var anchors = document.FindAll(TreeScope.Descendants, Headings("Plan limits", "套餐限额"));
        if (anchors.Count == 0)
            anchors = document.FindAll(TreeScope.Descendants, Headings("Usage limits", "Plan usage", "ChatGPT usage",
                "Rate limits", "用量限制", "用量上限", "使用量上限", "套餐用量", "会员用量", "ChatGPT 用量"));
        if (anchors.Count != 1) return null;
        // In the billing view the current plan and plan limits are neighbouring sections.
        // Include the plan only if there is a single, bounded common panel.
        var plan = Headings("Current plan", "Your current plan", "当前套餐", "当前方案");
        var includePlan = document.FindAll(TreeScope.Descendants, plan).Count == 1;
        var item = anchors[0];
        AutomationElement? limits = null;
        for (var depth = 0; depth < 7; depth++)
        {
            item = TreeWalker.RawViewWalker.GetParent(item);
            if (item == null || Automation.Compare(item, document) || !IsContainer(item)) break;
            if (item.Current.BoundingRectangle.Height < 70 ||
                item.FindAll(TreeScope.Descendants, StaticText).Count < 3) continue;
            limits ??= item;
            if (!includePlan || item.FindFirst(TreeScope.Descendants, plan) != null) return item;
        }
        return limits;
    }

    private static bool IsContainer(AutomationElement element)
    {
        var type = element.Current.ControlType;
        return (type == ControlType.Group || type == ControlType.Pane || type == ControlType.Custom ||
                type == ControlType.Header || type == ControlType.Text) &&
            element.Current.ClassName.ToLowerInvariant() is not ("nav" or "aside" or "form");
    }

    private static bool InsidePanel(AutomationElement node, AutomationElement panel)
    {
        for (var depth = 0; depth < 14; depth++)
        {
            node = TreeWalker.RawViewWalker.GetParent(node);
            if (node == null) return false;
            if (Automation.Compare(node, panel)) return true;
            if (!IsContainer(node)) return false;
        }
        return false;
    }

    internal static PlanQuotaSnapshot? ParseVisible(IEnumerable<string> lines, string expectedEmail, DateTimeOffset now)
    {
        var matched = false;
        var usage = new List<string>();
        foreach (var text in lines)
        {
            if (text.Length > 512) return null;
            foreach (var line in text.Split(new[] { '\r', '\n' }, StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
            {
                if (line.Contains('@'))
                {
                    if (string.IsNullOrWhiteSpace(expectedEmail)) continue;
                    var address = line[(line.LastIndexOfAny([':', '：', ' ']) + 1)..];
                    if (!string.Equals(address, expectedEmail, StringComparison.OrdinalIgnoreCase) ||
                        line.IndexOf('@') != line.LastIndexOf('@')) return null;
                    matched = true;
                    continue;
                }
                if (usage.Count >= 160) return null;
                usage.Add(line);
            }
        }
        var snapshot = WebsiteQuotaParser.Parse(string.Join('\n', usage), now);
        return matched && snapshot != null ? snapshot with { Email = expectedEmail } : snapshot;
    }
}
