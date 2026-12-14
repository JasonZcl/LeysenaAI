using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace LeysenaAI;

internal sealed class WorkspaceStore : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    };

    private readonly string _root;
    private readonly string _historyDirectory;
    private readonly FileStream _workspaceLock;

    public WorkspaceStore(string directory)
    {
        _root = Path.GetFullPath(directory);
        _historyDirectory = Path.Combine(_root, "Conversations");
        Directory.CreateDirectory(_historyDirectory);
        _workspaceLock = new FileStream(Path.Combine(_root, "workspace.lock"),
            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    public Appearance LoadAppearance()
    {
        var path = Path.Combine(_root, "appearance.json");
        try
        {
            return File.Exists(path) && ReadJson<string>(path) == "dark" ? Appearance.Dark : Appearance.Standard;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            return Appearance.Standard;
        }
    }

    public void SaveAppearance(Appearance appearance) => WriteText(Path.Combine(_root, "appearance.json"),
        JsonSerializer.Serialize(appearance == Appearance.Dark ? "dark" : "standard", JsonOptions));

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

    public IReadOnlyList<Conversation> LoadHistory(List<string> unreadableFiles)
    {
        var conversations = new List<Conversation>();
        foreach (var path in Directory.EnumerateFiles(_historyDirectory, "*.json"))
        {
            try
            {
                var conversation = ReadJson<Conversation>(path);
                if (conversation.Id.ToString("N") != Path.GetFileNameWithoutExtension(path) ||
                    conversation.Messages is not { Count: > 0 } ||
                    conversation.Messages.Any(message => message == null || message.Text == null ||
                        message.Steps == null || message.Attachments == null || message.Images == null ||
                        message.Images.Count > ImageAttachment.MaxPerTurn ||
                        message.Images.Any(image => image is not { IsValid: true })))
                    throw new InvalidDataException();

                conversations.Add(conversation);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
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

        var saved = ReadJson<StoredProfiles>(path);
        if (saved.Items == null)
            throw new InvalidDataException();

        var profiles = new List<ModelSettings>();
        var ids = new HashSet<Guid>();
        foreach (var item in saved.Items)
        {
            if (item?.Profile is not { IsConnectionValid: true } profile ||
                (profile.Model != "" && !ModelSettings.IsModelName(profile.Model)) || !ids.Add(profile.Id))
                throw new InvalidDataException();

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

            profiles.Add(profile);
        }

        return new ModelProfiles(saved.DefaultId, profiles, saved.DefaultSelection);
    }

    public void SaveModelProfiles(ModelProfiles profiles)
    {
        var saved = new StoredProfiles(profiles.DefaultId,
            profiles.Items.Select(profile => new StoredModel(profile, ProtectKey(profile))).ToArray(), profiles.DefaultSelection);
        WriteText(Path.Combine(_root, "models.json"), JsonSerializer.Serialize(saved, JsonOptions));
    }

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
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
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
        return File.Exists(path) ? ReadJson<AutomationData>(path) : AutomationData.Empty;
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
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { }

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
        var artifact = new WorkArtifact(Guid.NewGuid(), fileName);
        var directory = Path.Combine(_root, "Artifacts");
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, $"{artifact.Id:N}.md");
        await WriteTextAsync(path, content, cancellationToken);
        return artifact;
    }

    public static Task ExportAsync(string path, string content) =>
        Path.GetExtension(path).Equals(".docx", StringComparison.OrdinalIgnoreCase)
            ? WriteFileAsync(path, temporaryPath => Task.Run(() => WordExport.Write(temporaryPath, content)), CancellationToken.None)
            : WriteTextAsync(path, content, CancellationToken.None);

    private static T ReadJson<T>(string path) =>
        JsonSerializer.Deserialize<T>(File.ReadAllText(path), JsonOptions) ?? throw new InvalidDataException();

    private static void WriteText(string path, string content)
    {
        var temporaryPath = $"{path}.{Guid.NewGuid():N}.tmp";
        try
        {
            File.WriteAllText(temporaryPath, content, Encoding.UTF8);
            File.Move(temporaryPath, path, overwrite: true);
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

    public void Dispose() => _workspaceLock.Dispose();
}
