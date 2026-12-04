const forgetListeners = new Set();

export function onForgotten(listener) {
  forgetListeners.add(listener);
}

function forget(ownerId = null, tabId = null) {
  for (const listener of forgetListeners) listener(ownerId, tabId);
}

let agentWindowId = null;
const createRecord = () => Object.create(null);
const UNSAFE_OWNER_IDS = new Set(["__proto__", "prototype", "constructor"]);
let ownerTabState = createRecord();
let ownerLeaseState = createRecord();
let ownerLeaseHighWater = createRecord();
let tabViewedAt = createRecord();
let stateLoaded = false;
let ensureAgentWindowPromise = null;
let staleTabCleanupPromise = null;
const pendingTabAdoptions = new Map();

/** Groups made by extension ≤1.2.17, which put every agent tab in one. */
const LEGACY_GROUP_TITLE = "Stella";
const DEFAULT_OWNER_ID = "default";
const STALE_TAB_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const VIEW_DWELL_MS = 2_000;
const AGENT_ACTIVATION_WINDOW_MS = 1_500;

/*
 * Agent tabs are plain tabs, never grouped: Chrome saves every tab group and
 * pins it to the bookmarks bar, where it outlives the tabs when Chrome quits.
 * The ledger is how Stella still knows its own tabs once the owner state in
 * storage.session is gone (extension update, browser restart).
 *
 * live: tabs of this browser run, by id. lost: tabs whose id no longer means
 * anything (their window closed, or the browser or extension restarted); a
 * restored tab matches one by exact URL and tab index.
 */
const LEDGER_KEY = "stellaTabLedger";
const LEDGER_RUN_KEY = "stellaTabLedgerRun";
const LOST_TAB_TTL_MS = 60 * 60 * 1000;
const LEDGER_REFRESH_DELAY_MS = 500;
let ledger = { run: null, live: createRecord(), lost: [] };
let ledgerLoad = null;
let ledgerRefreshTimer = null;

function sanitizeLedgerEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.url !== "string" || !Number.isInteger(raw.index)) return null;
  return { url: raw.url, index: raw.index };
}

async function readLedger() {
  let stored = null;
  let run = null;
  try {
    stored = (await chrome.storage.local.get(LEDGER_KEY))[LEDGER_KEY];
    run = (await chrome.storage.session.get(LEDGER_RUN_KEY))[LEDGER_RUN_KEY];
  } catch {}
  const now = Date.now();
  const live = createRecord();
  const lost = [];
  for (const entry of Array.isArray(stored?.lost) ? stored.lost : []) {
    const clean = sanitizeLedgerEntry(entry);
    const lostAt = Number(entry?.lostAt);
    if (clean && Number.isFinite(lostAt) && now - lostAt < LOST_TAB_TTL_MS) {
      lost.push({ ...clean, lostAt });
    }
  }
  const sameRun = typeof run === "string" && run === stored?.run;
  for (const [tabId, entry] of Object.entries(stored?.live ?? {})) {
    const clean = sanitizeLedgerEntry(entry);
    if (!clean || !Number.isInteger(Number(tabId))) continue;
    if (sameRun) live[tabId] = clean;
    else lost.push({ ...clean, lostAt: now });
  }
  ledger = { run: sameRun ? run : crypto.randomUUID(), live, lost };
  if (!sameRun) {
    try {
      await chrome.storage.session.set({ [LEDGER_RUN_KEY]: ledger.run });
    } catch {}
    await saveLedger();
  }
}

function loadLedger() {
  ledgerLoad ??= readLedger();
  return ledgerLoad;
}

async function saveLedger() {
  try {
    await chrome.storage.local.set({ [LEDGER_KEY]: ledger });
  } catch {}
}

function ledgerEntry(tab) {
  return { url: tab.url || tab.pendingUrl || "", index: tab.index };
}

async function recordStellaTab(tab) {
  if (!Number.isInteger(tab?.id)) return;
  await loadLedger();
  const current = (await getTabIfValid(tab.id)) ?? tab;
  ledger.live[String(tab.id)] = ledgerEntry(current);
  await saveLedger();
}

/** Synchronous once loaded, so no sweep can see the tab between steps. */
function dropStellaTab(tabId) {
  if (!Object.hasOwn(ledger.live, String(tabId))) return false;
  delete ledger.live[String(tabId)];
  return true;
}

async function refreshLedgerPositions() {
  ledgerRefreshTimer = null;
  await loadLedger();
  let changed = false;
  for (const [key, entry] of Object.entries(ledger.live)) {
    const tab = await getTabIfValid(Number(key));
    if (!tab || !Object.hasOwn(ledger.live, key)) continue;
    const next = ledgerEntry(tab);
    if (next.url !== entry.url || next.index !== entry.index) {
      ledger.live[key] = next;
      changed = true;
    }
  }
  if (changed) await saveLedger();
}

function scheduleLedgerRefresh() {
  if (ledgerRefreshTimer != null) return;
  ledgerRefreshTimer = setTimeout(() => {
    void refreshLedgerPositions().catch(() => {});
  }, LEDGER_REFRESH_DELAY_MS);
}

function normalizeOwnerId(ownerId) {
  if (typeof ownerId !== "string") return DEFAULT_OWNER_ID;
  const trimmed = ownerId.trim();
  const normalized = trimmed || DEFAULT_OWNER_ID;
  if (UNSAFE_OWNER_IDS.has(normalized)) {
    throw new Error(`Unsafe ownerId: ${normalized}`);
  }
  return normalized;
}

