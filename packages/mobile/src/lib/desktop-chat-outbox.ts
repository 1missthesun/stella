import AsyncStorage from "@react-native-async-storage/async-storage";
import type { ChatThreadId } from "./offline-chat-storage";
import { accountChatMetadataReadsBlocked } from "./chat-account-metadata-queue";
import {
  acknowledgeDesktopChatOutboxRecords,
  appendDesktopChatOutboxRecord,
  isDesktopChatOutboxForComputer,
  parseDesktopChatOutbox,
  partitionDesktopChatOutboxForAuthority,
  setDesktopChatOutboxRecordPhase,
  type DesktopChatOutboxAuthority,
  type DesktopChatOutboxPhase,
  type DesktopChatOutboxRecord,
} from "./desktop-chat-outbox-state";

/** "p2p" holds sends to paired computers' chats: no account, so signing in or out leaves them. */
export type OutboxThreadId = ChatThreadId;

const OUTBOX_KEY: Record<OutboxThreadId, string> = {
  p2p: "stella-mobile-p2p-chat-outbox-v1",
  cloud: "stella-mobile-cloud-chat-outbox-v1",
  carplay: "stella-mobile-carplay-chat-outbox-v1",
};

const mutations = new Map<string, Promise<void>>();

const readStrict = async (
  thread: OutboxThreadId,
): Promise<DesktopChatOutboxRecord[]> => {
  if (await accountChatMetadataReadsBlocked()) {
    throw new Error("Local chat account cleanup is active");
  }
  const raw = await AsyncStorage.getItem(OUTBOX_KEY[thread]);
  if (await accountChatMetadataReadsBlocked()) {
    throw new Error("Local chat account cleanup is active");
  }
  return raw ? parseDesktopChatOutbox(JSON.parse(raw) as unknown) : [];
};

const read = async (thread: OutboxThreadId): Promise<DesktopChatOutboxRecord[]> =>
  readStrict(thread).catch(() => []);

const mutate = async <T>(
  thread: OutboxThreadId,
  update: (current: DesktopChatOutboxRecord[]) => {
    records: DesktopChatOutboxRecord[];
    value: T;
  },
): Promise<T> => {
  const key = OUTBOX_KEY[thread];
  const predecessor = mutations.get(key) ?? Promise.resolve();
  let resolveValue!: (value: T) => void;
  let rejectValue!: (error: unknown) => void;
  const result = new Promise<T>((resolve, reject) => {
    resolveValue = resolve;
    rejectValue = reject;
  });
  const operation = predecessor
    .catch(() => undefined)
    .then(async () => {
      if (await accountChatMetadataReadsBlocked()) {
        throw new Error("Local chat account cleanup is active");
      }
      const current = await readStrict(thread);
      const next = update(current);
      if (await accountChatMetadataReadsBlocked()) {
        throw new Error("Local chat account cleanup is active");
      }
      if (next.records.length === 0) {
        await AsyncStorage.removeItem(key);
      } else {
        await AsyncStorage.setItem(key, JSON.stringify(next.records));
      }
      resolveValue(next.value);
    })
    .catch(rejectValue);
  mutations.set(key, operation);
  void operation.finally(() => {
    if (mutations.get(key) === operation) mutations.delete(key);
  });
  return result;
};

export const loadDesktopChatOutbox = async (
  thread: OutboxThreadId,
  authority?: DesktopChatOutboxAuthority,
): Promise<DesktopChatOutboxRecord[]> => {
  await (mutations.get(OUTBOX_KEY[thread]) ?? Promise.resolve()).catch(
    () => undefined,
  );
  if (!authority) return read(thread);
  return mutate(thread, (current) => {
    const scoped = partitionDesktopChatOutboxForAuthority(current, authority);
    return { records: scoped.retained, value: scoped.active };
  });
};

export const enqueueDesktopChatOutbox = (
  thread: OutboxThreadId,
  input: Omit<DesktopChatOutboxRecord, "sequence">,
): Promise<DesktopChatOutboxRecord> =>
  mutate(thread, (current) => {
    const next = appendDesktopChatOutboxRecord(current, input);
    return { records: next.records, value: next.record };
  });

export const acknowledgeDesktopChatOutbox = (
  thread: OutboxThreadId,
  acceptedIds: ReadonlySet<string>,
  authority?: DesktopChatOutboxAuthority,
): Promise<void> =>
  mutate(thread, (current) => ({
    records: acknowledgeDesktopChatOutboxRecords(
      current,
      acceptedIds,
      authority,
    ),
    value: undefined,
  }));

export const setDesktopChatOutboxPhase = (
  thread: OutboxThreadId,
  sendId: string,
  phase: DesktopChatOutboxPhase,
  authority?: DesktopChatOutboxAuthority,
): Promise<void> =>
  mutate(thread, (current) => ({
    records: setDesktopChatOutboxRecordPhase(current, sendId, phase, authority),
    value: undefined,
  }));

/** Drops what was waiting for a computer this phone no longer pairs with. */
export const forgetDesktopChatOutboxComputer = (tag: string): Promise<void> =>
  mutate("p2p", (current) => ({
    records: current.filter((record) => !isDesktopChatOutboxForComputer(record, tag)),
    value: undefined,
  }));

export const desktopChatOutboxStorageKeys = (): string[] =>
  Object.entries(OUTBOX_KEY)
    .filter(([thread]) => thread !== "p2p")
    .map(([, key]) => key);

export const waitForDesktopChatOutboxWrites = async (): Promise<void> => {
  await Promise.all([...mutations.values()]);
};

export type { DesktopChatOutboxAuthority };
