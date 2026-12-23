import {
  useEffect,
  useLayoutEffect,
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
import "./model-options.css";

export type Selection = {
  model: string;
  reasoningEffort: string;
  serviceTier: string;
};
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
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"controls" | "models" | "speed">("controls");
  const initial = peekModelCatalog(profile, value.model)?.value;
  const [catalog, setCatalog] = useState<Catalog>(initial || { models: [] });
  const [catalogModel, setCatalogModel] = useState(value.model);
  const [activeModel, setActiveModel] = useState<ModelChoice | undefined>(
    initial?.models.find((item) => item.model === value.model),
  );
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value),
    applied = useRef(value);
  const [loading, setLoading] = useState(false),
    [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState(""),
    [manualId, setManualId] = useState("");
  const [position, setPosition] = useState<CSSProperties>({
    visibility: "hidden",
  });
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const mounted = useRef(true),
    request = useRef(0),
    working = useRef(false);
  const queued = useRef<{
    next: Selection;
    model: ModelChoice;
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
  }, [value.model, value.reasoningEffort, value.serviceTier]);

  async function reload(model = draftRef.current.model, force = false) {
    const sequence = ++request.current;
    const cached = peekModelCatalog(profile, model);
    if (cached) {
      setCatalog(cached.value);
      setCatalogModel(model);
      if (model === draftRef.current.model)
        setActiveModel(
          cached.value.models.find((item) => item.model === model),
        );
      if (cached.fresh && !cached.updating && !force) {
        setLoading(false);
        setError("");
        return cached.value;
      }
    }
    setLoading(true);
    setError("");
    try {
      const result = await readModelCatalog(
        profile,
        model,
        () => api<Catalog>("modelChoices", { id: profile.id, model }),
        force,
      );
      if (!mounted.current || sequence !== request.current) return;
      setCatalog(result);
      setCatalogModel(model);
      if (model === draftRef.current.model)
        setActiveModel(result.models.find((item) => item.model === model));
      return result;
    } catch (cause) {
      if (mounted.current && sequence === request.current)
        setError(String(cause));
    } finally {
      if (mounted.current && sequence === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    // Warm the current connection before the user opens its controls. The shared
    // cache survives switching chats, and in-flight reads are joined on open.
    void reload(value.model);
  }, [value.model]);
  useEffect(() => {
    if (open) void reload();
  }, [open]);
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === "visible") void reload();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  // Coalesce fast slider changes, but serialize persistence so the last value wins.
  async function apply(next: Selection, model: ModelChoice): Promise<boolean> {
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

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (
        !panel.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return;
    const place = () => {
      if (!panel.current || !trigger.current) return;
      const anchor = trigger.current.getBoundingClientRect();
      const width = Math.min(296, window.innerWidth - 16);
      const height = panel.current.offsetHeight;
      const left = Math.max(
        8,
        Math.min(anchor.right - width, window.innerWidth - width - 8),
      );
      const top = Math.max(
        8,
        Math.min(
          anchor.top >= height + 16
            ? anchor.top - height - 8
            : anchor.bottom + 8,
          window.innerHeight - height - 8,
        ),
      );
      setPosition((previous) =>
        previous.left === left &&
        previous.top === top &&
        previous.width === width
          ? previous
          : { left, top, width },
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel.current);
    observer.observe(trigger.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useEffect(() => {
    if (open && !loading && !panel.current?.contains(document.activeElement))
      panel.current
        ?.querySelector<HTMLElement>(
          view === "models"
            ? ".modelQuickSearch, .modelQuickOption"
            : "button:not(:disabled)",
        )
        ?.focus();
  }, [open, view, loading]);

  const selected =
    activeModel?.model === draft.model
      ? activeModel
      : catalog.models.find((model) => model.model === draft.model);
  const label =
    selected?.displayName || draft.model || profile.model || "选择模型";
  const efforts = selected?.supportedReasoningEfforts || [];
  const knownDefault = efforts.some(
    (option) => option.reasoningEffort === selected?.defaultReasoningEffort,
  );
  const effortValues = [
    ...(!knownDefault && efforts.length ? [""] : []),
    ...efforts.map((option) => option.reasoningEffort),
  ];
  const effortValue =
    draft.reasoningEffort ||
    (knownDefault ? selected?.defaultReasoningEffort : "") ||
    "";
  const effortLabel = effortValue || "Default";
  const effortIndex = Math.max(0, effortValues.indexOf(effortValue));
  const defaultTier = selected?.defaultServiceTier || "default";
  const speeds = [
    { value: "", label: "Default", description: "使用默认速度" },
    ...(selected?.serviceTiers || [])
      .filter((tier) => tier.id !== defaultTier)
      .map((tier) => ({
        value: tier.id,
        label: tier.label || tier.id,
        description: tier.description || "",
      })),
  ];
  const speedValue = draft.serviceTier === defaultTier ? "" : draft.serviceTier;
  const speed =
    speeds.find((option) => option.value === speedValue) || speeds[0];
  const summary = [
    selected?.serviceTiers.length ? speed.label : "",
    efforts.length ? effortLabel : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const waitingForPrevious = pending && !working.current;
  const hasCapabilities =
    !!catalog.models.length &&
    (!catalog.refreshOnModelChange || catalogModel === draft.model);
  const blocked =
    (loading && !hasCapabilities) || disabled || waitingForPrevious;

  async function chooseModel(model: ModelChoice) {
    if (blocked || working.current) return;
    setView("controls");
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
    void apply({ ...draftRef.current, serviceTier: value }, selected);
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
        await apply(
          { model: choice.model, reasoningEffort: "", serviceTier: "" },
          choice,
        );
        setManualId("");
      } else if (result) setError("模型 ID 无效，请检查后重试。");
    } finally {
      onPendingChange?.(false);
    }
  }
  const refresh = (
    <button
      type="button"
      className="modelQuickRefresh"
      aria-label="刷新可用模型"
      title="刷新模型列表"
      disabled={blocked || loading || saving}
      onClick={() => void reload(draftRef.current.model, true)}
    >
      <RefreshCw className={loading ? "modelOptionsSpinning" : ""} />
    </button>
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="modelOptionsTrigger"
        aria-label="模型与生成设置"
        aria-expanded={open}
        data-model={draft.model}
        data-catalog-ready={hasCapabilities}
        title={[label, summary].filter(Boolean).join(" · ")}
        disabled={disabled || waitingForPrevious}
        onClick={() => {
          setView("controls");
          setSearch("");
          setOpen(!open);
        }}
      >
        <span className="modelOptionsName">{label}</span>
        {summary && <span className="modelOptionsSummary">{summary}</span>}
        <ChevronDown />
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            className="modelQuickPopover"
            style={position}
            role="group"
            aria-label="模型快捷设置"
            aria-busy={loading}
            data-saving={saving}
          >
            {view !== "controls" ? (
              <div className="modelQuickListView">
                <header className="modelQuickListHeader">
                  <button
                    type="button"
                    aria-label="返回模型设置"
                    onClick={() => setView("controls")}
                  >
                    <ArrowLeft />
                  </button>
                  <span>{view === "models" ? "选择模型" : "生成速度"}</span>
                  {refresh}
                </header>
                {view === "models" ? (
                  <>
                    {catalog.models.length > 8 && (
                      <input
                        className="modelQuickSearch"
                        aria-label="搜索模型"
                        placeholder="搜索模型"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    )}
                    <div className="modelQuickList">
                      {catalog.models
                        .filter((model) =>
                          `${model.model} ${model.displayName}`
                            .toLowerCase()
                            .includes(search.toLowerCase()),
                        )
                        .map((model) => (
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
                          aria-label="自定义模型 ID"
                          placeholder="输入模型 ID"
                          value={manualId}
                          disabled={blocked || saving}
                          onChange={(event) => setManualId(event.target.value)}
                        />
                        <button
                          type="submit"
                          disabled={blocked || saving || !manualId.trim()}
                        >
                          使用
                        </button>
                      </form>
                    )}
                    {catalog.notice && (
                      <p className="modelQuickNotice">{catalog.notice}</p>
                    )}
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
                  {!!selected?.serviceTiers.length && (
                    <button
                      type="button"
                      className="modelQuickSpeed"
                      aria-label="生成速度"
                      data-value={speedValue}
                      data-values={JSON.stringify(
                        speeds.map((option) => option.value),
                      )}
                      data-active={!!speedValue}
                      title={`${speed.label} · 点击切换速度`}
                      disabled={blocked || speeds.length < 2}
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
                    aria-label="切换模型"
                    data-model={draft.model}
                    disabled={blocked || saving}
                    onClick={() => setView("models")}
                  >
                    <span className="modelQuickName">{label}</span>
                    {!!efforts.length && (
                      <span className="modelQuickEffort">{effortLabel}</span>
                    )}
                    <ChevronDown />
                  </button>
                </header>
                {!!efforts.length && (
                  <div className="modelQuickReasoning">
                    <input
                      type="range"
                      className="modelQuickSlider"
                      min={0}
                      max={Math.max(0, effortValues.length - 1)}
                      step={1}
                      value={effortIndex}
                      data-values={JSON.stringify(effortValues)}
                      aria-label="思考强度"
                      aria-valuetext={effortLabel}
                      title={
                        efforts.find(
                          (effort) => effort.reasoningEffort === effortValue,
                        )?.description || effortLabel
                      }
                      disabled={blocked || effortValues.length < 2}
                      style={
                        {
                          "--progress": `${effortValues.length > 1 ? (effortIndex / (effortValues.length - 1)) * 100 : 0}%`,
                        } as CSSProperties
                      }
                      onChange={(event) =>
                        selected &&
                        void apply(
                          {
                            ...draftRef.current,
                            reasoningEffort:
                              effortValues[Number(event.target.value)],
                          },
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
                <div className="modelQuickFooter">
                  {!!draft.reasoningEffort && !!efforts.length && (
                    <button
                      type="button"
                      aria-label="恢复默认思考强度"
                      disabled={blocked}
                      onClick={() =>
                        selected &&
                        void apply(
                          { ...draftRef.current, reasoningEffort: "" },
                          selected,
                        )
                      }
                    >
                      Default
                    </button>
                  )}
                  {refresh}
                </div>
              </>
            )}
            {loading && (
              <div className="modelQuickStatus" role="status">
                {hasCapabilities ? "正在更新模型列表…" : "正在读取模型…"}
              </div>
            )}
            {!loading && !catalog.models.length && !error && (
              <div className="modelQuickStatus">暂未读取到可用模型。</div>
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