function normalizeTabActivity(rawActivity, tabIds) {
  const source =
    rawActivity && typeof rawActivity === "object" ? rawActivity : {};
  const now = Date.now();
  const next = createRecord();

  for (const tabId of tabIds) {
    const key = String(tabId);
    const timestamp = Number(source[key]);
    next[key] = Number.isFinite(timestamp) ? timestamp : now;
  }

  return next;
}

function touchOwnerTab(ownerId, tabId, timestamp = Date.now()) {
  if (!Number.isInteger(tabId)) return;
  const state = getOwnerState(ownerId);
  state.lastTouchedAtByTabId[String(tabId)] = timestamp;
}

function getCommandOwnerId(command) {
  return normalizeOwnerId(command?.ownerId);
}

function sanitizeOwnerTabState(raw) {
  if (!raw || typeof raw !== "object") return createRecord();

  const next = createRecord();
  for (const [ownerId, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object") continue;

    let normalizedOwnerId;
    try {
      normalizedOwnerId = normalizeOwnerId(ownerId);
    } catch {
      continue;
    }

    const tabIds = Array.isArray(value.tabIds)
      ? value.tabIds.filter((tabId) => Number.isInteger(tabId))
      : [];
    const activeTabId = Number.isInteger(value.activeTabId)
      ? value.activeTabId
      : null;
    const lastTouchedAtByTabId = normalizeTabActivity(
      value.lastTouchedAtByTabId,
      tabIds,
    );

    if (tabIds.length === 0 && activeTabId == null) {
      continue;
    }

    next[normalizedOwnerId] = {
      tabIds,
      activeTabId,
      lastTouchedAtByTabId,
    };
  }

  return next;
}

function sanitizeOwnerLeaseState(raw) {
  if (!raw || typeof raw !== "object") return createRecord();
  const next = createRecord();
  for (const [ownerId, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object") continue;
    try {
      const normalizedOwnerId = normalizeOwnerId(ownerId);
      if (
        typeof value.id === "string" &&
        value.id.trim() &&
        Number.isSafeInteger(value.issuedAt) &&
        value.issuedAt > 0
      ) {
        const markedTabs = createRecord();
        if (value.markedTabs && typeof value.markedTabs === "object") {
          for (const [tabId, status] of Object.entries(value.markedTabs)) {
            const parsedTabId = Number(tabId);
            if (
              Number.isInteger(parsedTabId) &&
              parsedTabId > 0 &&
              (status === "handoff" || status === "deliverable")
            ) {
              markedTabs[String(parsedTabId)] = status;
            }
          }
        }
        next[normalizedOwnerId] = {
          id: value.id.trim(),
          issuedAt: value.issuedAt,
          markedTabs,
        };
      }
    } catch {}
  }
  return next;
}

function sanitizeOwnerLeaseHighWater(raw) {
  if (!raw || typeof raw !== "object") return createRecord();
  const next = createRecord();
  for (const [ownerId, issuedAt] of Object.entries(raw)) {
    try {
      const normalizedOwnerId = normalizeOwnerId(ownerId);
      if (Number.isSafeInteger(issuedAt) && issuedAt > 0) {
        next[normalizedOwnerId] = issuedAt;
      }
    } catch {}
  }
  return next;
}

function sanitizeTabViewedAt(raw) {
  const next = createRecord();
  if (!raw || typeof raw !== "object") return next;
  for (const [tabId, viewedAt] of Object.entries(raw)) {
    if (Number.isInteger(Number(tabId)) && Number.isFinite(viewedAt)) {
      next[tabId] = viewedAt;
    }
  }
  return next;
}

function getOwnerState(ownerId) {
  const normalized = normalizeOwnerId(ownerId);
  if (!Object.hasOwn(ownerTabState, normalized)) {
    ownerTabState[normalized] = {
      tabIds: [],
      activeTabId: null,
      lastTouchedAtByTabId: createRecord(),
    };
  }
  return ownerTabState[normalized];
}

function deleteOwnerState(ownerId) {
  const normalized = normalizeOwnerId(ownerId);
  delete ownerTabState[normalized];
  if (!ownerLeaseState[normalized]) delete ownerLeaseHighWater[normalized];
}

function getOwnedTabIds() {
  const tabIds = new Set();
  for (const state of Object.values(ownerTabState)) {
    for (const tabId of state.tabIds || []) {
      tabIds.add(tabId);
    }
  }
  return tabIds;
}

function getTabOwnerId(tabId) {
  for (const [ownerId, state] of Object.entries(ownerTabState)) {
    if (state.tabIds?.includes(tabId)) return ownerId;
  }
  return null;
}

function getRequestedTabId(command) {
  if (command?.tabId === undefined || command?.tabId === null) return null;
  if (!Number.isInteger(command.tabId) || command.tabId <= 0) {
    throw new Error("tabId must be a positive integer");
  }
  return command.tabId;
}

function resetAgentState({ clearLeases = false } = {}) {
  agentWindowId = null;
  ownerTabState = createRecord();
  tabViewedAt = createRecord();
  if (clearLeases) {
    ownerLeaseState = createRecord();
    ownerLeaseHighWater = createRecord();
  }
  forget();
}

async function loadState() {
  if (stateLoaded) return;
  try {
    const data = await chrome.storage.session.get([
      "agentWindowId",
      "ownerTabState",
      "ownerLeaseState",
      "ownerLeaseHighWater",
      "tabViewedAt",
    ]);
    if (data.agentWindowId != null) agentWindowId = data.agentWindowId;
    ownerTabState = sanitizeOwnerTabState(data.ownerTabState);
    ownerLeaseState = sanitizeOwnerLeaseState(data.ownerLeaseState);
    ownerLeaseHighWater = sanitizeOwnerLeaseHighWater(data.ownerLeaseHighWater);
    tabViewedAt = sanitizeTabViewedAt(data.tabViewedAt);
  } catch {
    ownerTabState = createRecord();
    ownerLeaseState = createRecord();
    ownerLeaseHighWater = createRecord();
    tabViewedAt = createRecord();
  }
  stateLoaded = true;
}

async function saveState() {
  try {
    await chrome.storage.session.set({
      agentWindowId,
      ownerTabState,
      ownerLeaseState,
      ownerLeaseHighWater,
      tabViewedAt,
    });
  } catch {}
}

export async function authorizeOwnerLease(command) {
  await loadState();
  const ownerId = getCommandOwnerId(command);
  const current = ownerLeaseState[ownerId];
  const highWater = ownerLeaseHighWater[ownerId] ?? 0;
  const leaseId = command?.ownerLeaseId;
  const issuedAt = command?.ownerLeaseIssuedAt;

  if (leaseId == null && issuedAt == null) {
    throw new Error(
      `Browser protocol mismatch for owner "${ownerId}": this command has no owner lease. Update Stella and the Stella Browser extension to 1.2.12 or newer.`,
    );
  }
  if (typeof leaseId !== "string" || !leaseId.trim()) {
    throw new Error("ownerLeaseId must be a non-empty string");
  }
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) {
    throw new Error("ownerLeaseIssuedAt must be a positive integer");
  }

  const normalizedLease = {
    id: leaseId.trim(),
    issuedAt,
    markedTabs: createRecord(),
  };
  if (current?.id === normalizedLease.id) {
    if (current.issuedAt !== normalizedLease.issuedAt) {
      throw new Error(
        `Browser owner lease timestamp changed for owner "${ownerId}"`,
      );
    }
    return { ownerId, lease: normalizedLease };
  }
  if (normalizedLease.issuedAt <= Math.max(current?.issuedAt ?? 0, highWater)) {
    throw new Error(
      `Stale browser owner lease rejected for owner "${ownerId}"; a replacement kernel already owns this browser session.`,
    );
  }

  ownerLeaseState[ownerId] = normalizedLease;
  ownerLeaseHighWater[ownerId] = normalizedLease.issuedAt;
  await saveState();
  return { ownerId, lease: normalizedLease };
}

export async function releaseOwnerLease(command) {
  await loadState();
  const ownerId = getCommandOwnerId(command);
  const current = ownerLeaseState[ownerId];
  if (
    current &&
    current.id === command?.ownerLeaseId &&
    current.issuedAt === command?.ownerLeaseIssuedAt
  ) {
    delete ownerLeaseState[ownerId];
    if (ownerTabState[ownerId]?.tabIds?.length > 0) {
      ownerLeaseHighWater[ownerId] = Math.max(
        ownerLeaseHighWater[ownerId] ?? 0,
        current.issuedAt,
      );
    } else {
      delete ownerLeaseHighWater[ownerId];
    }
    await saveState();
  }
}

async function assertCurrentOwnerLease(command) {
  if (command?.ownerLeaseId == null && command?.ownerLeaseIssuedAt == null)
    return;
  await loadState();
  const ownerId = getCommandOwnerId(command);
  const current = ownerLeaseState[ownerId];
  if (
    !current ||
    current.id !== command.ownerLeaseId ||
    current.issuedAt !== command.ownerLeaseIssuedAt
  ) {
    throw new Error(
      `Stale browser owner lease rejected for owner "${ownerId}"; a replacement kernel already owns this browser session.`,
    );
  }
}

export function requireOwnedTab(command) {
  const ownerId = getCommandOwnerId(command);
  const lease = ownerLeaseState[ownerId];
  if (
    !lease ||
    lease.id !== command.ownerLeaseId ||
    lease.issuedAt !== command.ownerLeaseIssuedAt
  ) {
    throw new Error(
      `Stale browser owner lease rejected for owner "${ownerId}"; a replacement kernel already owns this browser session.`,
    );
  }
  const tabId = getRequestedTabId(command);
  if (tabId == null || !ownerTabState[ownerId]?.tabIds.includes(tabId)) {
    throw new Error(`Tab ${tabId} is not owned by command owner "${ownerId}"`);
  }
  return tabId;
}

export async function handleMarkTab(command) {
  await assertCurrentOwnerLease(command);
  const ownerId = getCommandOwnerId(command);
  const currentLease = ownerLeaseState[ownerId];
  if (
    !currentLease ||
    currentLease.id !== command?.ownerLeaseId ||
    currentLease.issuedAt !== command?.ownerLeaseIssuedAt
  ) {
    throw new Error(
      `mark_tab requires the current owner lease for owner "${ownerId}"`,
    );
  }

  const tabId = getRequestedTabId(command);
  if (tabId == null) throw new Error("mark_tab requires tabId");
  if (command?.status !== "handoff" && command?.status !== "deliverable") {
    throw new Error('mark_tab status must be "handoff" or "deliverable"');
  }

  const tabs = await getOwnerTabs(ownerId);
  if (!tabs.some((tab) => tab.id === tabId)) {
    throw new Error(`Tab ${tabId} is not owned by the mark_tab command owner`);
  }

  currentLease.markedTabs[String(tabId)] = command.status;
  await saveState();
  return {
    id: command.id,
    success: true,
    data: { tabId, status: command.status },
  };
}

function forgetOwnedTab(ownerId, tabId) {
  const state = ownerTabState[ownerId];
  if (!state) return;
  state.tabIds = state.tabIds.filter((candidate) => candidate !== tabId);
  delete state.lastTouchedAtByTabId?.[String(tabId)];
  delete tabViewedAt[String(tabId)];
  if (state.activeTabId === tabId) {
    state.activeTabId = state.tabIds[0] ?? null;
  }
  forget(ownerId, tabId);
  if (state.tabIds.length === 0) {
    deleteOwnerState(ownerId);
    forget(ownerId);
  }
}

async function getReusableWindowId() {
  try {
    const lastFocused = await chrome.windows.getLastFocused({
      windowTypes: ["normal"],
    });
    if (Number.isInteger(lastFocused?.id)) {
      return lastFocused.id;
    }
  } catch {}

  try {
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    const first = windows.find((window) => Number.isInteger(window.id));
    if (first) {
      return first.id;
    }
  } catch {}

  return null;
}

async function ownedTabWindowId() {
  for (const tabId of getOwnedTabIds()) {
    const tab = await getTabIfValid(tabId);
    if (Number.isInteger(tab?.windowId)) return tab.windowId;
  }
  return null;
}

async function ensureAgentWindowInternal() {
  await loadState();

  if (agentWindowId != null) {
    try {
      await chrome.windows.get(agentWindowId);
    } catch {
      agentWindowId = null;
    }
  }

  if (getOwnedTabIds().size > 0) {
    agentWindowId ??= await ownedTabWindowId();
    if (agentWindowId != null) {
      await saveState();
      return agentWindowId;
    }
  }

  const reusableWindowId = await getReusableWindowId();
  if (reusableWindowId != null) {
    agentWindowId = reusableWindowId;
    await saveState();
    return agentWindowId;
  }

  return null;
}

async function ensureAgentWindow() {
  if (ensureAgentWindowPromise) {
    return ensureAgentWindowPromise;
  }

  ensureAgentWindowPromise = ensureAgentWindowInternal().finally(() => {
    ensureAgentWindowPromise = null;
  });
  return ensureAgentWindowPromise;
}

async function getTabIfValid(tabId) {
  if (!Number.isInteger(tabId)) return null;

  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

async function pruneOwnerTabs(ownerId) {
  const normalized = normalizeOwnerId(ownerId);
  const state = ownerTabState[normalized];
  if (!state) return [];

  let changed = false;
  const tabs = [];
  const nextTabIds = [];

  for (const tabId of state.tabIds) {
    const tab = await getTabIfValid(tabId);
    if (!tab) {
      forget(normalized, tabId);
      changed = true;
      continue;
    }
    nextTabIds.push(tabId);
    tabs.push(tab);
  }

  state.tabIds = nextTabIds;
  const nextActivity = normalizeTabActivity(
    state.lastTouchedAtByTabId,
    nextTabIds,
  );
  if (
    JSON.stringify(nextActivity) !==
    JSON.stringify(state.lastTouchedAtByTabId ?? {})
  ) {
    changed = true;
  }
  state.lastTouchedAtByTabId = nextActivity;
  if (!nextTabIds.includes(state.activeTabId)) {
    state.activeTabId = nextTabIds[0] ?? null;
    changed = true;
  }

  if (state.tabIds.length === 0) {
    deleteOwnerState(normalized);
    forget(normalized);
    changed = true;
  }

  if (changed) {
    await saveState();
  }

  return tabs;
}

async function createOwnerTab(ownerId, url = "about:blank") {
  const windowId = await ensureAgentWindow();
  const tab =
    windowId == null
      ? await chrome.windows
          .create({ url, focused: true })
          .then(async (window) => {
            agentWindowId = window.id;
            const tabs = await chrome.tabs.query({ windowId: agentWindowId });
            return tabs[0];
          })
      : await chrome.tabs.create({
          url,
          active: false,
          windowId,
        });

  if (!tab?.id) {
    throw new Error("Failed to create browser tab");
  }

  const state = getOwnerState(ownerId);
  state.tabIds.push(tab.id);
  state.activeTabId = tab.id;
  touchOwnerTab(ownerId, tab.id);
  await saveState();
  await recordStellaTab(tab);
  return tab;
}

async function awaitPendingTabAdoptions() {
  if (pendingTabAdoptions.size === 0) return;
  await Promise.allSettled([...pendingTabAdoptions.values()]);
}

async function adoptChildTab(tab, sourceTabId = null) {
  if (!Number.isInteger(tab?.id)) return false;

  await loadState();

  let openerTabId = Number.isInteger(sourceTabId)
    ? sourceTabId
    : Number.isInteger(tab.openerTabId)
      ? tab.openerTabId
      : null;
  if (openerTabId == null) return false;
  let ownerId = getTabOwnerId(openerTabId);

  const openerAdoption = pendingTabAdoptions.get(openerTabId);
  if (openerAdoption) await openerAdoption;
  ownerId ??= getTabOwnerId(openerTabId);

  if (!ownerId) return false;

  const existingOwnerId = getTabOwnerId(tab.id);
  if (existingOwnerId) return existingOwnerId === ownerId;

  const openerTab = await getTabIfValid(openerTabId);
  if (!openerTab) return false;

  let childTab = await chrome.tabs.get(tab.id);
  if (childTab.windowId !== openerTab.windowId) {
    const moved = await chrome.tabs.move(tab.id, {
      windowId: openerTab.windowId,
      index: -1,
    });
    childTab = Array.isArray(moved) ? moved[0] : moved;
  }

  agentWindowId = openerTab.windowId;
  const state = getOwnerState(ownerId);
  if (!state.tabIds.includes(childTab.id)) {
    state.tabIds.push(childTab.id);
  }
  state.activeTabId = childTab.id;
  touchOwnerTab(ownerId, childTab.id);

  await saveState();
  await recordStellaTab(childTab);
  return true;
}

function trackTabAdoption(tabId, attempt) {
  const previous = pendingTabAdoptions.get(tabId);
  const adoption = Promise.resolve(previous)
    .catch(() => {})
    .then(attempt)
    .finally(() => {
      if (pendingTabAdoptions.get(tabId) === adoption) {
        pendingTabAdoptions.delete(tabId);
      }
    });
  pendingTabAdoptions.set(tabId, adoption);
  void adoption.catch(() => {});
}

async function getOwnerTabs(ownerId, { ensureWindow = false } = {}) {
  await loadState();
  await awaitPendingTabAdoptions();
  if (ensureWindow) {
    await ensureAgentWindow();
  }
  await cleanupStaleTabs();
  return pruneOwnerTabs(ownerId);
}

export async function getActiveTab(command) {
  return await wakeTab(await resolveActiveTab(command));
}

/** Memory Saver discards background tabs; one has no page until it reloads. */
async function wakeTab(tab) {
  if (tab.discarded) {
    await chrome.tabs.reload(tab.id);
    const deadline = Date.now() + 15_000;
    for (;;) {
      const current = await chrome.tabs.get(tab.id);
      if (current.status === "complete" || Date.now() > deadline) return current;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  return tab;
}

async function resolveActiveTab(command) {
  const ownerId = getCommandOwnerId(command);
  const tabs = await getOwnerTabs(ownerId, { ensureWindow: true });
  const state = getOwnerState(ownerId);
  const requestedTabId = getRequestedTabId(command);

  if (requestedTabId != null) {
    const requestedTab = tabs.find((tab) => tab.id === requestedTabId);
    if (!requestedTab) {
      throw new Error(
        `Tab ${requestedTabId} is not owned by command owner "${ownerId}"`,
      );
    }

    state.activeTabId = requestedTab.id;
    touchOwnerTab(ownerId, requestedTab.id);
    await saveState();
    return requestedTab;
  }

  if (state.activeTabId != null) {
    const activeTab = tabs.find((tab) => tab.id === state.activeTabId);
    if (activeTab) {
      touchOwnerTab(ownerId, activeTab.id);
      await saveState();
      return activeTab;
    }
  }

  if (tabs.length > 0) {
    state.activeTabId = tabs[0].id;
    touchOwnerTab(ownerId, tabs[0].id);
    await saveState();
    return tabs[0];
  }

  return createOwnerTab(ownerId);
}

async function cleanupStaleTabsInternal({ now = Date.now() } = {}) {
  await loadState();

  const staleCutoff = now - STALE_TAB_TIMEOUT_MS;
  const staleTabIds = [];
  let changed = false;

  for (const [ownerId, state] of Object.entries(ownerTabState)) {
    const nextTabIds = [];

    for (const tabId of state.tabIds) {
      const tab = await getTabIfValid(tabId);
      if (!tab) {
        forget(ownerId, tabId);
        changed = true;
        continue;
      }

      const lastTouchedAt = Number(
        state.lastTouchedAtByTabId?.[String(tabId)] ?? now,
      );
      if (lastTouchedAt <= staleCutoff) {
        staleTabIds.push({ ownerId, tabId });
        changed = true;
        continue;
      }

      nextTabIds.push(tabId);
    }

    state.tabIds = nextTabIds;
    const nextActivity = normalizeTabActivity(
      state.lastTouchedAtByTabId,
      nextTabIds,
    );
    if (
      JSON.stringify(nextActivity) !==
      JSON.stringify(state.lastTouchedAtByTabId ?? {})
    ) {
      changed = true;
    }
    state.lastTouchedAtByTabId = nextActivity;
    if (!nextTabIds.includes(state.activeTabId)) {
      state.activeTabId = nextTabIds[0] ?? null;
      changed = true;
    }

    if (state.tabIds.length === 0) {
      deleteOwnerState(ownerId);
      forget(ownerId);
      changed = true;
    }
  }

  if (staleTabIds.length > 0) {
    for (const { ownerId, tabId } of staleTabIds) {
      forget(ownerId, tabId);
    }

    try {
      await chrome.tabs.remove(staleTabIds.map(({ tabId }) => tabId));
    } catch {}
  }

  if (changed) {
    await saveState();
  }

  return { closed: staleTabIds.length };
}

export async function cleanupStaleTabs(options) {
  if (staleTabCleanupPromise) {
    return staleTabCleanupPromise;
  }

  staleTabCleanupPromise = cleanupStaleTabsInternal(options).finally(() => {
    staleTabCleanupPromise = null;
  });
  return staleTabCleanupPromise;
}

/**
 * Ungroups any "Stella" group left by extension 1.2.17 or older. Its tabs join
 * the ledger, so the stray sweep closes or releases them as it always did, and
 * the saved group Chrome pinned for it goes once its last tab leaves.
 */
export async function releaseLegacyStellaGroups() {
  let groups = [];
  try {
    groups = await chrome.tabGroups.query({ title: LEGACY_GROUP_TITLE });
  } catch {}
  if (groups.length === 0) return { released: 0 };
  await loadLedger();
  let released = 0;
  for (const group of groups) {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ groupId: group.id });
    } catch {}
    tabs = tabs.filter((tab) => Number.isInteger(tab.id));
    if (tabs.length === 0) continue;
    try {
      await chrome.tabs.ungroup(tabs.map((tab) => tab.id));
    } catch {
      continue;
    }
    for (const tab of tabs) ledger.live[String(tab.id)] = ledgerEntry(tab);
    released += tabs.length;
  }
  if (released > 0) {
    await saveLedger();
    scheduleLedgerRefresh();
  }
  return { released };
}

async function validateAgentWindowAfterClose() {
  if (agentWindowId == null) return;

  try {
    await chrome.windows.get(agentWindowId);
  } catch {
    agentWindowId = null;
    await saveState();
  }
}

function validateKeepEntries(keep, ownedTabIds) {
  if (!Array.isArray(keep)) {
    throw new Error("finalize_tabs keep must be an array");
  }

  const seen = new Set();
  return keep.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`finalize_tabs keep entry ${index} must be an object`);
    }
    const keys = Object.keys(entry);
    if (keys.some((key) => key !== "tabId" && key !== "status")) {
      throw new Error(`finalize_tabs keep entry ${index} has unknown fields`);
    }
    if (!Number.isInteger(entry.tabId) || entry.tabId <= 0) {
      throw new Error(
        `finalize_tabs keep entry ${index} tabId must be a positive integer`,
      );
    }
    if (entry.status !== "handoff" && entry.status !== "deliverable") {
      throw new Error(
        `finalize_tabs keep entry ${index} status must be "handoff" or "deliverable"`,
      );
    }
    if (seen.has(entry.tabId)) {
      throw new Error(
        `finalize_tabs keep contains duplicate tabId ${entry.tabId}`,
      );
    }
    if (!ownedTabIds.has(entry.tabId)) {
      throw new Error(
        `Tab ${entry.tabId} is not owned by the finalize_tabs command owner`,
      );
    }
    seen.add(entry.tabId);
    return { tabId: entry.tabId, status: entry.status };
  });
}

