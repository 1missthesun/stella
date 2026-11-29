// The app's router: one location in an in-memory history, matched against a flat route table and
// read through `useSyncExternalStore`. It keeps the contract desktop-ui's TanStack router gives its
// shared modules (`router.state.location`, `router.navigate`, `router.subscribe("onResolved")`,
// `routesByPath`), including how search params are written to and read from an href.

import { Component, createContext, useCallback, useContext, useMemo, useRef, useSyncExternalStore, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { viewAtom } from "@/platform/view-state/view-state";

export type Search = Record<string, unknown>;

export type RouteLocation = {
  pathname: string;
  search: Search;
  searchStr: string;
  hash: string;
  href: string;
};

export type ErrorComponentProps = { error: unknown; info?: { componentStack: string }; reset: () => void };

export type RouteDefinition = {
  /** `/apps/$slug`: a `$name` segment is a param. */
  path: string;
  component?: ComponentType;
  validateSearch?: (search: Search) => Search;
  /** Where the route sends its visitor instead (a replace, as TanStack's `beforeLoad` redirect is). */
  redirect?: () => NavigateOptions;
};

export type RouteTree = {
  root: { component: ComponentType; validateSearch?: (search: Search) => Search };
  routes: RouteDefinition[];
  notFound: ComponentType;
  error: ComponentType<ErrorComponentProps>;
};

export type NavigateOptions = {
  /** An absolute path or a route path with `$params`; `.` or none is the current path. */
  to?: string;
  params?: Record<string, string>;
  /** `true` keeps the current search, a function maps it; none clears it. */
  search?: true | Search | ((previous: Search) => Search);
  replace?: boolean;
};

export type RouterState = {
  location: RouteLocation;
  /** The matched route's path (`/apps/$slug`), or null when nothing matches. */
  routePath: string | null;
  params: Record<string, string>;
  /** Bumped by every navigation: error boundaries start over on it, as TanStack's do. */
  resolvedAt: number;
};

type ResolvedListener = (event: { fromLocation: RouteLocation | undefined; toLocation: RouteLocation }) => void;

// TanStack's search serialisation (router-core searchParams.ts / qss.ts): values that read as JSON
// are JSON, strings that would parse as JSON are quoted, and bare values become numbers or booleans.
const JSON_START = /^(?:\s|["[{\d-]|fa|nu|tr)/;

const toValue = (text: string): unknown => {
  if (!text) return "";
  if (text === "false") return false;
  if (text === "true") return true;
  return +text * 0 === 0 && `${+text}` === text ? +text : text;
};

export function parseSearch(searchStr: string): Search {
  const query: Search = Object.create(null);
  for (const [key, raw] of new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr)) {
    const previous = query[key];
    const value = toValue(raw);
    if (previous == null) query[key] = value;
    else if (Array.isArray(previous)) previous.push(value);
    else query[key] = [previous, value];
  }
  for (const key in query) {
    const value = query[key];
    if (typeof value !== "string" || !JSON_START.test(value)) continue;
    try {
      query[key] = JSON.parse(value);
    } catch {}
  }
  return query;
}

export function stringifySearch(search: Search): string {
  let params: URLSearchParams | undefined;
  for (const key in search) {
    const value = search[key];
    if (value === undefined) continue;
    let text: string;
    if (value && typeof value === "object") text = JSON.stringify(value);
    else if (typeof value === "string" && JSON_START.test(value)) {
      try {
        JSON.parse(value);
        text = JSON.stringify(value);
      } catch {
        text = value;
      }
    } else text = String(value);
    (params ??= new URLSearchParams()).set(key, text);
  }
  const text = params?.toString() ?? "";
  return text ? `?${text}` : "";
}

const trimPath = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

function locationOf(href: string): RouteLocation {
  const hashAt = href.indexOf("#");
  const hash = hashAt < 0 ? "" : href.slice(hashAt + 1);
  const beforeHash = hashAt < 0 ? href : href.slice(0, hashAt);
  const queryAt = beforeHash.indexOf("?");
  const pathname = trimPath(queryAt < 0 ? beforeHash : beforeHash.slice(0, queryAt)) || "/";
  const searchStr = queryAt < 0 ? "" : beforeHash.slice(queryAt);
  return { pathname, search: parseSearch(searchStr), searchStr, hash, href: `${pathname}${searchStr}${hash ? `#${hash}` : ""}` };
}

function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const want = trimPath(pattern).split("/");
  const have = trimPath(pathname).split("/");
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const segment = want[i]!;
    if (segment.startsWith("$")) {
      if (!have[i]) return null;
      try {
        params[segment.slice(1)] = decodeURIComponent(have[i]!);
      } catch {
        params[segment.slice(1)] = have[i]!;
      }
    } else if (segment !== have[i]) return null;
  }
  return params;
}

const interpolate = (path: string, params: Record<string, string>) =>
  path.replace(/\$(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));

/** The route the router shows, kept across UI generations and launches as desktop-ui keeps it. */
const shownRoute = viewAtom("route", "/chat", (value) => typeof value === "string" && value.startsWith("/"));

const MAX_REDIRECTS = 10;

export class RouteStore {
  private tree: RouteTree | null = null;
  private byPath: Record<string, RouteDefinition> = {};
  private readonly listeners = new Set<() => void>();
  private readonly resolvedListeners = new Set<ResolvedListener>();
  private entries: string[];
  private index = 0;
  private resolvedCount = 0;
  state: RouterState;

  readonly history = {
    back: () => this.go(-1),
    forward: () => this.go(1),
    go: (delta: number) => this.go(delta),
    canGoBack: () => this.index > 0,
    canGoForward: () => this.index < this.entries.length - 1,
  };

  constructor(initialHref: string) {
    this.entries = [initialHref];
    this.state = this.stateFor(locationOf(initialHref));
  }

  /** Each route by its path (`/apps/$slug`), as TanStack's `routesByPath`. */
  get routesByPath(): Record<string, RouteDefinition> {
    return this.byPath;
  }

  get routeTree(): RouteTree | null {
    return this.tree;
  }

  /** Installs the routes (each UI generation brings its own) and resolves the current location over them. */
  setRoutes(tree: RouteTree): void {
    if (this.tree === tree) return;
    this.tree = tree;
    this.byPath = Object.fromEntries(tree.routes.map((route) => [trimPath(route.path), route]));
    this.commit(this.entries[this.index]!, true);
  }

  private match(pathname: string): { route: RouteDefinition | null; params: Record<string, string> } {
    const routes = this.tree?.routes ?? [];
    const exact = routes.find((route) => !route.path.includes("$") && trimPath(route.path) === pathname);
    if (exact) return { route: exact, params: {} };
    for (const route of routes) {
      const params = matchPath(route.path, pathname);
      if (params) return { route, params };
    }
    return { route: null, params: {} };
  }

  private stateFor(location: RouteLocation): RouterState {
    const { route, params } = this.match(location.pathname);
    return { location, routePath: route?.path ?? null, params, resolvedAt: ++this.resolvedCount };
  }

  /** The search the root and the matched route validate: their keys over the raw ones. */
  matchSearch(location: RouteLocation = this.state.location): Search {
    let search: Search = { ...location.search };
    for (const validate of this.validators(location.pathname)) search = { ...search, ...validate(search) };
    return search;
  }

  /** The root's and the route's `validateSearch`, which own separate keys. */
  private validators(pathname: string): Array<(search: Search) => Search> {
    const validate = [this.tree?.root.validateSearch, this.match(pathname).route?.validateSearch];
    return validate.filter((v): v is (search: Search) => Search => !!v);
  }

  buildHref(options: NavigateOptions, from: RouteLocation = this.state.location): string {
    const to = !options.to || options.to === "." ? from.pathname : options.to;
    const pathname = trimPath(interpolate(to, { ...this.state.params, ...options.params }));
    const previous = this.matchSearch(from);
    let search: Search =
      options.search === true ? previous : typeof options.search === "function" ? options.search(previous) : (options.search ?? {});
    for (const validate of this.validators(pathname)) {
      try {
        search = { ...search, ...validate(search) };
      } catch {}
    }
    return `${pathname}${stringifySearch(search)}`;
  }

  navigate(options: NavigateOptions): Promise<void> {
    this.commit(this.buildHref(options), options.replace ?? false);
    return Promise.resolve();
  }

  private go(delta: number): void {
    const next = Math.min(Math.max(this.index + delta, 0), this.entries.length - 1);
    if (next === this.index) return;
    this.index = next;
    this.commit(this.entries[next]!, true);
  }

  private commit(href: string, replace: boolean): void {
    let location = locationOf(href);
    let replacing = replace;
    for (let hops = 0; this.tree && hops < MAX_REDIRECTS; hops++) {
      const redirect = this.match(location.pathname).route?.redirect?.();
      if (!redirect) break;
      location = locationOf(this.buildHref(redirect, location));
      replacing = true;
    }
    const from = this.state.location;
    const same = from.href === location.href && this.entries[this.index] === location.href;
    if (!same) {
      if (replacing) this.entries[this.index] = location.href;
      else {
        this.entries = [...this.entries.slice(0, this.index + 1), location.href];
        this.index = this.entries.length - 1;
      }
    }
    this.state = this.stateFor(same ? from : location);
    for (const listener of this.listeners) listener();
    shownRoute.set(this.state.location.href);
    for (const listener of this.resolvedListeners) listener({ fromLocation: from, toLocation: this.state.location });
  }

  /** After each navigation, with where it came from and went to. */
  onResolved(listener: ResolvedListener): () => void {
    this.resolvedListeners.add(listener);
    return () => this.resolvedListeners.delete(listener);
  }

  /** For `useSyncExternalStore`. */
  readonly listen = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): RouterState => this.state;
}

