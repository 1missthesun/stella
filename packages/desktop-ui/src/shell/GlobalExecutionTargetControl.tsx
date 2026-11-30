import { useChatStorageMode } from "@/features/chat/services/chat-storage-preference";
import { useEffect, useMemo, useState } from "react";
import type { DeviceDestination } from "@stella/contracts/turn-plane/placement";
import { useExecutionDeviceList } from "@/features/cloud/use-execution-device-list";
import { backendUrl } from "@/platform/backend/backend-client";
import { useCloudConversationSession } from "@/global/auth/hooks/use-cloud-conversation-session";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import {
  AUTOMATIC_EXECUTION_TARGET,
  executionTargetStore,
  useExecutionTarget,
  type DesktopExecutionTarget,
} from "@/features/execution-placement/execution-target-store";
import {
  executionDeviceBlocker,
  isExecutionDeviceSelectable,
  type DeviceExecutionBlocker,
} from "@/features/execution-placement/device-remote-execution";
import { openConnectDialog } from "@/global/integrations/connect-action";
import { getDeviceIdOrNull } from "@/platform/electron/device";
import {
  Popover,
  PopoverBody,
  PopoverContent,
  PopoverTrigger,
} from "@/ui/popover";
import { Check, Globe, Monitor } from "@/ui/icons";
import { platformCapabilities } from "@/platform/capabilities";
import { SIGN_IN_TOAST_ACTION } from "@/shared/lib/auth-cta";
import { useUiState } from "@/context/ui-state";
import { showToast } from "@/ui/toast";
import {
  chosenBrainPlace,
  conversationBrainAvailable,
  useConversationBrain,
} from "@/features/execution-placement/conversation-brain";
import {
  brainRecordTarget,
  useCloudConversationBrain,
} from "@/features/execution-placement/cloud-conversation-brain";

const BLOCKER_LABELS: Record<DeviceExecutionBlocker, string> = {
  offline: "Offline",
  notEnabled: "Not enabled",
  asking: "Waiting for approval",
  declined: "Declined",
  notReady: "Not ready",
};

const TRIGGER_LABEL = "Where Stella works";

const moveErrorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']*': (?:\w*Error: )?/u,
    "",
  );