export async function finalizeOwnerTabs(command, keep = command?.keep ?? []) {
  await assertCurrentOwnerLease(command);
  const ownerId = getCommandOwnerId(command);
  const tabs = await getOwnerTabs(ownerId);
  await loadLedger();
  const ownedTabIds = new Set(tabs.map((tab) => tab.id));
  if (
    command?.preserveMarked !== undefined &&
    typeof command.preserveMarked !== "boolean"
  ) {
    throw new Error("finalize_tabs preserveMarked must be a boolean");
  }
  const keepEntries = validateKeepEntries(keep, ownedTabIds);
  if (command?.preserveMarked === true) {
    const keptTabIds = new Set(keepEntries.map((entry) => entry.tabId));
    const markedTabs = ownerLeaseState[ownerId]?.markedTabs ?? {};
    for (const [rawTabId, status] of Object.entries(markedTabs)) {
      const tabId = Number(rawTabId);
      if (ownedTabIds.has(tabId) && !keptTabIds.has(tabId)) {
        keepEntries.push({ tabId, status });
        keptTabIds.add(tabId);
      }
    }
    for (const tab of tabs) {
      if (!keptTabIds.has(tab.id) && (await isTakenOver(ownerId, tab))) {
        keepEntries.push({ tabId: tab.id, status: "handoff" });
        keptTabIds.add(tab.id);
      }
    }
  }
  const releasedTabIds = keepEntries.map((entry) => entry.tabId);
  const releasedSet = new Set(releasedTabIds);
  const closedTabIds = tabs
    .map((tab) => tab.id)
    .filter((tabId) => !releasedSet.has(tabId));

  const failures = [];

  for (const tabId of closedTabIds) {
    try {
      await assertCurrentOwnerLease(command);
      await chrome.tabs.remove(tabId);
      dropStellaTab(tabId);
      forgetOwnedTab(ownerId, tabId);
    } catch (error) {
      failures.push({ tabId, operation: "close", error });
    }
  }

  for (const tabId of releasedTabIds) {
    try {
      await assertCurrentOwnerLease(command);
      dropStellaTab(tabId);
      forgetOwnedTab(ownerId, tabId);
    } catch (error) {
      failures.push({ tabId, operation: "release", error });
    }
  }

  await saveState();
  await saveLedger();
  await validateAgentWindowAfterClose();
  if (failures.length > 0) {
    const details = failures
      .map(
        ({ tabId, operation, error }) =>
          `${operation} tab ${tabId}: ${error?.message || String(error)}`,
      )
      .join("; ");
    throw new Error(`Failed to finalize owner tabs; ${details}`);
  }

  const currentLease = ownerLeaseState[ownerId];
  if (
    currentLease &&
    currentLease.id === command?.ownerLeaseId &&
    currentLease.issuedAt === command?.ownerLeaseIssuedAt
  ) {
    currentLease.markedTabs = createRecord();
    await saveState();
  }

  return {
    closedTabIds,
    releasedTabIds,
    kept: keepEntries,
  };
}

