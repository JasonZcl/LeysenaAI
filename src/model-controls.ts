import type { ModelChoice } from "./model-catalog-cache";

export type Selection = {
  model: string;
  reasoningEffort: string;
  serviceTier: string;
  gatewayOptions?: boolean;
};

// A gateway's possible options are distinct from confirmed catalog options.
// Only a deliberate change to a control enables them for this conversation.
export function editGeneration(
  current: Selection,
  model: ModelChoice,
  patch: Partial<Pick<Selection, "reasoningEffort" | "serviceTier">>,
): Selection {
  const next = { ...current, ...patch };
  next.gatewayOptions =
    !!model.compatibility && !!(next.reasoningEffort || next.serviceTier);
  return next;
}

export function modelControls(
  selected: ModelChoice | undefined,
  draft: Selection,
) {
  const options = selected?.compatibility ?? selected;
  const efforts = options?.supportedReasoningEfforts || [];
  // Keep the provider's order and exact request IDs, including new levels.
  const levels = [
    ...new Set(efforts.map((option) => option.reasoningEffort).filter(Boolean)),
  ];
  // Even if a gateway advertises a default level, omitting the parameter is a
  // separate choice. Keep that position available when there is only one level.
  const defaultEffort = selected?.compatibility
    ? ""
    : options?.defaultReasoningEffort || "";
  const knownDefault = levels.includes(defaultEffort);
  const explicitOnlyLevel =
    levels.length === 1 && levels[0] === draft.reasoningEffort;
  const effortValues = [
    ...((!knownDefault || explicitOnlyLevel) && levels.length ? [""] : []),
    ...levels,
  ];
  const defaultTier = options?.defaultServiceTier || "default";
  const speeds = [
    { value: "", label: "Default", description: "使用默认速度" },
    ...(options?.serviceTiers || [])
      .filter((tier) => tier.id !== defaultTier)
      .map((tier) => ({
        value: tier.id,
        label: tier.label || tier.id,
        description: tier.description || "",
      })),
  ];
  const customized = !!(draft.reasoningEffort || draft.serviceTier);
  const incompatible =
    customized &&
    (!!selected?.compatibility !== !!draft.gatewayOptions ||
      (!!draft.reasoningEffort &&
        !effortValues.includes(draft.reasoningEffort)) ||
      (!!draft.serviceTier &&
        draft.serviceTier !== options?.defaultServiceTier &&
        !options?.serviceTiers.some((tier) => tier.id === draft.serviceTier)));
  const effortValue = incompatible
    ? ""
    : draft.reasoningEffort || (knownDefault ? defaultEffort : "");
  const speedValue =
    incompatible || draft.serviceTier === defaultTier ? "" : draft.serviceTier;
  const speed =
    speeds.find((option) => option.value === speedValue) || speeds[0];
  const hasEffort = effortValues.length > 1;
  const hasSpeed = speeds.length > 1;
  const summary = [
    hasSpeed && speedValue && speed.label,
    hasEffort && effortValue,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    efforts,
    effortValues,
    effortValue,
    effortLabel: effortValue || "Default",
    effortIndex: Math.max(0, effortValues.indexOf(effortValue)),
    speeds,
    speedValue,
    speed,
    hasSpeed,
    hasEffort,
    summary,
    customized,
    incompatible,
  };
}
