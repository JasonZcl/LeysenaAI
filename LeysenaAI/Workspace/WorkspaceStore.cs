using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace LeysenaAI;

internal sealed partial class WorkspaceStore : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    };

    private readonly string _root;
    private readonly string _historyDirectory;
    private readonly FileStream _workspaceLock;
    internal WorkspaceNetwork Network { get; }
    internal FileActivityLog Transfers { get; } = new();
    internal ArtifactCatalog Catalog { get; }
    private readonly HashSet<string> _preserveOnWrite = new(StringComparer.OrdinalIgnoreCase);

    internal static bool IsReadError(Exception error) =>
        error is IOException or UnauthorizedAccessException or InvalidDataException or JsonException;

    public WorkspaceStore(string directory) : this(directory, null) { }

    internal WorkspaceStore(string directory, System.Net.Http.HttpMessageHandler? modelHandler)
    {
        _root = Path.GetFullPath(directory);
        _historyDirectory = Path.Combine(_root, "Conversations");
        Directory.CreateDirectory(_historyDirectory);
        _workspaceLock = new FileStream(Path.Combine(_root, "workspace.lock"),
            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        Network = new WorkspaceNetwork(LoadProxy(), modelHandler);
        Catalog = new ArtifactCatalog(_root);
    }

    private string ProxyPath => Path.Combine(_root, "network-proxy.json");
    private static readonly byte[] ProxyEntropy = Encoding.UTF8.GetBytes("LeysenaAI/workspace-proxy/v1");

    private ProxySettings LoadProxy()
    {
        try
        {
            var encrypted = ReadJson<byte[]>(ProxyPath);
            var bytes = ProtectedData.Unprotect(encrypted, ProxyEntropy, DataProtectionScope.CurrentUser);
            try
            {
                return JsonSerializer.Deserialize<ProxySettings>(bytes, JsonOptions)?.Validate() ?? throw new InvalidDataException();
            }
            finally { CryptographicOperations.ZeroMemory(bytes); }
        }
        catch (FileNotFoundException) { return new ProxySettings(); }
        catch (Exception e) when (IsReadError(e) || e is CryptographicException or AssistantException)
        {
            _preserveOnWrite.Add(ProxyPath);
            return new ProxySettings(ProxyMode.Unavailable);
        }
    }

    internal void SaveProxy(ProxySettings settings)
    {
        var valid = settings.Validate();
        var bytes = JsonSerializer.SerializeToUtf8Bytes(valid, JsonOptions);
        try
        {
            var encrypted = ProtectedData.Protect(bytes, ProxyEntropy, DataProtectionScope.CurrentUser);
            WriteText(ProxyPath, JsonSerializer.Serialize(encrypted));
        }
        finally { CryptographicOperations.ZeroMemory(bytes); }
        Network.Apply(valid);
    }

    public Appearance LoadAppearance()
    {
        var path = Path.Combine(_root, "appearance.json");
        try
        {
            return File.Exists(path) && ReadJson<string>(path) == "dark" ? Appearance.Dark : Appearance.Standard;
        }
        catch (Exception error) when (IsReadError(error))
        {
            return Appearance.Standard;
        }
    }

    public void SaveAppearance(Appearance appearance) => WriteText(Path.Combine(_root, "appearance.json"),
        JsonSerializer.Serialize(appearance == Appearance.Dark ? "dark" : "standard", JsonOptions));

    private string QuotaSourcePath => Path.Combine(_root, "quota-source.json");
    internal bool UseLocalCodex()
    {
        try { return File.Exists(QuotaSourcePath) && ReadJson<string>(QuotaSourcePath) == "codex"; }
        catch (Exception error) when (IsReadError(error)) { return false; }
    }
    internal void SaveQuotaSource(bool useCodex) => WriteText(QuotaSourcePath, JsonSerializer.Serialize(useCodex ? "codex" : "website"));

    // Browser profiles must not be shared across workspaces or linked accounts.
    internal string UsageBrowserFolder(Guid account)
    {
        var partition = SHA256.HashData(Encoding.UTF8.GetBytes(_root.ToUpperInvariant() + "|" + account.ToString("N")));
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "LeysenaAI", "UsageBrowser", Convert.ToHexString(partition)[..24]);
    }

    internal string UsagePath(DateTime month) => Path.Combine(_root, $"usage-{month:yyyy-MM}.jsonl");
    internal ToolPreferences LoadToolServices()
    {
        var path = Path.Combine(_root, "tool-services.json");
        return File.Exists(path) ? ReadJson<ToolPreferences>(path) : new();
    }
    internal void SaveToolServices(ToolPreferences services) =>
        WriteText(Path.Combine(_root, "tool-services.json"), JsonSerializer.Serialize(services, JsonOptions));
    internal ModelPrice[] LoadPrices() => File.Exists(Path.Combine(_root, "model-prices.json"))
        ? ReadJson<ModelPrice[]>(Path.Combine(_root, "model-prices.json")) : [];
    internal void SavePrices(ModelPrice[] prices) =>
        WriteText(Path.Combine(_root, "model-prices.json"), JsonSerializer.Serialize(prices, JsonOptions));
    internal decimal LoadBudget() => File.Exists(Path.Combine(_root, "budget.json"))
        ? ReadJson<decimal>(Path.Combine(_root, "budget.json")) : 0;
    internal void SaveBudget(decimal budget) => WriteText(Path.Combine(_root, "budget.json"), JsonSerializer.Serialize(budget));

    internal string ImagePath(Guid id) => Path.Combine(_root, "Images", $"{id:N}.png");

    internal async Task<Guid> SaveImageAsync(byte[] png, CancellationToken token)
    {
        var id = Guid.NewGuid();
        var path = ImagePath(id);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await WriteFileAsync(path, temporary => File.WriteAllBytesAsync(temporary, png, token), token);
        return id;
    }

    public OperationApprovalMode LoadApprovalMode()
    {
        var path = Path.Combine(_root, "operation-approval.json");
        try
        {
            var setting = ReadJson<string>(path);
            return setting switch
            {
                "automatic" => OperationApprovalMode.Automatic,
                "full" => OperationApprovalMode.FullAccess,
                _ => OperationApprovalMode.Ask
            };
        }
        catch (FileNotFoundException)
        {
            return OperationApprovalMode.Automatic;
        }
        catch (Exception error) when (IsReadError(error))
        {
            return OperationApprovalMode.Ask;
        }
    }

    public void SaveApprovalMode(OperationApprovalMode mode) => WriteText(Path.Combine(_root, "operation-approval.json"),
        JsonSerializer.Serialize(mode switch
        {
            OperationApprovalMode.Automatic => "automatic",
            OperationApprovalMode.FullAccess => "full",
            _ => "ask"
        }, JsonOptions));

    public IReadOnlyList<WorkspaceProject> LoadProjects()
    {
        var path = Path.Combine(_root, "projects.json");
        if (!File.Exists(path))
            return [];

        var projects = ReadJson<WorkspaceProject[]>(path);
        var ids = new HashSet<Guid>();
        if (projects.Any(project => project == null || project.Id == Guid.Empty || !ids.Add(project.Id) ||
            string.IsNullOrWhiteSpace(project.Name) || project.Instructions == null ||
            project.CodeFolder == null || project.SourceIds == null))
            throw new InvalidDataException("项目配置无效。");
        return projects;
    }

    public void SaveProjects(IReadOnlyList<WorkspaceProject> projects) =>
        WriteText(Path.Combine(_root, "projects.json"), JsonSerializer.Serialize(projects, JsonOptions));

    public IReadOnlyList<ConversationGroup> LoadConversationGroups()
    {
        var path = Path.Combine(_root, "conversation-groups.json");
        if (!File.Exists(path))
            return [];

        var groups = ReadJson<ConversationGroup[]>(path);
        var groupIds = new HashSet<Guid>();
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var conversations = new HashSet<Guid>();
        foreach (var group in groups)
        {
            if (group == null || group.Id == Guid.Empty || !groupIds.Add(group.Id) ||
                !ConversationGroup.IsValidName(group.Name) || !names.Add(group.Name.Trim()) ||
                group.ConversationIds == null ||
                group.ConversationIds.Any(id => id == Guid.Empty || !conversations.Add(id)))
                throw new InvalidDataException("会话分组配置无效。");
        }
        return groups;
    }

    public void SaveConversationGroups(IReadOnlyList<ConversationGroup> groups) =>
        WriteText(Path.Combine(_root, "conversation-groups.json"), JsonSerializer.Serialize(groups, JsonOptions));

    public IReadOnlyList<Conversation> LoadHistory(List<string> unreadableFiles)
    {
        var conversations = new List<Conversation>();
        foreach (var path in Directory.EnumerateFiles(_historyDirectory, "*.json"))
        {
            try
            {
                var conversation = ReadJson<Conversation>(path);
                if (conversation.Id == Guid.Empty || conversation.Id.ToString("N") != Path.GetFileNameWithoutExtension(path) ||
                    conversation.Title == null ||
                    conversation.PendingSchedule is { } pending && (string.IsNullOrWhiteSpace(pending.Prompt) ||
                        pending.DocumentIds == null || !Enum.IsDefined(pending.Workflow)) ||
                    conversation.Messages is not { Count: > 0 } ||
                    conversation.Messages.Any(message => message == null || message.Text == null ||
                        message.Workflow is { } kind && !Enum.IsDefined(kind) ||
                        message.Steps == null || message.Steps.Any(step => step?.Label == null) ||
                        message.ScheduleChoices?.Any(choice => choice == null || choice.JobId == Guid.Empty ||
                            choice.Number < 1 || choice.Name == null || choice.Timing == null) == true ||
                        message.Attachments == null || message.Attachments.Any(file => file?.Name == null || file.Text == null) ||
                        message.Images == null ||
                        message.Images.Count > ImageAttachment.MaxPerTurn ||
                        message.Images.Any(image => image is not { IsValid: true })))
                    throw new InvalidDataException();

                conversations.Add(conversation);
            }
            catch (Exception error) when (IsReadError(error))
            {
                unreadableFiles.Add(Path.GetFileName(path));
            }
        }

        return conversations.OrderByDescending(conversation => conversation.UpdatedAt).ToList();
    }

    public void Save(Conversation conversation)
    {
        var path = Path.Combine(_historyDirectory, $"{conversation.Id:N}.json");
        WriteText(path, JsonSerializer.Serialize(conversation, JsonOptions));
    }

    public ModelProfiles LoadModelProfiles(out int unavailableKeys)
    {
        unavailableKeys = 0;
        var path = Path.Combine(_root, "models.json");
        if (!File.Exists(path))
            return LoadLegacyModel();

        var ids = new HashSet<Guid>();
        var saved = ReadJson<StoredProfiles>(path, data => data.Items != null &&
            data.Items.All(item => item?.Profile is { IsConnectionValid: true } profile &&
                (profile.Model == "" || ModelSettings.IsModelName(profile.Model)) && ids.Add(profile.Id)));
        var profiles = new List<ModelSettings>();
        foreach (var item in saved.Items)
        {
            var profile = item.Profile;
            if (item.ProtectedKey is { Length: > 0 } encrypted)
            {
                try
                {
                    var keyBytes = ProtectedData.Unprotect(encrypted, KeyIdentity(profile), DataProtectionScope.CurrentUser);
                    try { profile = profile with { ApiKey = Encoding.UTF8.GetString(keyBytes), RememberKey = true }; }
                    finally { CryptographicOperations.ZeroMemory(keyBytes); }
                }
                catch (CryptographicException)
                {
                    unavailableKeys++;
                }
            }

            profiles.Add(ValidateBalanceSettings(profile));
        }

        return new ModelProfiles(saved.DefaultId, profiles, saved.DefaultSelection);
    }

    public void SaveModelProfiles(ModelProfiles profiles)
    {
        var saved = new StoredProfiles(profiles.DefaultId,
            profiles.Items.Select(profile => new StoredModel(ValidateBalanceSettings(profile), ProtectKey(profile))).ToArray(), profiles.DefaultSelection);
        WriteText(Path.Combine(_root, "models.json"), JsonSerializer.Serialize(saved, JsonOptions));
    }

    // A malformed or stale optional mapping must never disable the model connection or be written back.
    private static ModelSettings ValidateBalanceSettings(ModelSettings profile) =>
        profile.CustomBalance == null || CustomBalanceReader.Supports(profile) ? profile : profile with { CustomBalance = null };

    private ModelProfiles LoadLegacyModel()
    {
        var path = Path.Combine(_root, "model.json");
        var hasLegacySettings = File.Exists(path);
        var settings = hasLegacySettings ? ReadJson<ModelSettings>(path) : new ModelSettings
        {
            Provider = ModelProvider.OpenAI,
            PresetId = ModelPresets.OpenAi.Id
        };

        if ((!hasLegacySettings && settings.EnvironmentKey().Length == 0) || (int)settings.Provider == 0)
            return ModelProfiles.Empty;

        if (settings.Provider == ModelProvider.OpenAI)
            settings = settings with { BaseUrl = ModelSettings.OpenAiBase };
        if (!settings.IsValid)
            throw new InvalidDataException();

        settings = settings with
        {
            Id = new Guid("598cc641-8d25-4c30-a22c-faa808808486"),
            PresetId = ModelPresets.Match(settings)?.Id ?? "custom"
        };
        return new ModelProfiles(settings.Id, [settings]);
    }

    private static byte[]? ProtectKey(ModelSettings profile)
    {
        if (!profile.RememberKey || profile.ApiKey.Length == 0)
            return null;

        var keyBytes = Encoding.UTF8.GetBytes(profile.ApiKey);
        try { return ProtectedData.Protect(keyBytes, KeyIdentity(profile), DataProtectionScope.CurrentUser); }
        finally { CryptographicOperations.ZeroMemory(keyBytes); }
    }

    private static byte[] KeyIdentity(ModelSettings profile) =>
        Encoding.UTF8.GetBytes($"{profile.Id:N}\n{profile.Provider}\n{profile.BaseUrl}");

    private sealed record StoredModel(ModelSettings Profile, byte[]? ProtectedKey);
    private sealed record StoredProfiles(Guid DefaultId, IReadOnlyList<StoredModel> Items,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ModelSelection? DefaultSelection = null);

    public IReadOnlyList<LibraryDocument> LoadLibrary(List<string> unreadableFiles)
    {
        var directory = Path.Combine(_root, "Library");
        if (!Directory.Exists(directory))
            return [];

        var documents = new List<LibraryDocument>();
        foreach (var path in Directory.EnumerateFiles(directory, "*.json"))
        {
            try
            {
                var document = ReadJson<LibraryDocument>(path);
                if (document.Id.ToString("N") != Path.GetFileNameWithoutExtension(path) ||
                    string.IsNullOrWhiteSpace(document.Name) || string.IsNullOrWhiteSpace(document.Text))
                    throw new InvalidDataException();
                documents.Add(document);
            }
            catch (Exception error) when (IsReadError(error))
            {
                unreadableFiles.Add(Path.GetFileName(path));
            }
        }

        return documents.OrderByDescending(document => document.ImportedAt).ToArray();
    }

    public void SaveLibraryDocument(LibraryDocument document)
    {
        var directory = Path.Combine(_root, "Library");
        Directory.CreateDirectory(directory);
        WriteText(Path.Combine(directory, $"{document.Id:N}.json"), JsonSerializer.Serialize(document, JsonOptions));
    }

    public void DeleteLibraryDocument(Guid id) =>
        File.Delete(Path.Combine(_root, "Library", $"{id:N}.json"));

    public AutomationData LoadAutomation()
    {
        var path = Path.Combine(_root, "schedules.json");
        return File.Exists(path) ? ReadJson<AutomationData>(path, data => data.IsValid()) : AutomationData.Empty;
    }

    public void SaveAutomation(AutomationData data) =>
        WriteText(Path.Combine(_root, "schedules.json"), JsonSerializer.Serialize(data, JsonOptions));

    public bool? GetTradingDay(DateOnly date)
    {
        var path = Path.Combine(_root, "work", "stock-monitor", "trading-day-cache.json");
        try
        {
            if (File.Exists(path) && ReadJson<TradingDayCache>(path) is { IsTradingDay: not null } cache && cache.Date == date)
                return cache.IsTradingDay;
        }
        catch (Exception error) when (IsReadError(error)) { }

        var open = StockBriefing.ScheduledTradingDay(date);
        if (open.HasValue)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                WriteText(path, JsonSerializer.Serialize(new TradingDayCache(date, open.Value), JsonOptions));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        return open;
    }

    public async Task<WorkArtifact> SaveArtifactAsync(string fileName, string content, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var artifact = new WorkArtifact(Guid.NewGuid(), fileName);
        var directory = Path.Combine(_root, "Artifacts");
        Directory.CreateDirectory(directory);
        if (artifact.Format is { } format)
        {
            var (bytes, pages) = await Task.Run(() =>
            {
                var data = ArtifactFormats.FromText(fileName, content);
                if (format.Kind != ArtifactKind.Presentation) return (data, 0);
                using var parts = new ZipArchive(new MemoryStream(data, writable: false), ZipArchiveMode.Read);
                var count = parts.Entries.Count(entry => entry.FullName.StartsWith("ppt/slides/slide", StringComparison.Ordinal)
                    && entry.FullName.EndsWith(".xml", StringComparison.Ordinal));
                if (count == 0) throw new InvalidDataException("没有可保存的幻灯片。");
                return (data, count);
            }, cancellationToken);
            await ExportFileAsync(OfficePath(artifact), bytes, cancellationToken);
            return artifact with { SlideCount = pages };
        }
        var path = Path.Combine(directory, $"{artifact.Id:N}.md");
        await WriteTextAsync(path, content, cancellationToken);
        return artifact;
    }

    internal string OfficePath(WorkArtifact artifact)
    {
        var format = artifact.Format ?? throw new InvalidDataException("不支持此文件格式。");
        return Path.Combine(_root, "Artifacts", $"{artifact.Id:N}{format.Extension}");
    }

    internal static Task ExportFileAsync(string path, byte[] bytes, CancellationToken token) =>
        WriteFileAsync(path, tmp => File.WriteAllBytesAsync(tmp, bytes, token), token);

    public static async Task ExportAsync(string path, string content, CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        var ext = Path.GetExtension(path).ToLowerInvariant();
        if (OfficeFileType.ForName(path) != null)
        {
            var bytes = await Task.Run(() => ArtifactFormats.FromText(Path.GetFileName(path), content), token);
            await ExportFileAsync(path, bytes, token);
        }
        else if (ext is ".md" or ".txt")
            await WriteTextAsync(path, content, token);
        else
            throw new InvalidDataException("请使用导出列表中的文件扩展名。");
    }

    private T ReadJson<T>(string path, Func<T, bool>? validate = null)
    {
        try
        {
            var data = JsonSerializer.Deserialize<T>(File.ReadAllText(path), JsonOptions);
            if (data == null || validate != null && !validate(data))
                throw new InvalidDataException();
            return data;
        }
        catch (Exception error) when (IsReadError(error) && error is not FileNotFoundException)
        {
            // A later explicit save may recreate the settings. Preserve the unreadable original first.
            _preserveOnWrite.Add(path);
            throw;
        }
    }

    private void WriteText(string path, string content)
    {
        var temporaryPath = $"{path}.{Guid.NewGuid():N}.tmp";
        try
        {
            File.WriteAllText(temporaryPath, content, Encoding.UTF8);
            if (_preserveOnWrite.Contains(path) && File.Exists(path))
                File.Replace(temporaryPath, path, $"{path}.{Guid.NewGuid():N}.bak");
            else
                File.Move(temporaryPath, path, overwrite: true);
            _preserveOnWrite.Remove(path);
        }
        finally
        {
            TryRemoveTemporaryFile(temporaryPath);
        }
    }

    private static Task WriteTextAsync(string path, string content, CancellationToken cancellationToken) =>
        WriteFileAsync(path, temporaryPath => File.WriteAllTextAsync(temporaryPath, content, new UTF8Encoding(false), cancellationToken),
            cancellationToken);

    private static async Task WriteFileAsync(string path, Func<string, Task> write, CancellationToken cancellationToken)
    {
        var temporaryPath = $"{path}.{Guid.NewGuid():N}.tmp";
        try
        {
            await write(temporaryPath);
            cancellationToken.ThrowIfCancellationRequested();
            File.Move(temporaryPath, path, overwrite: true);
        }
        finally
        {
            TryRemoveTemporaryFile(temporaryPath);
        }
    }

    private static void TryRemoveTemporaryFile(string path)
    {
        try { File.Delete(path); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }

    public void Dispose()
    {
        Network.Dispose();
        _workspaceLock.Dispose();
    }
}
