// The phone's stand-in for desktop-rune/ui/chat/SavedLoginsChatCards.tsx: packages/mobile's
// SavedLoginsChatCards above the composer. Another device asking this phone for the saved logins
// ("Allow iPad?", then the code to compare and "It matches"), or this phone waiting to be let in
// with the code its other device shows. A question for the chat comes first, as in the RN app.
import { useConversationUserAsks } from "@/features/user-ask/user-ask-store";
import { useSavedValuesTrust } from "../../../../ui/saved-values/trust";
import { RequestCard, SavedLoginsInChat, WaitingCard } from "../../../../ui/phone/account/SavedLoginsPage";

export function SavedLoginsChatCards({ conversationId }: { conversationId: string | null }) {
  const trust = useSavedValuesTrust();
  const asks = useConversationUserAsks(conversationId);
  if (asks.length > 0) return null;
  let card = null;
  if (trust.standing === "member") {
    const request = trust.requests[0];
    if (request) card = <RequestCard key={request.joinId} request={request} />;
  } else if (trust.standing === "waiting" && !trust.stopped && trust.code) {
    card = <WaitingCard waiting={trust} />;
  }
  if (!card) return null;
  return (
    <row id="phone-saved-logins-card" w="full" justify="center" px={8} mb={10}>
      <SavedLoginsInChat.Provider value={true}>{card}</SavedLoginsInChat.Provider>
    </row>
  );
}
