using System.IO;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;

namespace LeysenaAI;

internal static class ModelStream
{
    private const int ReplyLimit = 120_000;
    private const int EventLimit = 2_000_000;

    private readonly record struct Chunk(string? Text = null, bool Complete = false, bool Refusal = false);

    public static async Task<string> ReadJsonAsync(Stream stream, ModelProvider provider, bool artifact,
        Action<string> update, CancellationToken cancellationToken, string key, ModelExchange? exchange = null, bool officialOpenAI = false)
    {
        using var buffer = new MemoryStream();
        var bytes = new byte[8192];
        while (true)
        {
            if (exchange != null) await exchange.WaitForResumeAsync(cancellationToken);
            var count = await stream.ReadAsync(bytes, cancellationToken);
            if (count == 0) break;
            if (buffer.Length + count > EventLimit)
                throw new AssistantException("模型返回的数据超过可读取的大小。");
            buffer.Write(bytes, 0, count);
        }
        if (exchange != null) await exchange.WaitForResumeAsync(cancellationToken);
        using var json = JsonDocument.Parse(buffer.GetBuffer().AsMemory(0, (int)buffer.Length));
        var root = json.RootElement;
        RequireResult(root, key, officialOpenAI);
        exchange?.Observe(root);
        var chunk = provider switch
        {
            ModelProvider.OpenAI => ReadResponseDocument(root),
            ModelProvider.Claude => ReadClaudeDocument(root),
            ModelProvider.Gemini => ReadGemini(root),
            _ => ReadCompletions(root, field: "message")
        };
        if (chunk.Refusal && artifact)
            throw new AssistantException("模型没有生成可保存的任务文档。");
        var text = ReplyText(chunk.Text);
        update(text);
        return text;
    }

    public static async Task<string> ReadAsync(Stream stream, ModelProvider provider, bool artifact,
        Action<string> update, CancellationToken cancellationToken, string key, ModelExchange? exchange = null, bool officialOpenAI = false,
        Action? started = null)
    {
        var result = new StringBuilder();
        var complete = false;
        var refusal = false;
        using var readToken = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        // The one-second window for trailing usage is independent of local playback.
        // After finish_reason, only accounting data is read until the UI resumes.
        ValueTask WaitForContent(CancellationToken token) => !complete && exchange != null
            ? exchange.WaitForResumeAsync(token) : ValueTask.CompletedTask;
        await using var events = ReadEventsAsync(stream, WaitForContent, readToken.Token).GetAsyncEnumerator();
        while (await events.MoveNextAsync())
        {
            var data = events.Current;
            if (data == "[DONE]")
            {
                complete |= provider == ModelProvider.Compatible;
                break;
            }

            using var json = JsonDocument.Parse(data);
            var root = json.RootElement;
            RequireResult(root, key, officialOpenAI);
            if (Text(root, "type") is not ("response.created" or "response.in_progress")) started?.Invoke();
            exchange?.Observe(root);

            var chunk = provider switch
            {
                ModelProvider.OpenAI => ReadResponses(root),
                ModelProvider.Claude => ReadClaude(root),
                ModelProvider.Gemini => ReadGemini(root),
                _ => ReadCompletions(root)
            };
            refusal |= chunk.Refusal;
            if (chunk.Text is { Length: > 0 } delta)
            {
                if (result.Length + delta.Length > ReplyLimit)
                    throw new AssistantException("回复超过工作台可显示的长度，请缩小任务范围。");
                result.Append(delta);
                update(delta);
            }

            if (chunk.Complete)
            {
                complete = true;
                // Chat Completions may send usage in a final choices: [] chunk after finish_reason.
                if (provider == ModelProvider.Compatible && exchange is { HasUsage: false })
                {
                    readToken.CancelAfter(TimeSpan.FromSeconds(1));
                    try
                    {
                        for (var i = 0; i < 4 && !exchange.HasUsage && await events.MoveNextAsync() && events.Current != "[DONE]"; i++)
                        {
                            using var tail = JsonDocument.Parse(events.Current);
                            exchange.Observe(tail.RootElement);
                        }
                    }
                    catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { }
                    catch (Exception e) when (e is JsonException or IOException) { }
                    await exchange.WaitForResumeAsync(cancellationToken);
                }
                if (provider == ModelProvider.OpenAI && result.Length == 0 &&
                    ReadResponseDocument(Property(root, "response")) is { Text.Length: > 0 } final)
                {
                    if (final.Text.Length > ReplyLimit)
                        throw new AssistantException("回复超过工作台可显示的长度，请缩小任务范围。");
                    refusal |= final.Refusal;
                    result.Append(final.Text);
                    update(final.Text);
                }
                break;
            }
        }

        if (!complete)
            throw new AssistantException("模型连接在回复完成前断开，请重试。");
        if (refusal && artifact)
            throw new AssistantException("模型没有生成可保存的任务文档。");

        return ReplyText(result.ToString());
    }

