using System.IO;
using System.Security.Cryptography;

namespace LeysenaAI;

internal sealed partial class WorkspaceSession
{
    private bool HasSelectedConnection => Current.ModelId.GetValueOrDefault() != Guid.Empty;
    internal ModelSelection? CurrentModelSelection => HasSelectedConnection ? Current.ModelSelection : _profiles.DefaultSelection;
    public ModelSettings Settings => ResolveModel(HasSelectedConnection ? Current.ModelId!.Value : _profiles.DefaultId, CurrentModelSelection);
    public IReadOnlyList<ModelSettings> ConfiguredModels => _profiles.Items;
    public bool NeedsModel => !Settings.IsValid;

    internal ModelSettings ResolveModel(Guid id, ModelSelection? selection)
    {
        var connection = _profiles.Get(id);
        return selection?.ApplyTo(connection) ?? connection;
    }

    private void LoadModelProfiles()
    {
        try
        {
            _profiles = _store.LoadModelProfiles(out var unavailableKeys);
            if (unavailableKeys > 0)
                Notice = $"有 {unavailableKeys} 个模型密钥需要在模型中心重新填写。";
        }
        catch (Exception error) when (WorkspaceStore.IsReadError(error))
        {
            Notice = "模型配置无法读取，请在模型中心检查连接。";
        }
    }

    public void SaveModel(ModelSettings settings, bool use)
    {
        var items = _profiles.Items.ToList();
        var index = items.FindIndex(profile => profile.Id == settings.Id);
        if (index == -1)
            items.Add(settings);
        else
            items[index] = settings;

        UpdateModels(use || _profiles.DefaultId == Guid.Empty
            ? new ModelProfiles(settings.Id, items)
            : _profiles with { Items = items });
        if (use)
            UseModel(settings);
    }

    public void RemoveModel(ModelSettings settings)
    {
        var items = _profiles.Items.Where(profile => profile.Id != settings.Id).ToArray();
        UpdateModels(_profiles.DefaultId == settings.Id
            ? new ModelProfiles(items.FirstOrDefault()?.Id ?? Guid.Empty, items)
            : _profiles with { Items = items });
    }

    private void UpdateModels(ModelProfiles updated)
    {
        _store.SaveModelProfiles(updated);
        foreach (var profile in _profiles.Items)
            if (profile != updated.Get(profile.Id)) ChatQuota.ForgetConnection(profile.Id);
        _profiles = updated;
        Usage.SetConnections(ConfiguredModels);
        Notify(nameof(ConfiguredModels));
        RefreshModel();
    }

    public bool SelectModel(Guid connectionId, string model)
    {
        var profile = _profiles.Get(connectionId);
        if (!ModelSettings.IsModelName(model))
            return false;
        var current = Settings;
        ModelSelection? selection;
        if (current.Id == connectionId && ModelAvailability.IdComparer.Equals(current.Model, model))
        {
            // Correcting only the upstream spelling must preserve speed and reasoning preferences.
            selection = current.Model == model
                ? CurrentModelSelection
                : new ModelSelection(model, current.ServiceTier, current.ReasoningEffort);
        }
        else if (ModelAvailability.IdComparer.Equals(profile.Model, model))
        {
            selection = model == profile.Model
                ? null
                : new ModelSelection(model, profile.ServiceTier, profile.ReasoningEffort);
        }
        else
            selection = new ModelSelection(model, null, null);

        return UseModel(profile, selection, remember: true);
    }

    public bool SetModelPerformance(string? tier, string? effort)
    {
        var current = Settings;
        return current.CanTunePerformance &&
            UseModel(_profiles.Get(current.Id), new ModelSelection(current.Model, tier, effort));
    }

    private bool UseModel(ModelSettings profile, ModelSelection? selection = null, bool remember = false)
    {
        if (!(selection?.ApplyTo(profile) ?? profile).IsAvailable)
        {
            Notice = "请先在「模型中心」配置这个模型的 API 密钥。";
            return false;
        }

        Current.ModelId = profile.Id;
        Current.ModelSelection = selection;
        RefreshModel();
        Notice = IsRunningHere ? "设置将在下一轮生效。" : "";
        if (remember)
            RememberModel(profile.Id, selection);
        if (Current.Messages.Count > 0)
            Save(Current);
        return true;
    }

    private void RememberModel(Guid id, ModelSelection? selection)
    {
        if (_profiles.DefaultId == id && _profiles.DefaultSelection == selection)
            return;

        var updated = _profiles with { DefaultId = id, DefaultSelection = selection };
        try
        {
            _store.SaveModelProfiles(updated);
            _profiles = updated;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException)
        {
            Notice = "模型已切换，暂时无法保存为新对话的默认选项。";
        }
    }

    private void RefreshModel()
    {
        RefreshQuotaAccount();
        Notify(nameof(Settings));
        Notify(nameof(ActiveToolLabel));
        Notify(nameof(NeedsModel));
    }
}
