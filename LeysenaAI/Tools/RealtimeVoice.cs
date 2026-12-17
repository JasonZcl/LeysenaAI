using System.IO;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;
using NAudio.Wave;
using static LeysenaAI.ModelStream;

namespace LeysenaAI;

internal interface IVoiceDevices : IDisposable
{
    int BufferedBytes { get; }
    void Start(Action<byte[], int> onSamples, Action<Exception> onError);
    void Play(byte[] chunk);
}

internal sealed class WindowsVoiceDevices : IVoiceDevices
{
    private static readonly WaveFormat Format = new(24000, 16, 1);
    private readonly BufferedWaveProvider _playback = new(Format) { BufferDuration = TimeSpan.FromMinutes(2) };
    private readonly WaveOutEvent _speakers = new() { DesiredLatency = 120 };
    private readonly WaveInEvent _mic = new() { WaveFormat = Format, BufferMilliseconds = 50, NumberOfBuffers = 3 };
    public int BufferedBytes => _playback.BufferedBytes;

    public void Start(Action<byte[], int> onSamples, Action<Exception> onError)
    {
        _speakers.Init(_playback);
        _mic.DataAvailable += (_, args) => onSamples(args.Buffer, args.BytesRecorded);
        _mic.RecordingStopped += (_, e) => { if (e.Exception != null) onError(e.Exception); };
        _speakers.PlaybackStopped += (_, e) => { if (e.Exception != null) onError(e.Exception); };
        _speakers.Play();
        _mic.StartRecording();
    }

    public void Play(byte[] chunk) => _playback.AddSamples(chunk, 0, chunk.Length);
    public void Dispose()
    {
        _mic.Dispose();
        _speakers.Dispose();
    }
}

internal sealed class RealtimeVoice
{
    internal const string Model = "gpt-realtime-2.1-mini";
    private static readonly Uri Endpoint = new($"wss://api.openai.com/v1/realtime?model={Model}");
    private volatile bool _muted;
    private volatile bool _speaking;
    private long _resumeAfter;
    public bool Muted { get => _muted; set => _muted = value; }

    internal static byte[] SessionUpdate() => JsonSerializer.SerializeToUtf8Bytes(new
    {
        type = "session.update",
        session = new
        {
            type = "realtime", output_modalities = new[] { "audio" },
            instructions = "你是 LeysenaAI 的语音助手。用用户所用语言简短自然地回答，默认中文。没有本地文件、聊天记录或操作电脑的权限。",
            audio = new
            {
                input = new
                {
                    format = new { type = "audio/pcm", rate = 24000 },
                    turn_detection = new { type = "server_vad", silence_duration_ms = 650, create_response = true, interrupt_response = false }
                },
                output = new { format = new { type = "audio/pcm", rate = 24000 }, voice = "marin" }
            }
        }
    });

    public async Task RunAsync(ModelSettings connection, ProxySettings proxy, Action<string> status, Action<string> transcript,
        Action<ApiUsage> usage, CancellationToken token, TokenRate? price = null)
    {
        if (!connection.IsOfficialOpenAI || connection.ResolveKey().Length == 0)
            throw new AssistantException("实时语音需要 OpenAI 官方连接和密钥。");
        var settings = connection with { Model = Model, Provider = ModelProvider.OpenAI, ServiceTier = null };
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(token);
        stop.CancelAfter(TimeSpan.FromSeconds(20));
        var ct = stop.Token;
        using var socket = new ClientWebSocket();
        using var transport = new HttpMessageInvoker(proxy.CreateHandler());
        socket.Options.SetRequestHeader("Authorization", "Bearer " + settings.ResolveKey());
        status("正在连接 OpenAI…");
        await socket.ConnectAsync(Endpoint, transport, ct);
        using var devices = new WindowsVoiceDevices();
        await ConverseAsync(socket, devices, settings, status, transcript, usage, stop, price);
    }

