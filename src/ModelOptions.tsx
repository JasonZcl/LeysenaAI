import { feedback } from "./native-feedback";
import { uiText } from "./language";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronDown, RefreshCw, Zap } from "lucide-react";
import { api, type Profile } from "./core";
import {
  modelCatalogConnection,
  modelCatalogRevision,
  peekModelCatalog,
  readModelCatalog,
  subscribeModelCatalog,
  type ModelChoice,
  type ModelCatalog as Catalog,
} from "./model-catalog-cache";
import {
  editGeneration,
  modelControls,
  type Selection,
} from "./model-controls";
import { useComposerPopover } from "./use-composer-popover";
import "./model-options.css";

export type { Selection } from "./model-controls";
type Props = {
  profile: Profile;
  value: Selection;
  onChange: (value: Selection) => Promise<void> | void;
  onPendingChange?: (pending: boolean) => void;
  pending?: boolean;
  disabled?: boolean;
};

export function ModelOptions(props: Props) {
  useSyncExternalStore(subscribeModelCatalog, () =>
    modelCatalogRevision(props.profile.id),
  );
  return (
    <QuickModelOptions key={modelCatalogConnection(props.profile)} {...props} />
  );
}

function QuickModelOptions({
  profile,
  value,
  onChange,
  onPendingChange,
  pending,
  disabled,
}: Props) {
  const { open, setOpen, trigger, panel, position } = useComposerPopover(
    296,
    "right",
  );
  const [view, setView] = useState<"controls" | "models" | "speed">("controls");
  const [catalog, setCatalog] = useState<Catalog>(
    () => peekModelCatalog(profile, value.model)?.value ?? { models: [] },
  );
  const [catalogModel, setCatalogModel] = useState(value.model);
  const [activeModel, setActiveModel] = useState<ModelChoice | undefined>(() =>
    catalog.models.find((item) => item.model === value.model),
  );
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value),
    applied = useRef(value);
  const [loading, setLoading] = useState(false),
    [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState(""),
    [manualId, setManualId] = useState("");
  const mounted = useRef(true),
    request = useRef(0),
    working = useRef(false);
  const queued = useRef<{
    next: Selection;
    model?: ModelChoice;
    commit: Props["onChange"];
  } | null>(null);
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current++;
    };
  }, []);
  useEffect(() => {
    if (!working.current) {
      applied.current = value;
      draftRef.current = value;
      setDraft(value);
    }
  }, [
    value.model,
    value.reasoningEffort,
    value.serviceTier,
    value.gatewayOptions,
  ]);

  const reading = useRef(false);
  function showCatalog(model: string, next: Catalog) {
    setCatalog(next);
    setCatalogModel(model);
    if (model === draftRef.current.model)
      setActiveModel(next.models.find((item) => item.model === model));
  }
  async function reload(model = draftRef.current.model, force = false) {
    const sequence = ++request.current;
    const cached = peekModelCatalog(profile, model);
    if (cached) {
      showCatalog(model, cached.value);
      if (cached.fresh && !cached.updating && !force) {
        reading.current = false;
        setLoading(false);
        setError("");
        return cached.value;
      }
    }
    // A usable snapshot stays interactive during automatic revalidation.
    // Cold reads, manual model lookups and explicit refreshes retain feedback.
    const background =
      !force &&
      model === draftRef.current.model &&
      !!cached?.value.models.length;
    reading.current = true;
    setLoading(!background);
    if (!background) setError("");
    try {
      const result = await readModelCatalog(
        profile,
        model,
        () => api<Catalog>("modelChoices", { id: profile.id, model }),
        force,
      );
      if (!mounted.current || sequence !== request.current) return;
      showCatalog(model, result);
      return result;
    } catch (cause) {
      if (!background && mounted.current && sequence === request.current)
        setError(String(cause));
    } finally {
      if (mounted.current && sequence === request.current) {
        reading.current = false;
        setLoading(false);
      }
    }
  }
  function revalidateIfIdle() {
    if (!reading.current && !working.current) void reload();
  }
  useEffect(() => {
    // Prefetch independently of the popover's visibility.
    void reload(value.model);
  }, [value.model]);
  useEffect(() => {
    if (open) revalidateIfIdle();
  }, [open]);
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === "visible") revalidateIfIdle();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  // Coalesce fast slider changes, but serialize persistence so the last value wins.
  async function apply(next: Selection, model?: ModelChoice): Promise<boolean> {
    draftRef.current = next;
    setDraft(next);
    queued.current = { next, model, commit: change.current };
    setError("");
    if (working.current) return true;
    working.current = true;
    setSaving(true);
    try {
      while (queued.current) {
        const pending = queued.current;
        queued.current = null;
        await pending.commit(pending.next);
        applied.current = pending.next;
        if (mounted.current) setActiveModel(pending.model);
      }
      return true;
    } catch (cause) {
      queued.current = null;
      if (mounted.current) {
        draftRef.current = applied.current;
        setDraft(applied.current);
        setError(String(cause));
        setOpen(true);
      }
      return false;
    } finally {
      working.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  // A save can finish after a refresh. Prefer the refreshed capability list
  // over the model snapshot from the pending save.
  const selected =
    catalog.models.find((model) => model.model === draft.model) ??
    (catalogModel !== draft.model && activeModel?.model === draft.model
      ? activeModel
      : undefined);
  const label =
    selected?.displayName || draft.model || profile.model || uiText("选择模型");
  const {
    efforts,
    effortValues,
    effortValue,
    effortLabel,
    effortIndex,
    speeds,
    speedValue,
    speed,
    summary,
    hasEffort,
    hasSpeed,
    customized,
    incompatible,
  } = modelControls(selected, draft);
  const waitingForPrevious = pending && !working.current;
  const hasCapabilities =
    !!catalog.models.length &&
    (!catalog.refreshOnModelChange || catalogModel === draft.model);
  const triggerSummary =
    hasCapabilities && incompatible ? uiText("参数已变化") : summary;
  const blocked =
    (loading && !hasCapabilities) || disabled || waitingForPrevious;
  const hasControls = (hasEffort || hasSpeed) && !incompatible;
  const currentView = !hasControls
    ? "models"
    : view === "speed" && !hasSpeed
      ? "controls"
      : view;
  const canSearch = catalog.models.length > 8;
  const query = canSearch ? search.trim().toLowerCase() : "";
  const visibleModels = query
    ? catalog.models.filter((model) =>
        `${model.model} ${model.displayName}`.toLowerCase().includes(query),
      )
    : catalog.models;

  useEffect(() => {
    if (
      open &&
      !loading &&
      !saving &&
      !panel.current?.contains(document.activeElement)
    )
      panel.current
        ?.querySelector<HTMLElement>(
          currentView === "models"
            ? ".modelQuickSearch, .modelQuickOption:not(:disabled)"
            : "button:not(:disabled)",
        )
        ?.focus();
  }, [open, currentView, loading, saving]);

  async function chooseModel(model: ModelChoice) {
    if (blocked || working.current) return;
    setView("controls");
    setSearch("");
    if (model.model === draftRef.current.model) return;
    const next = { model: model.model, reasoningEffort: "", serviceTier: "" };
    if (
      (await apply(next, model)) &&
      mounted.current &&
      catalog.refreshOnModelChange
    )
      await reload(model.model);
  }
  function chooseSpeed(value: string) {
    if (!selected || blocked) return;
    void apply(
      editGeneration(draftRef.current, selected, { serviceTier: value }),
      selected,
    );
    setView("controls");
  }
  async function useManual() {
    const modelId = manualId.trim();
    if (!modelId || blocked || working.current) return;
    onPendingChange?.(true);
    try {
      const result = await reload(modelId);
      const choice = result?.models.find((model) => model.model === modelId);
      if (choice && mounted.current) {
        setView("controls");
        setSearch("");
        await apply(
          { model: choice.model, reasoningEffort: "", serviceTier: "" },
          choice,
        );
        setManualId("");
      } else if (result) setError(uiText("模型 ID 无效，请检查后重试。"));
    } finally {
      onPendingChange?.(false);
    }
  }
  const refresh = (
    <button
      type="button"
      className="modelQuickRefresh"
      aria-label={uiText("刷新可用模型")}
      title={uiText("刷新模型和可用档位")}
      disabled={blocked || loading || saving}
      onClick={() => void reload(draftRef.current.model, true)}
    >
      <RefreshCw className={loading ? "modelOptionsSpinning" : ""} />
    </button>
  );
  const resetOptions = (
    <button
      type="button"
      aria-label={uiText("恢复默认设置")}
      disabled={blocked || saving}
      onClick={() => {
        setView("controls");
        void apply(
          { model: draft.model, reasoningEffort: "", serviceTier: "" },
          selected,
        );
      }}
    >
      {uiText("恢复默认")}
    </button>
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="modelOptionsTrigger"
        aria-label={uiText("模型与生成设置")}
        aria-expanded={open}
        data-model={draft.model}
        data-catalog-ready={hasCapabilities}
        title={[label, triggerSummary].filter(Boolean).join(" · ")}
        disabled={disabled || waitingForPrevious}
        onClick={() => {
          setView("controls");
          setSearch("");
          setOpen(!open);
        }}
      >
        <span className="modelOptionsName">{label}</span>
        {triggerSummary && (
          <span className="modelOptionsSummary">{triggerSummary}</span>
        )}
        <ChevronDown />
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            className="modelQuickPopover"
            style={position}
            role="group"
            aria-label={uiText("模型快捷设置")}
            aria-busy={loading}
            data-saving={saving}
          >
            {currentView !== "controls" ? (
              <div className="modelQuickListView">
                <header className="modelQuickListHeader">
                  {hasControls && (
                    <button
                      type="button"
                      aria-label={uiText("返回模型设置")}
                      onClick={() => setView("controls")}
                    >
                      <ArrowLeft />
                    </button>
                  )}
                  <span>
                    {currentView === "models"
                      ? uiText("选择模型")
                      : uiText("生成速度")}
                  </span>
                  {refresh}
                </header>
                {currentView === "models" ? (
                  <>
                    {!loading && incompatible && (
                      <div className="modelQuickConflict" role="status">
                        <span>{uiText("已保存的参数与当前模型不匹配")}</span>
                        {resetOptions}
                      </div>
                    )}
                    {canSearch && (
                      <input
                        className="modelQuickSearch"
                        aria-label={uiText("搜索模型")}
                        placeholder={uiText("搜索模型")}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    )}
                    {query && !visibleModels.length && (
                      <div className="modelQuickStatus" role="status">
                        {uiText("没有匹配的模型")}
                      </div>
                    )}
                    <div className="modelQuickList">
                      {visibleModels.map((model) => (
                        <button
                          key={model.model}
                          type="button"
                          className="modelQuickOption"
                          data-model={model.model}
                          aria-pressed={draft.model === model.model}
                          disabled={blocked || saving}
                          title={model.description}
                          onClick={() => void chooseModel(model)}
                        >
                          <span>{model.displayName || model.model}</span>
                          {draft.model === model.model && <Check />}
                        </button>
                      ))}
                    </div>
                    {catalog.manualModel && (
                      <form
                        className="modelQuickManual"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void useManual();
                        }}
                      >
                        <input
                          aria-label={uiText("自定义模型 ID")}
                          placeholder={uiText("输入模型 ID")}
                          value={manualId}
                          disabled={blocked || saving}
                          onChange={(event) => setManualId(event.target.value)}
                        />
                        <button
                          type="submit"
                          disabled={blocked || saving || !manualId.trim()}
                        >
                          {uiText("使用")}
                        </button>
                      </form>
                    )}
                    {catalog.notice ? (
                      <p className="modelQuickNotice">
                        {feedback(catalog.notice)}
                      </p>
                    ) : !hasControls &&
                      !loading &&
                      !incompatible &&
                      selected ? (
                      <p className="modelQuickNotice">
                        {uiText("当前模型使用服务商默认参数")}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <div className="modelQuickList">
                    {speeds.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className="modelQuickOption"
                        data-tier={option.value}
                        aria-pressed={speedValue === option.value}
                        disabled={blocked}
                        title={option.description}
                        onClick={() => chooseSpeed(option.value)}
                      >
                        <span>{option.label}</span>
                        {speedValue === option.value && <Check />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <>
                <header className="modelQuickHeader">
                  {hasSpeed && (
                    <button
                      type="button"
                      className="modelQuickSpeed"
                      aria-label={uiText("生成速度")}
                      data-value={speedValue}
                      data-values={JSON.stringify(
                        speeds.map((option) => option.value),
                      )}
                      data-active={!!speedValue}
                      aria-pressed={
                        speeds.length === 2 ? !!speedValue : undefined
                      }
                      title={
                        speeds.length === 2
                          ? speedValue
                            ? uiText("{0} · 点击恢复默认速度", speed.label)
                            : uiText(
                                "切换至 {0} · {1}",
                                speeds[1].label,
                                speeds[1].description || uiText("可能增加费用"),
                              )
                          : uiText("{0} · 点击切换速度", speed.label)
                      }
                      disabled={blocked}
                      onClick={() =>
                        speeds.length === 2
                          ? chooseSpeed(
                              speeds.find(
                                (option) => option.value !== speedValue,
                              )!.value,
                            )
                          : setView("speed")
                      }
                    >
                      <Zap />
                    </button>
                  )}
                  <button
                    type="button"
                    className="modelQuickModel"
                    aria-label={uiText("切换模型")}
                    data-model={draft.model}
                    disabled={blocked || saving}
                    onClick={() => setView("models")}
                  >
                    <span className="modelQuickName">{label}</span>
                    {hasEffort && (
                      <span className="modelQuickEffort">{effortLabel}</span>
                    )}
                    <ChevronDown />
                  </button>
                  {refresh}
                </header>
                {hasEffort && (
                  <div className="modelQuickReasoning">
                    <input
                      type="range"
                      className="modelQuickSlider"
                      min={0}
                      max={Math.max(0, effortValues.length - 1)}
                      step={1}
                      value={effortIndex}
                      data-values={JSON.stringify(effortValues)}
                      aria-label={uiText("思考强度")}
                      aria-valuetext={effortLabel}
                      title={
                        efforts.find(
                          (effort) => effort.reasoningEffort === effortValue,
                        )?.description || effortLabel
                      }
                      disabled={blocked}
                      style={
                        {
                          "--progress": `${effortValues.length > 1 ? (effortIndex / (effortValues.length - 1)) * 100 : 0}%`,
                        } as CSSProperties
                      }
                      onChange={(event) =>
                        selected &&
                        void apply(
                          editGeneration(draftRef.current, selected, {
                            reasoningEffort:
                              effortValues[Number(event.target.value)],
                          }),
                          selected,
                        )
                      }
                    />
                    <div className="modelQuickTicks" aria-hidden="true">
                      {effortValues.map((value) => (
                        <span key={value} />
                      ))}
                    </div>
                  </div>
                )}
                {selected?.compatibility && (
                  <div className="modelQuickFooter modelQuickCompatibility">
                    <span
                      title={
                        selected.compatibility.effortSource === "fallback"
                          ? uiText(
                              "网关没有提供思考档位列表。这里显示兼容选项，实际支持情况由网关决定。",
                            )
                          : uiText(
                              "默认不发送额外参数。点击刷新可更新模型和可用档位。",
                            )
                      }
                    >
                      {selected.compatibility.effortSource === "catalog"
                        ? uiText("网关提供的档位")
                        : selected.compatibility.effortSource === "fallback"
                          ? uiText("内置兼容档位")
                          : uiText("兼容参数")}
                      {hasSpeed && uiText(" · Fast 可能额外计费")}
                    </span>
                    {customized && resetOptions}
                  </div>
                )}
              </>
            )}
            {loading && (
              <div className="modelQuickStatus" role="status">
                {hasCapabilities
                  ? uiText("正在更新模型列表…")
                  : uiText("正在读取模型…")}
              </div>
            )}
            {!loading && !catalog.models.length && !error && (
              <div className="modelQuickStatus">
                {uiText("暂未读取到可用模型。")}
              </div>
            )}
            {error && (
              <div className="modelQuickError" role="alert">
                {error}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