    private static void RequireResult(JsonElement root, string key, bool officialOpenAI)
    {
        if (root.ValueKind != JsonValueKind.Object)
            throw new JsonException();
        if (Text(root, "type") == "response.failed" && Property(root, "response") is { ValueKind: JsonValueKind.Object } failed &&
            Property(failed, "error").ValueKind is JsonValueKind.Object or JsonValueKind.String)
            root = failed;
        if (Property(root, "error").ValueKind is JsonValueKind.Object or JsonValueKind.String || Text(root, "type") == "error")
            throw ModelClient.ServiceError(root, key, officialOpenAI) ??
                new AssistantException("模型服务报告请求失败，请检查模型配置或稍后重试。");
    }

    private static string ReplyText(string? value)
    {
        var text = value?.Trim() ?? "";
        if (text.Length > ReplyLimit)
            throw new AssistantException("回复超过工作台可显示的长度，请缩小任务范围。");
        return text.Length > 0 ? text : throw new AssistantException("模型返回了空回复，请检查模型是否支持文本生成。");
    }

    private static Chunk ReadResponseDocument(JsonElement root)
    {
        var status = Text(root, "status");
        if (status == "incomplete")
            throw LengthLimit();
        if (status is not (null or "completed"))
            throw NoText();
        var parts = Items(root, "output").Where(item => Text(item, "type") == "message")
            .SelectMany(item => Items(item, "content")).ToArray();
        var refusal = parts.Any(item => Text(item, "type") == "refusal");
        var text = string.Concat(parts.Select(item => Text(item, "type") switch
        {
            "output_text" => Text(item, "text"),
            "refusal" => Text(item, "refusal"),
            _ => null
        }));
        return new Chunk(text.Length > 0 ? text : Text(root, "output_text"), Refusal: refusal);
    }

    private static Chunk ReadClaudeDocument(JsonElement root)
    {
        var reason = Text(root, "stop_reason");
        if (reason is "max_tokens" or "model_context_window_exceeded")
            throw LengthLimit();
        if (reason is "tool_use" or "pause_turn")
            throw NoText();
        return new Chunk(string.Concat(Items(root, "content").Where(item => Text(item, "type") == "text")
            .Select(item => Text(item, "text"))), Refusal: reason == "refusal");
    }

    private static Chunk ReadResponses(JsonElement root) => Text(root, "type") switch
    {
        "response.output_text.delta" => new Chunk(Text(root, "delta")),
        "response.refusal.delta" => new Chunk(Text(root, "delta"), Refusal: true),
        "response.completed" => new Chunk(Complete: true),
        "response.incomplete" => throw LengthLimit(),
        "response.failed" => throw new AssistantException("模型未能完成回复，请重试或检查模型配置。"),
        _ => default
    };

    private static Chunk ReadCompletions(JsonElement root, string field = "delta")
    {
        var choice = FirstItem(root, "choices");
        var delta = Property(choice, field);
        var stop = Text(choice, "finish_reason");
        if (stop == "length")
            throw LengthLimit();
        if (stop is "content_filter" or "tool_calls" or "function_call" or "error")
            throw NoText();

        var refusal = Text(delta, "refusal");
        var content = Property(delta, "content");
        var text = content.ValueKind == JsonValueKind.Array
            ? string.Concat(content.EnumerateArray().Where(part => Text(part, "type") == "text").Select(part => Text(part, "text")))
            : Text(delta, "content");
        return new Chunk(text ?? refusal, stop == "stop", !string.IsNullOrEmpty(refusal));
    }