async function isTabInView(tabId, windowId) {
  try {
    const window = await chrome.windows.get(windowId);
    if (!window.focused) return false;
    const [active] = await chrome.tabs.query({ windowId, active: true });
    return active?.id === tabId;
  } catch {
    return false;
  }
}

function agentTouchedAt(ownerId, tabId) {
  return Number(
    ownerTabState[ownerId]?.lastTouchedAtByTabId?.[String(tabId)] ?? 0,
  );
}

async function isTakenOver(ownerId, tab) {
  const viewedAt = Number(tabViewedAt[String(tab.id)] ?? 0);
  if (viewedAt > agentTouchedAt(ownerId, tab.id)) return true;
  return tab.active === true && (await isTabInView(tab.id, tab.windowId));
}

async function noteTabInView(tabId, windowId) {
  await loadState();
  const ownerId = getTabOwnerId(tabId);
  if (!ownerId) return;
  const since = Date.now();
  if (since - agentTouchedAt(ownerId, tabId) < AGENT_ACTIVATION_WINDOW_MS) {
    return;
  }
  setTimeout(() => {
    void (async () => {
      const currentOwnerId = getTabOwnerId(tabId);
      if (!currentOwnerId) return;
      if (agentTouchedAt(currentOwnerId, tabId) > since) return;
      if (!(await isTabInView(tabId, windowId))) return;
      tabViewedAt[String(tabId)] = since;
      await saveState();
    })().catch(() => {});
  }, VIEW_DWELL_MS);
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  void noteTabInView(tabId, windowId).catch(() => {});
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  void chrome.tabs
    .query({ windowId, active: true })
    .then(([tab]) => (tab?.id ? noteTabInView(tab.id, windowId) : undefined))
    .catch(() => {});
});

