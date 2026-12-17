using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace LeysenaAI;

internal sealed record GatewayModelList(Uri Address, ModelDirectory Catalog)
{
    public IReadOnlyList<string> Models => Catalog.Models;
}

internal sealed partial class ModelClient
{
    private readonly record struct ModelListTarget(Uri Address, ModelProvider Protocol);

    public async Task<IReadOnlyList<string>> ListPublicModelsAsync(ModelProvider provider, Uri address, CancellationToken cancellationToken) =>
        (await ListPublicDirectoryAsync(provider, address, cancellationToken).ConfigureAwait(false)).Models;

    internal Task<ModelDirectory> ListPublicDirectoryAsync(ModelProvider provider, Uri address, CancellationToken cancellationToken) =>
        WithDeadlineAsync(TimeSpan.FromSeconds(25), cancellationToken,
            token => ReadModelListAsync(new ModelListTarget(WithModelsPath(address), provider), "", token));

    public Task<GatewayModelList> ListGatewayModelsAsync(ModelProvider provider, Uri address, string key, CancellationToken cancellationToken) =>
        WithDeadlineAsync(TimeSpan.FromSeconds(25), cancellationToken, async token =>
        {
            AssistantException? failure = null;
            GatewayModelList? emptyList = null;
            foreach (var target in GatewayModelListTargets(address, provider, key.Length > 0).Distinct())
            {
                try
                {
                    var catalog = await ReadModelListAsync(target, key, token).ConfigureAwait(false);
                    var result = new GatewayModelList(target.Address, catalog);
                    if (catalog.HasCatalogData)
                        return result;
                    emptyList ??= result;
                }
                catch (AssistantException error) when (CatalogErrorPriority(error.StatusCode) >= 0)
                {
                    if (failure == null || CatalogErrorPriority(error.StatusCode) > CatalogErrorPriority(failure.StatusCode))
                        failure = error;
                }
            }

            return emptyList ?? throw (failure ?? new AssistantException("无法读取网关的模型列表。"));
        });

    private static Uri WithModelsPath(Uri address) => new(address.AbsoluteUri.TrimEnd('/') + "/models");

    private static IEnumerable<ModelListTarget> GatewayModelListTargets(Uri address, ModelProvider provider, bool hasKey)
    {
        var direct = WithModelsPath(address);
        yield return new ModelListTarget(direct, provider);

        var path = address.AbsolutePath.TrimEnd('/');
        var lastSlash = path.LastIndexOf('/');
        var segment = path[(lastSlash + 1)..];
        var versioned = segment.Length > 1 && segment[0] is ('v' or 'V') && char.IsAsciiDigit(segment[1]);
        var versionedCatalog = direct;
        if (!versioned)
        {
            var version = provider == ModelProvider.Gemini ? "v1beta" : "v1";
            versionedCatalog = new Uri(address.AbsoluteUri.TrimEnd('/') + $"/{version}/models");
            yield return new ModelListTarget(versionedCatalog, provider);
        }

        var native = provider is ModelProvider.Claude or ModelProvider.Gemini;
        var tryCompatibleAuth = native && (hasKey || provider == ModelProvider.Claude);
        if (tryCompatibleAuth)
        {
            yield return new ModelListTarget(direct, ModelProvider.Compatible);
            yield return new ModelListTarget(versionedCatalog, ModelProvider.Compatible);
        }

        // Preserve the gateway prefix when the selected protocol has its own route group.
        var scope = versioned ? path[..lastSlash] : path;
        var groupSlash = scope.LastIndexOf('/');
        var group = scope[(groupSlash + 1)..].ToLowerInvariant();
        var protocolGroup = provider switch
        {
            ModelProvider.Claude => group is "anthropic" or "claude",
            ModelProvider.Gemini => group is "google" or "gemini",
            _ => group == "openai"
        };
        if (protocolGroup)
            scope = scope[..groupSlash];

        var shared = new Uri(address.GetLeftPart(UriPartial.Authority) + scope + "/v1/models");
        if (shared != direct && shared != versionedCatalog)
            yield return new ModelListTarget(shared, ModelProvider.Compatible);
    }

    private static int CatalogErrorPriority(HttpStatusCode? status) => status switch
    {
        HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => 3,
        HttpStatusCode.BadRequest => 2,
        HttpStatusCode.OK or HttpStatusCode.NoContent => 1,
        HttpStatusCode.NotFound or HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotImplemented => 0,
        _ => -1
    };

    private async Task<ModelDirectory> ReadModelListAsync(ModelListTarget target, string key, CancellationToken token)
    {
        using var lease = Network.Open();
        var catalog = new ModelListReader(target);
        var visitedQueries = new HashSet<string>(StringComparer.Ordinal);
        var address = target.Address;
        for (var page = 0; page < 20; page++)
        {
            var query = await ReadCatalogPageAsync(lease.Http.Models, address, key, catalog, token).ConfigureAwait(false);
            if (query == null || !visitedQueries.Add(query)) break;
            address = new UriBuilder(target.Address) { Query = query }.Uri;
        }
        return catalog.Build();
    }