export const router = new RouteStore(shownRoute.get());

const RouterContext = createContext<RouteStore>(router);

const shallowEqual = (a: unknown, b: unknown) => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is((a as Search)[key], (b as Search)[key]));
};

export const useRouter = (): RouteStore => useContext(RouterContext);

/** The router's state, or what `select` picks from it (re-rendering only when that changes, shallowly). */
export function useRouterState(): RouterState;
export function useRouterState<T>(options: { select: (state: RouterState) => T }): T;
export function useRouterState<T>(options?: { select: (state: RouterState) => T }): T | RouterState {
  const store = useRouter();
  const select = options?.select;
  const last = useRef<{ state: RouterState; select: unknown; value: unknown } | null>(null);
  const read = useCallback(() => {
    const state = store.snapshot();
    if (!select) return state;
    const cached = last.current;
    if (cached && cached.state === state && cached.select === select) return cached.value;
    const picked = select(state);
    const value = cached && shallowEqual(cached.value, picked) ? cached.value : picked;
    last.current = { state, select, value };
    return value;
  }, [store, select]);
  return useSyncExternalStore(store.listen, read, read) as T | RouterState;
}

export const useNavigate = (): ((options: NavigateOptions) => Promise<void>) => {
  const store = useRouter();
  return useCallback((options: NavigateOptions) => store.navigate(options), [store]);
};