/**
 * Closes Stella's tabs that no task owns any more (the owner state went with an
 * extension update or browser restart). A tab in front of the user is theirs
 * now and is only forgotten.
 */
export async function closeStrayStellaTabs({ now = Date.now() } = {}) {
  await releaseLegacyStellaGroups();
  await loadState();
  await awaitPendingTabAdoptions();
  await loadLedger();
  const owned = getOwnedTabIds();
  const closing = [];
  const releasing = [];
  const sort = (tab) => (tab.active ? releasing : closing).push(tab.id);

  for (const key of Object.keys(ledger.live)) {
    const tabId = Number(key);
    if (owned.has(tabId)) continue;
    const tab = await getTabIfValid(tabId);
    if (tab) sort(tab);
    else delete ledger.live[key];
  }

  if (ledger.lost.length > 0) {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({});
    } catch {}
    const claimed = new Set([...owned, ...Object.keys(ledger.live).map(Number)]);
    ledger.lost = ledger.lost.filter((entry) => {
      const restored = entry.url
        ? tabs.find(
            (tab) =>
              !claimed.has(tab.id) &&
              !tab.pinned &&
              tab.index === entry.index &&
              (tab.url || tab.pendingUrl) === entry.url,
          )
        : null;
      if (restored) {
        claimed.add(restored.id);
        sort(restored);
        return false;
      }
      return now - entry.lostAt < LOST_TAB_TTL_MS;
    });
  }

  for (const tabId of [...closing, ...releasing]) dropStellaTab(tabId);
  await saveLedger();
  if (closing.length > 0) {
    try {
      await chrome.tabs.remove(closing);
    } catch {}
  }
  return { closed: closing.length, released: releasing.length };
}

