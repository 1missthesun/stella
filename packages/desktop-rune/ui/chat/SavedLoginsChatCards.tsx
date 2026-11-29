/**
 * Saved-logins cards above the composer: a device asking this one to let it in, or this device
 * waiting to be let in, with the code to compare on both screens. The desktop asks in its own
 * dialogs (global/saved-values/SavedValuesDeviceLayer), so here it draws nothing; the phone swaps
 * this for packages/mobile's in-chat cards (mobile-rune/js/replace/ui/chat/SavedLoginsChatCards.tsx).
 */
export function SavedLoginsChatCards(_: { conversationId: string | null }) {
  return null;
}