export const usePathname = (): string => useRouterState({ select: (state) => state.location.pathname });

/** The matched route's search, as its validators read it. */
export const useSearch = <T extends Search>(): T => {
  const store = useRouter();
  return useRouterState({ select: (state) => store.matchSearch(state.location) }) as T;
};

export const useParams = (): Record<string, string> => useRouterState({ select: (state) => state.params });

type BoundaryProps = { resetKey: number; fallback: ComponentType<ErrorComponentProps>; children: ReactNode };
type BoundaryState = { error: unknown; info: ErrorInfo | null; resetKey: number; failed: boolean };

/** A route's error boundary: its error component until the next navigation, or until `reset`. */
class RouteBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null, info: null, resetKey: this.props.resetKey, failed: false };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error, failed: true };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    if (props.resetKey === state.resetKey) return null;
    return { resetKey: props.resetKey, error: null, info: null, failed: false };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.warn("Error in route:", error);
    this.setState({ info });
  }

  private readonly reset = () => this.setState({ error: null, info: null, failed: false });

  render() {
    if (!this.state.failed) return this.props.children;
    const Fallback = this.props.fallback;
    const info = this.state.info?.componentStack ? { componentStack: this.state.info.componentStack } : undefined;
    return <Fallback error={this.state.error} info={info} reset={this.reset} />;
  }
}

/** The matched route's component, inside its error boundary. */
export function Outlet() {
  const store = useRouter();
  const state = useRouterState();
  const tree = store.routeTree;
  const route = state.routePath === null ? null : store.routesByPath[trimPath(state.routePath)];
  const Leaf = route ? route.component : tree?.notFound;
  const pathname = state.location.pathname;
  // One instance per path, as TanStack keys a match by its params; a search change keeps it.
  const leaf = useMemo(() => (Leaf ? <Leaf key={pathname} /> : null), [Leaf, pathname]);
  if (!tree || !leaf) return null;
  return (
    <RouteBoundary resetKey={state.resolvedAt} fallback={tree.error}>
      {leaf}
    </RouteBoundary>
  );
}

/** The root route's component (which places the `Outlet`), inside the root error boundary. */
export function RouterProvider({ router: store = router }: { router?: RouteStore }) {
  const state = useSyncExternalStore(store.listen, store.snapshot, store.snapshot);
  const tree = store.routeTree;
  const Root = tree?.root.component;
  // The root redraws on what it reads from the router, not on every navigation.
  const root = useMemo(() => (Root ? <Root /> : null), [Root]);
  if (!tree) return null;
  return (
    <RouterContext.Provider value={store}>
      <RouteBoundary resetKey={state.resolvedAt} fallback={tree.error}>
        {root}
      </RouteBoundary>
    </RouterContext.Provider>
  );
}