export async function closeAgentWindow() {
  const tabIds = Array.from(getOwnedTabIds());
  if (tabIds.length > 0) {
    try {
      await chrome.tabs.remove(tabIds);
    } catch {}
  }

  resetAgentState({ clearLeases: true });
  await saveState();
}

export async function handleTabNew(command) {
  const ownerId = getCommandOwnerId(command);
  const tab = await createOwnerTab(ownerId, command.url || "about:blank");

  const tabs = await getOwnerTabs(ownerId, { ensureWindow: true });

  return {
    id: command.id,
    success: true,
    data: {
      tabId: tab.id,
      index: tabs.findIndex((item) => item.id === tab.id),
      total: tabs.length,
    },
  };
}

export async function handleTabList(command) {
  const ownerId = getCommandOwnerId(command);
  const tabs = await getOwnerTabs(ownerId, { ensureWindow: true });
  const state = getOwnerState(ownerId);
  const activeIndex = tabs.findIndex((tab) => tab.id === state.activeTabId);

  return {
    id: command.id,
    success: true,
    data: {
      tabs: tabs.map((tab, index) => ({
        tabId: tab.id,
        index,
        url: tab.url || "",
        title: tab.title || "",
        active: tab.id === state.activeTabId,
      })),
      active: activeIndex,
      activeTabId: state.activeTabId,
    },
  };
}

