import type { ReactNode } from "react";

/** Desktop Looks chat-reach bridge: no-op on phone, which does not ship desktop Looks. */
export function ChatReach() {
  return null;
}

export function WithChat(_props: { children: ReactNode }) {
  return null;
}