    private static async Task<string?> ReadCatalogPageAsync(HttpClient client, Uri address, string key, ModelListReader catalog,
        CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, address);
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        AddAuthentication(request, catalog.Protocol, key);

        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        var status = response.StatusCode;
        if (key.Length == 0 && status is (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden))
            throw new AssistantException($"HTTP {(int)status} · 该网关的模型列表需要授权。", status);
        if (status is HttpStatusCode.NotFound or HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotImplemented)
            throw new AssistantException($"HTTP {(int)status} · {address.AbsolutePath} 未提供模型列表。", status);
        if (!response.IsSuccessStatusCode)
            throw await CreateHttpErrorAsync(response, key, token).ConfigureAwait(false);

        var invalidList = $"HTTP {(int)status} · {address.AbsolutePath} 未返回可读取的模型列表。";
        if (status == HttpStatusCode.NoContent || response.Content.Headers.ContentType?.MediaType == "text/html")
            throw new AssistantException(invalidList, status);

        try
        {
            using var document = await response.Content.ReadFromJsonAsync<JsonDocument>(cancellationToken: token).ConfigureAwait(false);
            if (document == null || !catalog.TryReadPage(document.RootElement, out var nextQuery))
                throw new AssistantException(invalidList, status);
            return nextQuery;
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException)
        {
            throw new AssistantException(invalidList, status);
        }
    }

    private sealed class ModelListReader(ModelListTarget target)
    {
        private readonly HashSet<string> _names = new(ModelAvailability.IdComparer);
        private readonly HashSet<string> _excluded = new(ModelAvailability.IdComparer);
        private readonly string _service = ModelAvailability.Service(target.Address);
        private readonly DateTimeOffset _now = DateTimeOffset.UtcNow;
        internal ModelProvider Protocol { get; } = target.Protocol;

        internal bool TryReadPage(JsonElement root, out string? nextQuery)
        {
            nextQuery = null;
            var models = CatalogField(root, "data");
            if (models.ValueKind != JsonValueKind.Array) models = CatalogField(root, "models");
            if (models.ValueKind != JsonValueKind.Array) models = root;
            if (models.ValueKind != JsonValueKind.Array) return false;

            foreach (var entry in models.EnumerateArray())
            {
                var name = ModelId(entry, Protocol);
                if (!ModelSettings.IsModelName(name)) continue;
                if (ModelAvailability.IsUnavailable(entry, _now) || ModelAvailability.IsRetired(name, _service, _now))
                    _excluded.Add(name);
                else if (SupportsTextGeneration(entry))
                    _names.Add(name);
            }

            nextQuery = NextCatalogQuery(root);
            return true;
        }

        internal ModelDirectory Build()
        {
            // A later page may disable a model already returned on an earlier page.
            _names.ExceptWith(_excluded);
            return new ModelDirectory(_names.Order(ModelAvailability.IdComparer).ToArray(), Excluded: _excluded);
        }
    }

    private static string? ModelId(JsonElement entry, ModelProvider protocol)
    {
        var id = entry.ValueKind == JsonValueKind.String ? entry.GetString() :
            CatalogText(entry, "id") ?? CatalogText(entry, "modelId") ?? CatalogText(entry, "model_id") ??
            CatalogText(entry, "model") ?? CatalogText(entry, "slug");
        if (string.IsNullOrWhiteSpace(id))
            return CatalogText(entry, "name") is { } resource ? GeminiModelName(resource.Trim()) : null;
        id = id.Trim();
        return protocol == ModelProvider.Gemini ? GeminiModelName(id) : id;
    }

    private static bool SupportsTextGeneration(JsonElement entry)
    {
        static bool Allows(JsonElement options, string value) =>
            options.ValueKind != JsonValueKind.Array || options.EnumerateArray().Any(option =>
                option.ValueKind == JsonValueKind.String && ModelAvailability.IdComparer.Equals(option.GetString(), value));

        var architecture = ModelStream.Property(entry, "architecture");
        return Allows(ModelStream.Property(architecture, "output_modalities"), "text") &&
            Allows(ModelStream.Property(entry, "supportedGenerationMethods"), "generateContent");
    }

    private static string? NextCatalogQuery(JsonElement root)
    {
        if (CatalogText(root, "nextPageToken") is { } pageToken)
            return "pageToken=" + Uri.EscapeDataString(pageToken);
        if (CatalogField(root, "has_more").ValueKind == JsonValueKind.True && CatalogText(root, "last_id") is { } lastId)
            return "after_id=" + Uri.EscapeDataString(lastId);
        return null;
    }

    // Some compatible gateways serialize ID / ModelId / Name with PascalCase.
    // Do not change the case of the value, pagination tokens or request payload.
    private static JsonElement CatalogField(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object) return default;
        if (element.TryGetProperty(name, out var exact)) return exact;
        foreach (var field in element.EnumerateObject())
            if (string.Equals(field.Name, name, StringComparison.OrdinalIgnoreCase)) return field.Value;
        return default;
    }

    private static string? CatalogText(JsonElement element, string name)
    {
        var value = CatalogField(element, name);
        var text = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        return string.IsNullOrWhiteSpace(text) ? null : text;
    }
}