export async function handleTabSwitch(command) {
  const ownerId = getCommandOwnerId(command);
  let tabs = await getOwnerTabs(ownerId, { ensureWindow: true });
  const requestedTabId = getRequestedTabId(command);
  let index = command.index ?? 0;
  let tab;

  if (requestedTabId != null) {
    tab = await getActiveTab(command);
    tabs = await getOwnerTabs(ownerId, { ensureWindow: true });
    index = tabs.findIndex((candidate) => candidate.id === tab.id);
  }

  if (!Number.isInteger(index) || index < 0 || index >= tabs.length) {
    throw new Error(`Tab index ${index} out of range (0-${tabs.length - 1})`);
  }

  tab ??= tabs[index];
  const state = getOwnerState(ownerId);
  state.activeTabId = tab.id;
  touchOwnerTab(ownerId, tab.id);
  await saveState();

  return {
    id: command.id,
    success: true,
    data: {
      tabId: tab.id,
      index,
      url: tab.url || "",
      title: tab.title || "",
    },
  };
}

export async function handleTabClose(command) {
  const ownerId = getCommandOwnerId(command);
  let tabs = await getOwnerTabs(ownerId, { ensureWindow: true });
  const state = getOwnerState(ownerId);
  const requestedTabId = getRequestedTabId(command);

  let index = command.index;
  let tab;
  if (requestedTabId != null) {
    tab = await getActiveTab(command);
    tabs = await getOwnerTabs(ownerId, { ensureWindow: true });
    index = tabs.findIndex((candidate) => candidate.id === tab.id);
  } else if (index === undefined || index === null) {
    index = tabs.findIndex((tab) => tab.id === state.activeTabId);
  }

  if (!Number.isInteger(index) || index < 0 || index >= tabs.length) {
    throw new Error(`Tab index ${index} out of range (0-${tabs.length - 1})`);
  }

  tab ??= tabs[index];
  await assertCurrentOwnerLease(command);
  try {
    await chrome.tabs.remove(tab.id);
  } catch {}
  await loadLedger();
  if (dropStellaTab(tab.id)) await saveLedger();
  forget(ownerId, tab.id);

  state.tabIds = state.tabIds.filter((tabId) => tabId !== tab.id);
  delete state.lastTouchedAtByTabId?.[String(tab.id)];
  state.activeTabId = state.tabIds[index] ?? state.tabIds[index - 1] ?? null;

  if (state.tabIds.length === 0) {
    deleteOwnerState(ownerId);
    forget(ownerId);
  }

  await saveState();
  await validateAgentWindowAfterClose();

  return {
    id: command.id,
    success: true,
    data: {
      tabId: tab.id,
      closed: index,
      remaining: state.tabIds?.length ?? 0,
    },
  };
}