    internal async Task ConverseAsync(ClientWebSocket socket, IVoiceDevices devices, ModelSettings settings,
        Action<string> status, Action<string> transcript, Action<ApiUsage> usage, CancellationTokenSource stop, TokenRate? price = null)
    {
        var ct = stop.Token;
        using (var created = await ReceiveAsync(socket, ct))
            if (Text(created.RootElement, "type") != "session.created")
                throw new AssistantException("语音服务未能建立会话，请检查模型权限。");
        await socket.SendAsync(SessionUpdate().AsMemory(), WebSocketMessageType.Text, true, ct);
        using (var updated = await ReceiveAsync(socket, ct))
            if (Text(updated.RootElement, "type") != "session.updated")
                throw new AssistantException("语音服务未接受音频配置，请检查模型权限。");

        stop.CancelAfter(TimeSpan.FromMinutes(30));
        var outgoing = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(40)
        {
            SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.DropOldest
        });
        ct.ThrowIfCancellationRequested();
        devices.Start((buffer, count) =>
        {
            if (ct.IsCancellationRequested) return;
            if (_speaking || devices.BufferedBytes > 0)
            {
                Interlocked.Exchange(ref _resumeAfter, Environment.TickCount64 + 200);
                return;
            }
            if (Environment.TickCount64 < Interlocked.Read(ref _resumeAfter)) return;
            // Silence lets server VAD close a turn when the user mutes mid-sentence.
            outgoing.Writer.TryWrite(_muted ? new byte[count] : buffer.AsSpan(0, count).ToArray());
        }, error => outgoing.Writer.TryComplete(new AssistantException("音频设备连接中断，请检查麦克风和扬声器。")));
        status("正在聆听");
        var sender = SendAudioAsync(socket, outgoing.Reader, ct);
        var reader = ReadRepliesAsync();
        try
        {
            var completed = await Task.WhenAny(sender, reader);
            await completed;
        }
        finally
        {
            stop.Cancel();
            outgoing.Writer.TryComplete();
            socket.Abort();
            // The first completion is propagated above. Drain the other loop before releasing the devices.
            await Task.WhenAll(sender, reader).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing | ConfigureAwaitOptions.ContinueOnCapturedContext);
        }

        async Task ReadRepliesAsync()
        {
            var text = "";
            while (true)
            {
                using var packet = await ReceiveAsync(socket, ct);
                var root = packet.RootElement;
                switch (Text(root, "type"))
                {
                    case "input_audio_buffer.speech_started": status("听到了，继续说…"); break;
                    case "input_audio_buffer.speech_stopped": status("正在思考…"); break;
                    case "response.created": text = ""; _speaking = true; break;
                    case "response.output_audio.delta":
                        if (Property(root, "delta") is not { ValueKind: JsonValueKind.String } delta ||
                            !delta.TryGetBytesFromBase64(out var chunk)) throw new JsonException();
                        devices.Play(chunk);
                        status("正在回答");
                        break;
                    case "response.output_audio_transcript.delta":
                        if (text.Length < 12000) text += Text(root, "delta");
                        transcript(text);
                        break;
                    case "response.done":
                        var response = Property(root, "response");
                        var meter = new ModelExchange(settings, "实时语音", usage, customRate: price);
                        meter.Observe(response);
                        meter.Finish();
                        if (Text(response, "status") == "failed")
                            throw ModelClient.ServiceError(Property(response, "status_details"), settings.ResolveKey(), settings.IsOfficialOpenAI) ??
                                new AssistantException("语音回复失败，请核对模型权限和连接设置。");
                        while (devices.BufferedBytes > 0) await Task.Delay(75, ct);
                        _speaking = false;
                        status("正在聆听");
                        break;
                    case "error":
                        throw ModelClient.ServiceError(root, settings.ResolveKey(), settings.IsOfficialOpenAI) ??
                            new AssistantException("语音服务返回错误。");
                }
            }
        }
    }

    private static async Task SendAudioAsync(ClientWebSocket socket, ChannelReader<byte[]> reader, CancellationToken ct)
    {
        await foreach (var pcm in reader.ReadAllAsync(ct).ConfigureAwait(false))
        {
            var packet = JsonSerializer.SerializeToUtf8Bytes(new { type = "input_audio_buffer.append", audio = pcm });
            await socket.SendAsync(packet.AsMemory(), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);
        }
    }

    private static async Task<JsonDocument> ReceiveAsync(ClientWebSocket socket, CancellationToken ct)
    {
        using var packet = new MemoryStream();
        var chunk = new byte[16384];
        while (true)
        {
            var frame = await socket.ReceiveAsync(chunk.AsMemory(), ct).ConfigureAwait(false);
            if (frame.MessageType != WebSocketMessageType.Text || packet.Length + frame.Count > 2_000_000)
                throw new AssistantException("语音连接已关闭或收到异常数据。");
            packet.Write(chunk, 0, frame.Count);
            if (frame.EndOfMessage) return JsonDocument.Parse(packet.GetBuffer().AsMemory(0, (int)packet.Length));
        }
    }
}
