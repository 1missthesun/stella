import { uiState } from "@/platform/ui-state";
import { useSyncExternalStore } from "react";
import { isRemoteConversation } from "@stella/contracts/remote-conversations";

const KEY = "stella:chat-storage-mode";
const EVENT = "stella:chat-storage-changed";
const SIGNED_OUT_KEY = "stella:chat-storage-signed-out";
const MEMORY_KEPT_LOCAL_KEY = "stella:memory-kept-local";
export const isPrivateConversationId = (id: string | null | undefined) =>
  Boolean(id?.startsWith("local_"));
export const getChatStorageMode = (): "cloud" | "local" =>
  typeof window !== "undefined" &&
  window.electronAPI?.localChat &&
  uiState.getItem(KEY) === "local"
    ? "local"
    : "cloud";
const subscribe = (listener: () => void) => {
  window.addEventListener(EVENT, listener);
  const stopExternal = uiState.onExternalChange(listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    stopExternal();
  };
};
export const useChatStorageMode = () =>
  useSyncExternalStore(subscribe, getChatStorageMode, () => "cloud" as const);
export const setChatStorageMode = async (mode: "cloud" | "local") => {
  await window.electronAPI?.system.setCloudSyncEnabled({
    enabled: mode === "cloud",
  });
  uiState.setItem(KEY, mode);
  if (mode === "cloud") uiState.removeItem(MEMORY_KEPT_LOCAL_KEY);
  window.dispatchEvent(new Event(EVENT));
};
export const createPrivateConversation = async () => {
  const id = `local_${crypto.randomUUID()}`;
  await window.electronAPI!.localChat.setActiveConversationId({
    conversationId: id,
  });
  return id;
};
export const selectPrivateConversation = async (requested: string | null) => {
  // Another computer's chat stays its own: opening one needs (and changes) nothing on this device.
  if (requested && isPrivateConversationId(requested) && isRemoteConversation(requested)) return requested;
  const cached =
    await window.electronAPI!.localChat.getOrCreateDefaultConversationId();
  const id = isPrivateConversationId(requested)
    ? requested
    : isPrivateConversationId(cached) && !isRemoteConversation(cached)
      ? cached
      : null;
  if (!id) return createPrivateConversation();
  // Another computer's chat stays its own: opening one leaves this device's chat as it is.
  if (isRemoteConversation(id)) return id;
  await window.electronAPI!.localChat.setActiveConversationId({
    conversationId: id,
  });
  return id;
};

const hasLocalChat = () =>
  typeof window !== "undefined" && Boolean(window.electronAPI?.localChat);

export const enterSignedOutLocalMode = () => {
  if (!hasLocalChat() || uiState.getItem(KEY) === "local") return;
  uiState.setItem(SIGNED_OUT_KEY, "1");
  uiState.setItem(KEY, "local");
  window.dispatchEvent(new Event(EVENT));
};

export const isSignedOutLocalMode = () =>
  getChatStorageMode() === "local" && uiState.getItem(SIGNED_OUT_KEY) === "1";

export const useSignedOutLocalMode = () =>
  useSyncExternalStore(subscribe, isSignedOutLocalMode, () => false);

export const settleSignedOutLocalMode = async (mode: "cloud" | "local") => {
  await setChatStorageMode(mode);
  if (mode === "local") uiState.setItem(MEMORY_KEPT_LOCAL_KEY, "1");
  uiState.removeItem(SIGNED_OUT_KEY);
  window.dispatchEvent(new Event(EVENT));
};

export const isMemorySyncHeld = () =>
  isSignedOutLocalMode() || uiState.getItem(MEMORY_KEPT_LOCAL_KEY) === "1";

export const useMemorySyncHeld = () =>
  useSyncExternalStore(subscribe, isMemorySyncHeld, () => false);

const SYNC_PENDING_KEY = "stella:chat-storage-sync-pending";
export const pendingLocalChatSync = () => uiState.getItem(SYNC_PENDING_KEY);
export const markLocalChatSync = (localConversationId: string) =>
  uiState.setItem(SYNC_PENDING_KEY, localConversationId);
export const clearLocalChatSync = () => uiState.removeItem(SYNC_PENDING_KEY);
