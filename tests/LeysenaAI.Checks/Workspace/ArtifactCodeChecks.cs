using System.IO;
using LeysenaAI;

internal static partial class Checks
{
    private static void ArtifactCodeChecks(string root)
    {
        const string output = """
            两个例子
            ```Python filename=../../run.cmd
            def demo():
                return "https://example.com"
            ```

            ~~~py
            def demo():
                return "https://example.com"
            ~~~
            ```C#
            Console.WriteLine("done");
            ```
            ```text
            普通内容
            ```
            ```cmd
            echo hello
            ```
            ```sql
            SELECT *
            """;
        var snippets = ArtifactCode.Extract(new ChatMessage { Text = output.ReplaceLineEndings("\r\n") });
        Verify(snippets.Count == 3 && snippets[0].Name == "代码片段 1.py" &&
            snippets[0].Text.Contains("\n    return ") && snippets[1].Name.EndsWith(".cs") &&
            snippets[2].Name.EndsWith(".cmd.txt"), "balanced code fences, generated names, indentation and duplicate code");
        Verify(ArtifactCode.Extract(new ChatMessage { Text = output, IsUser = true }).Count == 0 &&
            ArtifactCode.Extract(new ChatMessage { Text = output, State = ReplyState.Running }).Count == 0 &&
            ArtifactCode.Extract(new ChatMessage { Text = output, State = ReplyState.Failed }).Count == 0,
            "only completed assistant code becomes an artifact");
        Verify(ArtifactCode.Extract(new ChatMessage { Text = "```json\n{\"api_key\":\"fixture-only\"}\n```" }).Count == 0 &&
            ArtifactCode.Extract(new ChatMessage { IsCodeSuggestion = true, Text = @"备份于 C:\private\example.txt" }).Count == 0,
            "recognized credentials and local paths are not collected");
        var many = string.Join("\n", Enumerable.Range(0, 30).Select(i => $"```js\nconsole.log({i});\n```"));
        Verify(ArtifactCode.Extract(new ChatMessage { Text = many }).Count == 12,
            "a long reply cannot produce unbounded artifact cards");
        Verify(ArtifactCode.Extract(new ChatMessage { IsCodeSuggestion = true, Text = "已生成改动预览。" })
            is [{ Name: "代码改动说明.md" }], "legacy code reports are available without the source directory");

        var projectPath = Directory.CreateDirectory(Path.Combine(root, "artifact-sample")).FullName;
        var project = CodeProject.Open(projectPath, default);
        var source = new CodeSnapshot("src/main.cs", "private_original_line\nreturn 1;\n", false);
        var config = new CodeSnapshot("settings/secrets.json", "{}", false);
        var proposal = new CodeProposal("不复制本地源文件", [
            new CodeFileChange(source, "private_original_line\nreturn 2;\n", [
                new CodeReplacement(source.Text, "private_original_line\nreturn 2;\n", 1),
                new CodeReplacement("", "var apiKey = \"dummy-private-value\";", 2),
                new CodeReplacement("", @"var path = ""C:\private\file.cs"";", 3)]),
            new CodeFileChange(config, "sensitive_new_contents", [new CodeReplacement("{}", "sensitive_new_contents", 1)])
        ]);
        var result = new CodeRunResult(project, proposal);
        result.AppliedFiles.Add(source.Path);
        var reports = ArtifactCode.Capture(result, [source, config]);
        Verify(reports.Length == 2 && reports[0].Name == "1-main.cs-改动.md" &&
            reports[0].Text.Contains("已写回") && reports[0].Text.Contains("return 2;") &&
            reports[1].Text.Contains("改动预览"), "snapshot separates applied changes from previews");
        var conversation = new Conversation { Title = "报告" };
        conversation.Messages.Add(new ChatMessage { IsCodeSuggestion = true, CodeArtifacts = reports, CodeResult = result });
        var workspace = Path.Combine(root, "artifact-code-recovery");
        using (var store = new WorkspaceStore(workspace)) store.Save(conversation);
        var raw = File.ReadAllText(Directory.GetFiles(Path.Combine(workspace, "Conversations")).Single());
        Verify(new[] { "private_original_line", "return 1;", "dummy-private-value", "sensitive_new_contents",
            "artifact-sample", "file.cs" }.All(value => !raw.Contains(value)), "no source snapshot or recognized secrets in persisted reports");
        using var restored = new WorkspaceStore(workspace);
        var saved = restored.LoadHistory([]).Single().Messages.Single();
        Verify(ArtifactCode.Extract(saved).SequenceEqual(reports), "reopen persisted project reports without CodeResult");
        saved.CodeArtifacts = [null!, new("../unsafe-改动.md", "x"), new("empty-改动.md", null!), reports[0], reports[0]];
        Verify(ArtifactCode.Extract(saved).SequenceEqual(reports.Take(1)), "malformed and duplicate saved reports are ignored");
        Console.WriteLine("Verified code artifact parsing, safe project snapshots and recovery of prior conversations.");
    }
}