chrome.tabs.onCreated.addListener((tab) => {
  if (!Number.isInteger(tab?.id)) return;
  trackTabAdoption(tab.id, () => adoptChildTab(tab));
});
chrome.webNavigation?.onCreatedNavigationTarget?.addListener((details) => {
  if (
    !Number.isInteger(details?.tabId) ||
    !Number.isInteger(details?.sourceTabId)
  ) {
    return;
  }
  trackTabAdoption(details.tabId, () =>
    adoptChildTab({ id: details.tabId }, details.sourceTabId),
  );
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  void (async () => {
    await loadLedger();
    const entry = ledger.live[String(tabId)];
    if (entry) {
      delete ledger.live[String(tabId)];
      // A closing window can come back (reopen, quit and restore); keep the
      // tab findable by where it was.
      if (removeInfo.isWindowClosing) {
        ledger.lost.push({ ...entry, lostAt: Date.now() });
      }
      await saveLedger();
    }
    scheduleLedgerRefresh();
  })().catch(() => {});
  void (async () => {
    await loadState();

    let changed = false;
    if (tabViewedAt[String(tabId)] !== undefined) {
      delete tabViewedAt[String(tabId)];
      changed = true;
    }
    for (const [ownerId, state] of Object.entries(ownerTabState)) {
      if (!state.tabIds.includes(tabId)) continue;

      state.tabIds = state.tabIds.filter((candidate) => candidate !== tabId);
      delete state.lastTouchedAtByTabId?.[String(tabId)];
      if (state.activeTabId === tabId) {
        state.activeTabId = state.tabIds[0] ?? null;
      }

      forget(ownerId, tabId);

      if (state.tabIds.length === 0) {
        deleteOwnerState(ownerId);
        forget(ownerId);
      }

      changed = true;
    }

    if (removeInfo.windowId === agentWindowId && removeInfo.isWindowClosing) {
      agentWindowId = null;
      changed = true;
    }

    if (changed) {
      await saveState();
    }
  })().catch(() => {});
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  void (async () => {
    await loadLedger();
    const entry = ledger.live[String(removedTabId)];
    if (!entry) return;
    delete ledger.live[String(removedTabId)];
    ledger.live[String(addedTabId)] = entry;
    await saveLedger();
    scheduleLedgerRefresh();
  })().catch(() => {});
  void (async () => {
    await loadState();
    let changed = false;
    for (const [ownerId, state] of Object.entries(ownerTabState)) {
      if (!state.tabIds.includes(removedTabId)) continue;
      state.tabIds = state.tabIds.map((tabId) =>
        tabId === removedTabId ? addedTabId : tabId,
      );
      if (state.activeTabId === removedTabId) state.activeTabId = addedTabId;
      const touched = state.lastTouchedAtByTabId?.[String(removedTabId)];
      delete state.lastTouchedAtByTabId?.[String(removedTabId)];
      state.lastTouchedAtByTabId[String(addedTabId)] = touched ?? Date.now();
      const marks = ownerLeaseState[ownerId]?.markedTabs;
      if (marks?.[String(removedTabId)]) {
        marks[String(addedTabId)] = marks[String(removedTabId)];
        delete marks[String(removedTabId)];
      }
      forget(ownerId, removedTabId);
      changed = true;
    }
    if (changed) await saveState();
  })().catch(() => {});
});

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId !== agentWindowId) return;

  agentWindowId = null;
  void saveState();
});

chrome.tabs.onCreated.addListener(scheduleLedgerRefresh);
chrome.tabs.onMoved.addListener(scheduleLedgerRefresh);
chrome.tabs.onAttached.addListener(scheduleLedgerRefresh);
chrome.tabs.onDetached.addListener(scheduleLedgerRefresh);
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url === undefined) return;
  void loadLedger().then(() => {
    if (Object.hasOwn(ledger.live, String(tabId))) scheduleLedgerRefresh();
  });
});

void loadLedger();

let legacyGroupRelease = null;
function releaseLegacyGroupSoon(group) {
  if (group?.title !== LEGACY_GROUP_TITLE || legacyGroupRelease) return;
  legacyGroupRelease = new Promise((resolve) => setTimeout(resolve, 250))
    .then(releaseLegacyStellaGroups)
    .catch(() => {})
    .finally(() => {
      legacyGroupRelease = null;
    });
}
chrome.tabGroups?.onCreated?.addListener(releaseLegacyGroupSoon);
chrome.tabGroups?.onUpdated?.addListener(releaseLegacyGroupSoon);
