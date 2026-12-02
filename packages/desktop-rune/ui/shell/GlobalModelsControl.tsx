import { useEffect, useMemo, useState } from "react";
import { isPaidBillingPlan, normalizeBillingPlan } from "@stella/contracts/billing-plans";
import { currentModelReference } from "@stella/contracts/engine-model-catalog";
import { openModelPicker } from "@/features/workspace-display/default-tabs";
import { OPEN_MODEL_PICKER_EVENT } from "@/global/billing/byok-action";
import { engineOverlay, useEngineOverlayFocus, useEngineOverlayOpen } from "@/shell/display/engine-overlay-store";
import { composerModelPin, useComposerModelPinned } from "@/features/chat/composer-model-pin-store";
import { preloadModelsPicker } from "@/shell/topbar/nav-surface-preloads";
import { useAuthState } from "@/global/auth/BackendAuthProvider";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { useBackendValue } from "@/platform/backend/use-backend-view";
import { useModelCatalog } from "@/global/settings/hooks/use-model-catalog";
import { getStellaResolvedModelName } from "@/global/settings/lib/model-catalog";
import {
  buildModelDefaultsMap,
  buildResolvedModelDefaultsMap,
  getLocalModelDefaults,
  getModelPickerDisplayLabel,
  normalizeModelOverrides,
} from "@/global/settings/lib/model-defaults";
import { getActiveEngineModelId } from "@/global/settings/lib/engine-model-routing";
import { useModelDestination } from "@/features/execution-placement/use-model-destination";
import { getDeviceIdOrNull } from "@/platform/desktop/device";
import { useUiState } from "@/context/ui-state";
import { useT } from "@/shared/i18n";
import { Icons, Switch, type IconData } from "../kit";
import { fontSize, look, useTokens } from "../theme";
import { lazyScreen, useLazyReady } from "../kit/lazy";
import { GroupIcon, Panel, TopbarButton } from "./topbar/chrome";
import { useViewport } from "../kit/viewport";
import { useChatComputer } from "../global/devices/use-devices";
import { followModelChat, modelPreferences } from "../settings/model-preferences";

const AgentModelPicker = lazyScreen(
  () => import("../global/settings/AgentModelPicker"),
  (module) => module.AgentModelPicker,
);

type LocalModelPreferences = NonNullable<
  Awaited<ReturnType<NonNullable<NonNullable<NonNullable<typeof window.desktop>["system"]>["getLocalModelPreferences"]>>>
>;

/** Pure monochrome cutout Stella silhouette derived from Icons.mark.stella (works on both light & dark glass). */
const MONOCHROME_STELLA_ICON: IconData = (() => {
  const paths = [...Icons.mark.stella.body.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
  // paths[0] is the outer body (paths[1] is duplicate core gradient), paths[2] & paths[3] are the two eyes.
  const combined = paths.length >= 4 ? `${paths[0]} ${paths[2]} ${paths[3]}` : paths[0] ?? "";
  return {
    name: "topbar/stella-mono",
    view: Icons.mark.stella.view,
    body: `<g transform="translate(7.4 7.48)"><path fill="currentColor" fill-rule="evenodd" d="${combined}"/></g>`,
  };
})();

const BRAND_KEY_ALIASES: Record<string, string> = {
  claude: "anthropic",
  "claude-code": "anthropic",
  codex: "openai",
  "codex-cli": "openai",
  chatgpt: "openai",
  antigravity: "gemini",
  google: "gemini",
  zhipu: "zai",
  grok: "xai",
  "github-copilot": "githubcopilot",
};

function monochromeProviderIcon(brand: string): IconData {
  if (brand === "stella") return MONOCHROME_STELLA_ICON;
  const key = BRAND_KEY_ALIASES[brand] ?? brand;
  const brands = Icons.brand as Record<string, IconData>;
  return brands[key] ?? MONOCHROME_STELLA_ICON;
}

function getModelBrandKey(modelId: string, providersById: Map<string, string>): string {
  if (!modelId || modelId === "stella/default" || modelId.startsWith("stella/")) return "stella";
  if (modelId.startsWith("claude-code/")) return "anthropic";
  if (modelId.startsWith("codex-cli/") || modelId.startsWith("codex/")) return "openai";
  if (modelId.startsWith("antigravity/")) return "gemini";
  return providersById.get(modelId) ?? modelId.split("/")[0] ?? "stella";
}

function shortenModelName(raw: string): string {
  const s = raw.trim();
  if (!s) return "Ember";
  // Compact well-known prefixes so the merged top-right pill reads cleanly like "Ember · omarchy".
  return s
    .replace(/^Muse\s+/i, "")
    .replace(/^Claude\s+/i, "")
    .replace(/\s*·\s*Plan$/i, "");
}

function cleanDeviceName(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\.local$/iu, "");
}

