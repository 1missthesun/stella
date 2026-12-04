import { DurableObject } from "cloudflare:workers";
import { NEW_APPS_RETIRED, WorkspaceApps } from "./workspace-apps.js";
import { WorldSqlStore } from "./world/store.js";
import type { StoredDependencyBackup } from "./sandbox-dependencies.js";
import type { DiskClass } from "./instance-size.js";
import type { WorldListingEntry, WorldToolCall } from "./world/types.js";

export type ContainerSnapshot = {
  id: string;
  size: number;
  image: string;
  takenAt: number;
  sandbox: string;
};

const CONTAINER_SNAPSHOT_KEY = "containerSnapshot";
const DEPENDENCY_BACKUP_KEY = "dependencyBackup";
const DISK_CLASSES: readonly DiskClass[] = ["standard", "large"];

const slotKey = (key: string, slot: DiskClass): string =>
  slot === "standard" ? key : `${key}:${slot}`;

export class WorldStore extends DurableObject<Env> {
  private readonly world: WorldSqlStore;
  private readonly apps: WorkspaceApps;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.world = new WorldSqlStore(
      ctx.storage.sql,
      env.WORLDS_BUCKET,
      Date.now,
      ctx.id.toString(),
    );
    this.apps = new WorkspaceApps(this.world, ctx, env);
    void ctx.blockConcurrencyWhile(() => {
      this.world.initialize();
      return Promise.resolve();
    });
  }

  private async scheduleGcAlarm(at: number | null): Promise<void> {
    if (at === null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) {
      await this.ctx.storage.setAlarm(at);
    }
  }

  stat(path: string) {
    return this.world.stat(path);
  }

  list(
    prefix: string,
    options: { cursor?: string; limit?: number } = {},
  ) {
    return this.world.list(prefix, options);
  }

  readFile(
    path: string,
    options: { offset?: number; length?: number } = {},
  ) {
    return this.world.readFile(path, options);
  }

  async readFiles(paths: string[]): Promise<Array<Uint8Array | null>> {
    return await Promise.all(paths.map((path) => this.world.readFile(path)));
  }

  writeFile(
    path: string,
    bytes: Uint8Array,
    options: { mode?: number; mtime?: number; baseRevision?: number } = {},
  ) {
    return this.ctx.blockConcurrencyWhile(() =>
      this.world.writeFile(path, bytes, options),
    );
  }

  async putBlobs(stream: ReadableStream<Uint8Array>) {
    const outcomes = await this.world.putBlobs(stream);
    await this.scheduleGcAlarm(this.world.nextGcAlarmAt());
    return outcomes;
  }

  async putBlob(
    stream: ReadableStream<Uint8Array>,
    input: { sha256: string; size: number },
  ) {
    const outcome = await this.world.putBlob(stream, input);
    await this.scheduleGcAlarm(this.world.nextGcAlarmAt());
    return outcome;
  }

  mkdir(path: string, options: { mode?: number } = {}) {
    return this.ctx.blockConcurrencyWhile(() =>
      this.world.mkdir(path, options),
    );
  }

  remove(path: string, options: { recursive?: boolean } = {}) {
    return this.ctx.blockConcurrencyWhile(() =>
      this.world.remove(path, options),
    );
  }

  rename(from: string, to: string) {
    return this.ctx.blockConcurrencyWhile(() => this.world.rename(from, to));
  }

  symlink(path: string, target: string) {
    return this.ctx.blockConcurrencyWhile(() =>
      this.world.symlink(path, target),
    );
  }

  async tool(call: WorldToolCall) {
    const result = await (call.name === "Read" ||
    call.name === "Grep" ||
    call.name === "glob"
      ? this.world.tool(call)
      : this.ctx.blockConcurrencyWhile(() => this.world.tool(call)));
    if (
      result.ok &&
      call.name !== "Read" &&
      call.name !== "Grep" &&
      call.name !== "glob" &&
      JSON.stringify(call.arguments).includes("stella.app.json")
    ) {
      const apps = await this.apps.reconcile();
      return {
        ...result,
        output:
          result.output +
          "\nApp build status: " +
          JSON.stringify(apps) +
          (this.apps.refused.length > 0
            ? `\nNot built (${this.apps.refused.join(", ")}): ${NEW_APPS_RETIRED}`
            : ""),
      };
    }
    return result;
  }

  listWorkspaceApps() {
    return this.apps.reconcile();
  }
  workspaceAppPreview(slug: string, revision: string) {
    return this.apps.preview(slug, revision);
  }
  putWorkspaceAppPreview(slug: string, revision: string, bytes: Uint8Array) {
    return this.apps.putPreview(slug, revision, bytes);
  }
  fetchWorkspaceApp(slug: string, request: Request) {
    return this.apps.fetch(slug, request);
  }

  async checkpoint(options: { historyCursor: string }) {
    const result = await this.ctx.blockConcurrencyWhile(() =>
      this.world.checkpoint(options),
    );
    await this.scheduleGcAlarm(this.world.nextGcAlarmAt());
    return result;
  }

  async erasePaths(paths: readonly string[]) {
    const removed = await this.ctx.blockConcurrencyWhile(() =>
      this.world.erasePaths(paths),
    );
    await this.scheduleGcAlarm(this.world.nextGcAlarmAt() ?? Date.now() + 1_000);
    return removed;
  }

  async purgeHistory(paths: readonly string[]) {
    const dropped = await this.ctx.blockConcurrencyWhile(() =>
      Promise.resolve(this.world.purgeHistory(paths)),
    );
    await this.scheduleGcAlarm(this.world.nextGcAlarmAt() ?? Date.now() + 1_000);
    return dropped;
  }

  manifest(
    manifestId: string,
    options: { cursor?: string; limit?: number } = {},
  ) {
    return this.world.manifest(manifestId, options);
  }

  head() {
    return this.world.head();
  }

  containerSnapshot(slot: DiskClass = "standard"): ContainerSnapshot | null {
    return (
      this.ctx.storage.kv.get<ContainerSnapshot>(
        slotKey(CONTAINER_SNAPSHOT_KEY, slot),
      ) ?? null
    );
  }

  recordContainerSnapshot(
    snapshot: ContainerSnapshot,
    slot: DiskClass = "standard",
  ): void {
    this.ctx.storage.kv.put(slotKey(CONTAINER_SNAPSHOT_KEY, slot), snapshot);
  }

  forgetContainerSnapshot(match: { id?: string; sandbox?: string }): void {
    for (const slot of DISK_CLASSES) {
      const current = this.containerSnapshot(slot);
      if (
        current &&
        ((match.id !== undefined && current.id === match.id) ||
          (match.sandbox !== undefined && current.sandbox === match.sandbox))
      ) {
        this.ctx.storage.kv.delete(slotKey(CONTAINER_SNAPSHOT_KEY, slot));
      }
    }
  }

  // A 20 GB container restores the 12 GB one's backup (it fits) until it has saved one of its own.
  dependencyBackup(slot: DiskClass = "standard"): StoredDependencyBackup | null {
    return (
      this.#dependencyBackupIn(slot) ??
      (slot === "large" ? this.#dependencyBackupIn("standard") : null)
    );
  }

  #dependencyBackupIn(slot: DiskClass): StoredDependencyBackup | null {
    return (
      this.ctx.storage.kv.get<StoredDependencyBackup>(
        slotKey(DEPENDENCY_BACKUP_KEY, slot),
      ) ?? null
    );
  }

  replaceDependencyBackup(
    next: StoredDependencyBackup,
    slot: DiskClass = "standard",
  ): StoredDependencyBackup | null {
    const previous = this.#dependencyBackupIn(slot);
    this.ctx.storage.kv.put(slotKey(DEPENDENCY_BACKUP_KEY, slot), next);
    return previous;
  }

  forgetDependencyBackup(recordId: string): void {
    for (const slot of DISK_CLASSES) {
      if (this.#dependencyBackupIn(slot)?.record.id === recordId) {
        this.ctx.storage.kv.delete(slotKey(DEPENDENCY_BACKUP_KEY, slot));
      }
    }
  }

  forgetContainerState(): void {
    for (const slot of DISK_CLASSES) {
      this.ctx.storage.kv.delete(slotKey(CONTAINER_SNAPSHOT_KEY, slot));
      this.ctx.storage.kv.delete(slotKey(DEPENDENCY_BACKUP_KEY, slot));
    }
  }

  async pushChanges(input: {
    entries: WorldListingEntry[];
    deleted: string[];
    baseRevision?: number;
  }) {
    const result = await this.ctx.blockConcurrencyWhile(() =>
      this.world.pushChanges(input),
    );
    if (
      result.revision !== result.previousRevision &&
      [...input.entries.map((entry) => entry.path), ...input.deleted].some(
        (path) =>
          path === "stella.app.json" || path.endsWith("/stella.app.json"),
      )
    )
      await this.apps.reconcile();
    return result;
  }

  async pushDiff(input: {
    entries: WorldListingEntry[];
    deleted: string[];
    baseRevision?: number;
  }) {
    const result = await this.ctx.blockConcurrencyWhile(() =>
      this.world.pushDiff(input),
    );
    if (input.entries.some((e) => e.path.endsWith("/stella.app.json")))
      await this.apps.reconcile();
    return result;
  }

  usage() {
    return this.world.usage();
  }

  async commitShell(input: Parameters<WorldSqlStore["commitShell"]>[0]) {
    const result = await this.ctx.blockConcurrencyWhile(() =>
      this.world.commitShell(input),
    );
    if (
      result.status === "committed" &&
      input.entries.some(
        (entry) =>
          entry.path === "stella.app.json" ||
          entry.path.endsWith("/stella.app.json"),
      )
    )
      await this.apps.reconcile();
    return result;
  }

  changesSince(revision: number) {
    return this.world.changesSince(revision);
  }

  exportBlob(sha256: string) {
    return this.world.exportBlob(sha256);
  }

  exportTar(manifestId?: string) {
    return this.world.exportTar(manifestId);
  }

  async alarm(): Promise<void> {
    await this.world.collectGarbage(100);
    await this.scheduleGcAlarm(this.world.nextGcAlarmAt());
  }
}
