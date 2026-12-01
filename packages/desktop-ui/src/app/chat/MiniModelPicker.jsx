import { currentModelReference } from "@stella/contracts/engine-model-catalog";
import { isPaidBillingPlan, normalizeBillingPlan } from "@stella/contracts/billing-plans";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Lightbulb, SlidersHorizontal } from "@/ui/icons";
import { BrandIcon } from "@/ui/brand-icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { useAuthState } from "@/global/auth/BackendAuthProvider";
import { useBackendValue } from "@/platform/backend/use-backend-view";
import { useStellaModelsSignIn } from "@/global/auth/hooks/use-stella-models-sign-in";
import { saveModelSelection } from "@/global/settings/lib/save-model-selection";
import { openModelPicker } from "@/features/workspace-display/default-tabs";
import { useModelCatalog } from "@/global/settings/hooks/use-model-catalog";
import { getStellaResolvedModelName } from "@/global/settings/lib/model-catalog";
import { buildModelDefaultsMap, buildResolvedModelDefaultsMap, getConfigurableAgents, getLocalModelDefaults, getModelPickerDisplayLabel, normalizeModelOverrides, } from "@/global/settings/lib/model-defaults";
import { buildEngineReasoningPatch, buildRecentModelSelectionPatch, getActiveEngineModelId, isStellaModelId, } from "@/global/settings/lib/engine-model-routing";
import { listReasoningEffortOptions, } from "@/global/settings/lib/reasoning-effort-options";
import { normalizeReasoningEffortLevel } from "@stella/contracts/reasoning-effort";
import { buildRecentModelRows, createKnownModelIdPredicate, readRecentModels, recordRecentModel, } from "@/global/settings/lib/recent-models";
import { modelBlockedAt, planOfModel, useModelDestination, } from "@/features/execution-placement/use-model-destination";
import { enginePlaceBadge } from "@/features/execution-placement/EnginePlace";
import { showToast } from "@/ui/toast";
import { useT } from "@/shared/i18n";
import "./mini-model-picker.css";
const ASSISTANT_AGENT_KEYS = ["orchestrator", "general"];
const NO_EXCLUDED_IDS = new Set();
const getModelBrandKey = (modelId, providersById) => {
    if (modelId.startsWith("claude-code/"))
        return "anthropic";
    if (modelId.startsWith("codex-cli/"))
        return "openai";
    return (providersById.get(modelId) ?? modelId.split("/")[0] ?? "stella");
};
// @reloadable the preferences are a cache of what the host holds
let cachedMiniPickerPreferences = null;
export function MiniModelPicker() {
    const t = useT();
    const { destination } = useModelDestination();
    const { isAuthenticated } = useAuthState();
    const billingStatus = useBackendValue("billing.status", isAuthenticated ? {} : "skip");
    const billingPlan = billingStatus ? normalizeBillingPlan(billingStatus.plan) : null;
    const askToSignInForStella = useStellaModelsSignIn();
    const { allModels, defaults: stellaDefaultModels } = useModelCatalog();
    const [preferences, setPreferencesRaw] = useState(cachedMiniPickerPreferences);
    const [recentIds, setRecentIds] = useState(() => readRecentModels());
    const [open, setOpen] = useState(false);
    const [pending, setPending] = useState(false);
    const setPreferences = useCallback((next) => {
        if (next)
            cachedMiniPickerPreferences = next;
        setPreferencesRaw(next);
    }, []);
    useEffect(() => {
        let cancelled = false;
        const loadPreferences = async () => {
            const next = await window.electronAPI?.system?.getLocalModelPreferences?.();
            if (cancelled || !next)
                return;
            cachedMiniPickerPreferences = next;
            setPreferencesRaw(next);
        };
        void loadPreferences().catch(() => undefined);
        const handlePreferencesChanged = () => {
            void loadPreferences().catch(() => undefined);
        };
        window.addEventListener("stella:local-model-preferences-changed", handlePreferencesChanged);
        return () => {
            cancelled = true;
            window.removeEventListener("stella:local-model-preferences-changed", handlePreferencesChanged);
        };
    }, []);
    useEffect(() => {
        if (open)
            setRecentIds(readRecentModels());
    }, [open]);
    const modelNamesById = useMemo(() => {
        const next = new Map();
        for (const model of allModels) {
            const label = model.provider === "stella"
                ? getStellaResolvedModelName(model)
                : model.name;
            next.set(model.id, label);
            if (model.upstreamModel)
                next.set(model.upstreamModel, label);
        }
        return next;
    }, [allModels]);
    const modelProvidersById = useMemo(() => {
        const next = new Map();
        for (const model of allModels) {
            next.set(model.id, model.provider);
            if (model.upstreamModel)
                next.set(model.upstreamModel, model.provider);
        }
        return next;
    }, [allModels]);
    const modelDefaults = useMemo(() => {
        if (!preferences)
            return undefined;
        return getLocalModelDefaults(preferences.defaultModels, stellaDefaultModels);
    }, [preferences, stellaDefaultModels]);
    const configurableAgentKeys = useMemo(() => getConfigurableAgents(modelDefaults).map((agent) => agent.key), [modelDefaults]);
    const overrides = useMemo(() => {
        if (!preferences)
            return {};
        return normalizeModelOverrides(preferences.modelOverrides);
    }, [preferences]);
    const committedEngine = preferences?.agentRuntimeEngine ?? "default";
    const currentId = getActiveEngineModelId(preferences) ??
        currentModelReference(overrides.orchestrator ?? overrides.general ?? "");
    const defaultModelId = useMemo(() => buildResolvedModelDefaultsMap(modelDefaults).orchestrator ??
        buildModelDefaultsMap(modelDefaults).orchestrator ??
        "", [modelDefaults]);
    const isStellaDefaultModel = (id) => id === "" || id === "stella/default";
    const stellaDefaultLabel = billingPlan && isPaidBillingPlan(billingPlan)
        ? `Terra · ${t("app.chat.miniModelPicker.planSuffix")}`
        : "Ember";
    const isStellaPlanModel = committedEngine === "default" && isStellaDefaultModel(currentId);
    const labelForModel = (id) => isStellaDefaultModel(id) ? stellaDefaultLabel : getModelPickerDisplayLabel(id, modelNamesById);
    const triggerLabel = preferences === null
        ? t("app.chat.miniModelPicker.loading")
        : isStellaPlanModel
            ? stellaDefaultLabel
            : labelForModel(currentId || defaultModelId);
    const reasoningEffortOptions = listReasoningEffortOptions();
    const currentReasoningEffort = normalizeReasoningEffortLevel(committedEngine === "codex_cli"
        ? preferences?.codexReasoningEffort
        : committedEngine === "claude_code_local"
            ? preferences?.claudeCodeReasoningEffort
            : (preferences?.reasoningEfforts?.orchestrator ??
                preferences?.reasoningEfforts?.general));
    const isKnownModelId = useMemo(() => createKnownModelIdPredicate(new Set(allModels.map((model) => model.id))), [allModels]);
    const recentRows = useMemo(() => buildRecentModelRows({
        currentId,
        recentIds,
        excludeIds: NO_EXCLUDED_IDS,
        isKnownModelId,
        limit: 5,
    }), [currentId, isKnownModelId, recentIds]);
    const applyPreferencesPatch = useCallback(async (patch, errorLabel) => {
        if (!preferences || pending)
            return;
        const previous = preferences;
        setPending(true);
        setPreferences({ ...preferences, ...patch });
        try {
            const saved = await window.electronAPI?.system?.setLocalModelPreferences?.(patch);
            if (saved)
                setPreferences(saved);
            window.dispatchEvent(new CustomEvent("stella:local-model-preferences-changed"));
        }
        catch (caught) {
            setPreferences(previous);
            showToast({
                title: t("app.chat.miniModelPicker.updateFailedTitle"),
                description: caught instanceof Error ? caught.message : errorLabel,
                variant: "error",
            });
        }
        finally {
            setPending(false);
        }
    }, [pending, preferences, setPreferences, t]);
    const handleReasoningEffortSelect = useCallback((effort) => {
        if (!preferences)
            return;
        const patch = buildEngineReasoningPatch(preferences, preferences.agentRuntimeEngine, effort, ASSISTANT_AGENT_KEYS);
        void applyPreferencesPatch(patch, t("app.chat.miniModelPicker.reasoningUpdateFailed"));
    }, [applyPreferencesPatch, preferences, t]);
    const handleRecentSelect = useCallback((row) => {
        if (!preferences)
            return;
        setOpen(false);
        if (row.id === currentId || row.unavailable || modelBlockedAt(destination, row.id))
            return;
        const target = { assistant: true, configurableAgentKeys };
        if (isStellaModelId(row.id) && askToSignInForStella(() => void saveModelSelection(row.id, target)))
            return;
        const patch = buildRecentModelSelectionPatch(preferences, row.id, target);
        setRecentIds(recordRecentModel(row.id));
        void applyPreferencesPatch(patch, t("app.chat.miniModelPicker.modelUpdateFailed"));
    }, [applyPreferencesPatch, askToSignInForStella, configurableAgentKeys, currentId, destination, preferences, t]);
    const handleOpenFullPicker = useCallback(() => {
        setOpen(false);
        openModelPicker();
    }, []);
    const triggerBrand = isStellaPlanModel ? "stella" : getModelBrandKey(currentId || defaultModelId, modelProvidersById);
    return (<Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="pill-btn mini-model-picker-trigger" data-active={open || undefined} title={triggerLabel} aria-label={t("app.chat.miniModelPicker.triggerLabel", { model: triggerLabel })}>
          <BrandIcon brand={triggerBrand} size={13} className="mini-model-picker-trigger-brand"/>
          <span className="mini-model-picker-trigger-label">{triggerLabel}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} className="mini-model-picker-popover" aria-label={t("app.chat.miniModelPicker.popoverLabel")}>
        {!isStellaPlanModel ? (<div className="mini-model-picker-reasoning">
          <Lightbulb size={14} strokeWidth={1.75} className="mini-model-picker-reasoning-icon" aria-hidden/>
          <div className="mini-model-picker-reasoning-options" role="radiogroup" aria-label={t("app.chat.miniModelPicker.reasoningEffortLabel")}>
            {reasoningEffortOptions.map((option) => (<button key={option.id} type="button" role="radio" aria-checked={currentReasoningEffort === option.id} data-active={currentReasoningEffort === option.id || undefined} disabled={!preferences || pending} onClick={() => handleReasoningEffortSelect(option.id)}>
                {t(option.labelKey)}
              </button>))}
          </div>
        </div>) : null}
        {recentRows.length > 0 ? (<div className="mini-model-picker-rows" role="listbox" aria-label={t("app.chat.miniModelPicker.modelsLabel")}>
            {recentRows.map((row) => {
                const selected = row.id === currentId;
                const blocked = modelBlockedAt(destination, row.id);
                const plan = planOfModel(row.id);
                const note = blocked === "only-here"
                    ? t("settings.engineAccounts.whereComputer")
                    : blocked
                        ? t("settings.engineAccounts.claude.noteSignedOut", { place: destination.placeStart })
                        : plan
                            ? enginePlaceBadge(t, destination, plan)
                            : undefined;
                return (<button key={row.id} type="button" role="option" aria-selected={selected} aria-disabled={row.unavailable || Boolean(blocked) || undefined} data-selected={selected || undefined} disabled={pending || row.unavailable || Boolean(blocked)} onClick={() => handleRecentSelect(row)}>
                <BrandIcon brand={getModelBrandKey(row.id, modelProvidersById)} size={14} className="mini-model-picker-row-brand"/>
                <span className="mini-model-picker-row-name">
                  {labelForModel(row.id)}
                </span>
                {row.unavailable ? (<span className="mini-model-picker-row-note">
                    {t("app.chat.miniModelPicker.unavailable")}
                  </span>) : note ? (<span className="mini-model-picker-row-note" title={note}>
                    {note}
                  </span>) : null}
              </button>);
            })}
          </div>) : null}
        <div className="mini-model-picker-rows mini-model-picker-rows--more">
          <button type="button" className="mini-model-picker-more" onClick={handleOpenFullPicker}>
            <SlidersHorizontal size={14} strokeWidth={1.75} className="mini-model-picker-row-brand" aria-hidden/>
            <span className="mini-model-picker-row-name">
              {t("app.chat.miniModelPicker.moreModels")}
            </span>
          </button>
        </div>
      </PopoverContent>
    </Popover>);
}