let cachedTopbarPreferences: LocalModelPreferences | null = null;

/**
 * Top-bar Models + Device trigger inside the merged top-right Liquid Glass pill:
 * monochrome provider logo + model name + muted device name (e.g. `Ember · omarchy`).
 */
export function GlobalModelsControl({ visible = true }: { visible?: boolean; placement?: "footer" | "topbar" }) {
  const t = useTokens();
  const tr = useT();
  const open = useEngineOverlayOpen();
  const modelPinned = useComposerModelPinned();
  const focus = useEngineOverlayFocus();
  const ready = useLazyReady(open && visible, AgentModelPicker);
  const narrow = useViewport((w) => w <= 760);
  const panelW = useViewport((w) => Math.min(380, w * 0.92), open);
  const panelH = useViewport((_, h) => Math.min(560, h * 0.72), open);
  const conversationId = useUiState().state.conversationId;
  const computer = useChatComputer(conversationId);
  const computerId = computer?.id ?? null;
  const computerName = computer?.name ?? "";

  const { isAuthenticated } = useAuthState();
  const { hasConnectedAccount } = useAuthSessionState();
  const billingStatus = useBackendValue("billing.status", isAuthenticated ? {} : "skip");
  const billingPlan = billingStatus ? normalizeBillingPlan(billingStatus.plan) : null;
  const devicesList = useBackendValue("devices.list", hasConnectedAccount ? {} : "skip");
  const { destination } = useModelDestination();
  const { allModels, defaults: stellaDefaultModels } = useModelCatalog();
  const [preferences, setPreferences] = useState<LocalModelPreferences | null>(cachedTopbarPreferences);
  const [thisDeviceId, setThisDeviceId] = useState<string | null>(null);

  useEffect(() => {
    followModelChat(computerId ? conversationId : null, computerName);
  }, [conversationId, computerId, computerName]);

  useEffect(() => {
    let live = true;
    void getDeviceIdOrNull().then((id) => {
      if (live) setThisDeviceId(id);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const next = await modelPreferences.get();
      if (!live || (!next && !modelPreferences.remote())) return;
      if (next) cachedTopbarPreferences = next;
      setPreferences(next);
    };
    void load().catch(() => undefined);
    const onChanged = () => void load().catch(() => undefined);
    window.addEventListener("stella:local-model-preferences-changed", onChanged);
    return () => {
      live = false;
      window.removeEventListener("stella:local-model-preferences-changed", onChanged);
    };
  }, [conversationId, computerId]);

  useEffect(() => {
    if (visible && open) preloadModelsPicker();
  }, [open, visible]);

  useEffect(() => {
    const handleOpenModelPicker = (event: Event) => {
      const provider = event instanceof CustomEvent ? (event.detail as { provider?: unknown } | null)?.provider : undefined;
      if (typeof provider === "string" && provider) engineOverlay.openAt(provider);
      else openModelPicker();
    };
    window.addEventListener(OPEN_MODEL_PICKER_EVENT, handleOpenModelPicker);
    return () => window.removeEventListener(OPEN_MODEL_PICKER_EVENT, handleOpenModelPicker);
  }, []);

  const modelNamesById = useMemo(() => {
    const next = new Map<string, string>();
    for (const model of allModels) {
      const label = model.provider === "stella" ? getStellaResolvedModelName(model) : model.name;
      next.set(model.id, label);
      if (model.upstreamModel) next.set(model.upstreamModel, label);
    }
    return next;
  }, [allModels]);

  const modelProvidersById = useMemo(() => {
    const next = new Map<string, string>();
    for (const model of allModels) {
      next.set(model.id, model.provider);
      if (model.upstreamModel) next.set(model.upstreamModel, model.provider);
    }
    return next;
  }, [allModels]);

  const modelDefaults = useMemo(
    () => (preferences ? getLocalModelDefaults(preferences.defaultModels, stellaDefaultModels) : undefined),
    [preferences, stellaDefaultModels],
  );
  const overrides = useMemo(
    () => (preferences ? normalizeModelOverrides(preferences.modelOverrides) : {}),
    [preferences],
  ) as Record<string, string | undefined>;
  const committedEngine = preferences?.agentRuntimeEngine ?? "default";
  const currentId = getActiveEngineModelId(preferences) ?? currentModelReference(overrides.orchestrator ?? overrides.general ?? "");
  const defaultModelId = useMemo(
    () => buildResolvedModelDefaultsMap(modelDefaults).orchestrator ?? buildModelDefaultsMap(modelDefaults).orchestrator ?? "",
    [modelDefaults],
  );
  const isStellaDefaultModel = (id: string) => id === "" || id === "stella/default";
  const stellaDefaultLabel = billingPlan && isPaidBillingPlan(billingPlan) ? "Terra" : "Ember";
  const isStellaPlanModel = committedEngine === "default" && isStellaDefaultModel(currentId);
  const resolvedId = currentId || defaultModelId;
  const rawModelLabel =
    preferences === null
      ? stellaDefaultLabel
      : isStellaPlanModel
        ? stellaDefaultLabel
        : isStellaDefaultModel(resolvedId)
          ? stellaDefaultLabel
          : getModelPickerDisplayLabel(resolvedId, modelNamesById);
  const modelLabel = shortenModelName(rawModelLabel);
  const brandKey = isStellaPlanModel ? "stella" : getModelBrandKey(resolvedId, modelProvidersById);
  const providerIcon = monochromeProviderIcon(brandKey);

  const localDeviceLabel = useMemo(() => {
    if (thisDeviceId && devicesList?.devices) {
      const match = devicesList.devices.find((d) => d.deviceId === thisDeviceId);
      const cleaned = cleanDeviceName(match?.label);
      if (cleaned) return cleaned;
    }
    if (computerName) return cleanDeviceName(computerName);
    return "This computer";
  }, [computerName, devicesList, thisDeviceId]);

  const deviceLabel =
    destination.kind === "cloud"
      ? "Cloud"
      : destination.kind === "device"
        ? cleanDeviceName(destination.place) || "Computer"
        : localDeviceLabel;

  if (!visible) return null;

  const fullTitle = deviceLabel ? `${modelLabel} · ${deviceLabel}` : modelLabel;

  return (
    <>
      <TopbarButton
        id="work-models-button"
        label={fullTitle}
        title={narrow ? fullTitle : undefined}
        icon={narrow}
        active={open}
        onPress={() => engineOverlay.setOpen(!open)}
        onHover={(inside) => inside && preloadModelsPicker()}
      >
        {(color) => (
          <>
            <GroupIcon icon={providerIcon} size={14} color={color} hoverColor={t.c.textStrong} />
            {narrow ? null : (
              <row align="center" gap={5} minW={0} shrink inert>
                <text {...look(fontSize.sm, 500, { lh: 1 })} nowrap truncate maxW={130} color={color} hoverColor={t.c.textStrong}>
                  {modelLabel}
                </text>
                {deviceLabel ? (
                  <>
                    <text {...look(fontSize.sm, 400, { lh: 1 })} nowrap color={t.c.textWeaker}>
                      ·
                    </text>
                    <text {...look(fontSize.sm, 400, { lh: 1 })} nowrap truncate maxW={110} color={t.c.textWeak} hoverColor={t.c.textBase}>
                      {deviceLabel}
                    </text>
                  </>
                ) : null}
              </row>
            )}
          </>
        )}
      </TopbarButton>
      <Panel id="models-popover" anchor="work-models-button" open={open && ready} onClose={() => engineOverlay.setOpen(false)} w={panelW} h={panelH} label={tr("shell.models.title")}>
        <col grow={1} minH={0} pad={12}>
          <col grow={1} minH={0} minW={0} clip={0}>
            <AgentModelPicker active={open} focusSection={focus} />
          </col>
          <row pt={8} gap={8} align="center" justify="end">
            <text {...look(fontSize.sm, 400, { lh: 1.67 })} color={t.c.textWeak} onPress={() => composerModelPin.toggle()}>
              {tr("shell.models.showInComposer")}
            </text>
            <Switch id="work-models-pin-switch" label={tr("shell.models.showInComposer")} hideLabel checked={modelPinned} onCheckedChange={() => composerModelPin.toggle()} />
          </row>
        </col>
      </Panel>
    </>
  );
}