    private static Chunk ReadClaude(JsonElement root)
    {
        var delta = Property(root, "delta");
        switch (Text(root, "type"))
        {
            case "content_block_delta" when Text(delta, "type") == "text_delta":
                return new Chunk(Text(delta, "text"));
            case "content_block_start" when Text(Property(root, "content_block"), "type") == "text":
                return new Chunk(Text(Property(root, "content_block"), "text"));
            case "message_stop":
                return new Chunk(Complete: true);
            case "message_delta":
                return Text(delta, "stop_reason") switch
                {
                    "max_tokens" or "model_context_window_exceeded" => throw LengthLimit(),
                    "tool_use" or "pause_turn" => throw NoText(),
                    "refusal" => new Chunk(Refusal: true),
                    _ => default
                };
            default:
                return default;
        }
    }

    private static Chunk ReadGemini(JsonElement root)
    {
        if (Text(Property(root, "promptFeedback"), "blockReason") is { Length: > 0 } reason &&
            reason != "BLOCK_REASON_UNSPECIFIED")
            throw NoText();

        var candidate = FirstItem(root, "candidates");
        var finish = Text(candidate, "finishReason");
        if (finish == "MAX_TOKENS")
            throw LengthLimit();
        if (finish is not (null or "STOP" or "FINISH_REASON_UNSPECIFIED"))
            throw NoText();

        var parts = Property(Property(candidate, "content"), "parts");
        var text = parts.ValueKind == JsonValueKind.Array
            ? string.Concat(parts.EnumerateArray().Where(part => Property(part, "thought").ValueKind != JsonValueKind.True)
                .Select(part => Text(part, "text")))
            : null;
        return new Chunk(text, finish == "STOP");
    }

    private static async IAsyncEnumerable<string> ReadEventsAsync(Stream stream, Func<CancellationToken, ValueTask> waitForContent,
        [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        using var reader = new StreamReader(stream, Encoding.UTF8, leaveOpen: true);
        var data = new StringBuilder();
        await foreach (var line in ReadLinesAsync(reader, waitForContent, cancellationToken))
        {
            if (line.StartsWith("data:", StringComparison.Ordinal))
            {
                if (data.Length + line.Length > EventLimit)
                    throw new AssistantException("模型返回的数据块超过可读取的大小。");
                data.AppendLine(line[5..].TrimStart(' '));
            }
            else if (line.Length == 0 && data.Length > 0)
            {
                var packet = data.ToString().Trim();
                data.Clear();
                if (packet.Length > 0)
                    yield return packet;
            }
        }
        if (data.Length > 0 && data.ToString().Trim() is { Length: > 0 } finalPacket)
            yield return finalPacket;
    }

    // A gateway may not send a newline. Limit the growing line before allocating the whole string.
    private static async IAsyncEnumerable<string> ReadLinesAsync(TextReader reader, Func<CancellationToken, ValueTask> waitForContent,
        [EnumeratorCancellation] CancellationToken token)
    {
        var buffer = new char[8192];
        var line = new StringBuilder();
        var afterCr = false;
        while (true)
        {
            await waitForContent(token);
            var count = await reader.ReadAsync(buffer.AsMemory(), token);
            // Pausing an in-flight read also holds keep-alives and end-of-stream.
            await waitForContent(token);
            if (count == 0) break;
            var offset = 0;
            while (offset < count)
            {
                if (afterCr && buffer[offset] == '\n') offset++;
                afterCr = false;
                var end = buffer.AsSpan(offset, count - offset).IndexOfAny('\r', '\n');
                var length = end < 0 ? count - offset : end;
                if (line.Length + length > EventLimit)
                    throw new AssistantException("模型返回的数据块超过可读取的大小。");
                line.Append(buffer, offset, length);
                if (end < 0) break;
                offset += length;
                afterCr = buffer[offset++] == '\r';
                yield return line.ToString();
                line.Clear();
            }
        }
        if (line.Length > 0) yield return line.ToString();
    }

    private static AssistantException LengthLimit() => new("回复达到模型的长度限制，请缩短输入或重试。");
    private static AssistantException NoText() => new("模型未返回完整的文本回复，请检查模型或调整输入。");

    private static JsonElement FirstItem(JsonElement element, string key)
    {
        var value = Property(element, key);
        return value.ValueKind == JsonValueKind.Array && value.GetArrayLength() > 0 ? value[0] : default;
    }

    private static IEnumerable<JsonElement> Items(JsonElement element, string key) =>
        Property(element, key) is { ValueKind: JsonValueKind.Array } value ? value.EnumerateArray() : [];

    internal static JsonElement Property(JsonElement element, string key) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(key, out var value) ? value : default;

    internal static string? Text(JsonElement element, string key)
    {
        var value = Property(element, key);
        return value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    }
}