export function GlobalExecutionTargetControl() {
  const isPrivate = useChatStorageMode() === "local";
  const { isCloudConversationReady: authCloudReady } = useCloudConversationSession();
  const isCloudConversationReady = !isPrivate && authCloudReady;
  const { hasConnectedAccount } = useAuthSessionState();
  const [open, setOpen] = useState(false);
  const [currentDeviceId, setCurrentDeviceId] = useState<string | null>(null);
  const storedTarget = useExecutionTarget();
  const movesBrain = conversationBrainAvailable();
  const { state: uiState } = useUiState();
  const brainConversationId =
    movesBrain && isCloudConversationReady && hasConnectedAccount
      ? uiState.conversationId
      : null;
  const { brain, moving, move } = useConversationBrain(brainConversationId);
  const brainTarget: DesktopExecutionTarget =
    !brain || brain.here ? AUTOMATIC_EXECUTION_TARGET : brain.target;
  const httpOrigin =
    isCloudConversationReady && hasConnectedAccount && backendUrl
      ? backendUrl
      : null;
  // Without the desktop runtime (phone, web) the chat's place is read and moved in the cloud,
  // so what was picked on any device shows and is used here too.
  const cloudBrainConversationId =
    !movesBrain && httpOrigin ? uiState.conversationId : null;
  const cloudBrain = useCloudConversationBrain(cloudBrainConversationId, httpOrigin);
  const cloudBrainTarget =
    cloudBrainConversationId && cloudBrain.record !== undefined
      ? brainRecordTarget(cloudBrain.record)
      : storedTarget;
  const running = !hasConnectedAccount
    ? AUTOMATIC_EXECUTION_TARGET
    : movesBrain
      ? brainTarget
      : cloudBrainTarget;
  const [destinations, setDestinations] = useState<
    DeviceDestination[] | undefined
  >(undefined);

  useExecutionDeviceList({
    httpOrigin:
      open && isCloudConversationReady && hasConnectedAccount
        ? httpOrigin
        : null,
    onDevices: (devices) => setDestinations(devices),
  });

  useEffect(() => {
    void getDeviceIdOrNull().then(setCurrentDeviceId, () =>
      setCurrentDeviceId(null),
    );
  }, []);

  const { chosen, awayNote } =
    hasConnectedAccount && movesBrain
      ? chosenBrainPlace(
          brain,
          currentDeviceId,
          (deviceId) =>
            destinations?.find((device) => device.deviceId === deviceId)?.label,
        )
      : { chosen: running, awayNote: undefined };
  const target: DesktopExecutionTarget = chosen;
  const isAway = awayNote !== undefined;

  const otherDevices = useMemo(
    () =>
      (destinations ?? []).filter(
        (device) =>
          device.deviceId !== currentDeviceId &&
          (device.online ||
            (target.mode === "device" && target.deviceId === device.deviceId)),
      ),
    [currentDeviceId, destinations, target],
  );
  const hasDeviceToEnable = otherDevices.some(
    (device) => !device.remoteExecutionEnabled,
  );

  const TriggerIcon = running.mode === "cloud" ? Globe : Monitor;

  const choose = (next: DesktopExecutionTarget) => {
    setOpen(false);
    if (!movesBrain) {
      if (!cloudBrainConversationId) {
        executionTargetStore.set(next);
        return;
      }
      const label =
        next.mode === "device"
          ? destinations?.find((device) => device.deviceId === next.deviceId)
              ?.label
          : undefined;
      void cloudBrain.move(next, label).catch((error: unknown) => {
        showToast({
          title: "Stella couldn't move",
          description: moveErrorMessage(error),
          variant: "error",
        });
      });
      return;
    }
    if (!brainConversationId) return;
    void move(next).catch((error: unknown) => {
      showToast({
        title: "Stella couldn't move",
        description: moveErrorMessage(error),
        variant: "error",
      });
    });
  };

  if (isPrivate) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="shell-topbar-icon-btn execution-target-button"
          data-active={open || undefined}
          aria-busy={moving || cloudBrain.moving || undefined}
          aria-label={TRIGGER_LABEL}
          title={awayNote ?? TRIGGER_LABEL}
          aria-pressed={open}
        >
          <TriggerIcon size={18} strokeWidth={1.5} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="execution-target-popover"
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={8}
      >
        <PopoverBody className="execution-target-list">
          <button
            type="button"
            className="execution-target-option"
            onClick={() => choose({ mode: "automatic" })}
          >
            {platformCapabilities.website ? (
              <Globe size={16} />
            ) : (
              <Monitor size={16} />
            )}
            <span>{platformCapabilities.automaticExecutionLabel}</span>
            {target.mode === "automatic" ? <Check size={15} /> : null}
          </button>
          <button
            type="button"
            className="execution-target-option"
            onClick={() => {
              if (hasConnectedAccount) {
                choose({ mode: "cloud" });
                return;
              }
              setOpen(false);
              SIGN_IN_TOAST_ACTION.onClick();
            }}
          >
            <Globe size={16} />
            <span>Cloud</span>
            {!hasConnectedAccount ? (
              <small>Sign in</small>
            ) : target.mode === "cloud" ? (
              <Check size={15} />
            ) : null}
          </button>
          {otherDevices.map((device) => {
            const blocker = executionDeviceBlocker(device);
            const selectable = isExecutionDeviceSelectable(device);
            const isChosen =
              target.mode === "device" && target.deviceId === device.deviceId;
            return (
              <button
                key={device.deviceId}
                type="button"
                className="execution-target-option"
                disabled={!selectable}
                onClick={() =>
                  choose({ mode: "device", deviceId: device.deviceId })
                }
              >
                <Monitor size={16} />
                <span>{device.label ?? "Computer"}</span>
                {isChosen && isAway ? (
                  <Check size={15} />
                ) : blocker ? (
                  <small>{BLOCKER_LABELS[blocker]}</small>
                ) : isChosen ? (
                  <Check size={15} />
                ) : null}
              </button>
            );
          })}
          {hasConnectedAccount && hasDeviceToEnable ? (
            <button
              type="button"
              className="execution-target-option"
              onClick={() => {
                setOpen(false);
                openConnectDialog();
              }}
            >
              <Monitor size={16} />
              <span>Enable a computer…</span>
            </button>
          ) : null}
          {awayNote ? (
            <p className="execution-target-note" role="status">
              {awayNote}
            </p>
          ) : null}
        </PopoverBody>
      </PopoverContent>
    </Popover>
  );
}
