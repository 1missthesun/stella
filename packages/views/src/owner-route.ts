// A view in a paired computer's chat (a `local_p2p-…` chat on this device) keeps its data and saved
// values in that computer's own store, as a view in an account's chat keeps them in the account's:
// each device showing it reads and writes the same rows. This routes a device's views backend by the
// conversation in each view's id (`<conversationId>/<slug>`), naming the view there by the chat's
// own id on that computer, and leaves every other call to the device's own backend.

type Backend = {
  call(name: string, args: unknown, options?: unknown): Promise<unknown>;
  watch(view: string, args: unknown, onValue: (value: never) => void, onError?: (error: never) => void): () => void;
};

/** The computer's store for one of its chats as this device names it, and the chat's id there; null for any other chat. */
export type ViewOwnerRoute = (conversationId: string) => { client: object; conversationId: string } | null;

const split = (viewId: unknown): { conversationId: string; slug: string } | null => {
  if (typeof viewId !== "string") return null;
  const at = viewId.indexOf("/");
  return at > 0 ? { conversationId: viewId.slice(0, at), slug: viewId.slice(at + 1) } : null;
};

/** Which store a view id is kept in, and its id there. */
const target = (route: ViewOwnerRoute, viewId: unknown): { client: Backend; viewId: string } | null => {
  const parts = split(viewId);
  const found = parts ? route(parts.conversationId) : null;
  return found && parts ? { client: found.client as Backend, viewId: `${found.conversationId}/${parts.slug}` } : null;
};

/** `local`'s calls and views, with views' storage and live data for paired computers' chats sent to those computers. */
export function routeViewOwners<B extends object>(given: B | null, route: ViewOwnerRoute): B {
  const local = given as Backend | null;
  const unavailable = () => Promise.reject(Object.assign(new Error("Stella isn't signed in here."), { code: "UNAVAILABLE", retryable: true }));
  const routed = {
    call(name: string, args: unknown, options?: unknown) {
      if (name === "viewStorage.write") {
        const remote = target(route, (args as { viewId?: unknown } | null)?.viewId);
        if (remote) {
          const { owner: _owner, ...write } = args as Record<string, unknown>;
          return remote.client.call(name, { ...write, viewId: remote.viewId }, options);
        }
      }
      return local ? local.call(name, args, options) : unavailable();
    },
    watch(view: string, args: unknown, onValue: (value: never) => void, onError?: (error: never) => void) {
      const key = view === "viewStorage.get" ? "viewId" : view === "viewIndex.data" ? "id" : null;
      const id = key ? (args as Record<string, unknown> | null)?.[key] : undefined;
      const remote = key ? target(route, id) : null;
      if (remote && key) {
        // Values come back named as this device names the view, and without the computer's owner
        // stamp, which no account on this device would match.
        const back = (value: unknown) => {
          if (view !== "viewStorage.get" || !value || typeof value !== "object") return (onValue as (value: unknown) => void)(value);
          const { owner: _owner, ...state } = value as Record<string, unknown>;
          (onValue as (value: unknown) => void)({ ...state, viewId: id });
        };
        return remote.client.watch(view, { ...(args as object), [key]: remote.viewId }, back as (value: never) => void, onError);
      }
      return local ? local.watch(view, args, onValue, onError) : () => undefined;
    },
  };
  return routed as unknown as B;
}
