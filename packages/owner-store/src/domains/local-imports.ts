// Which account took each of this computer's own items (a view, a Drive file) when someone signed
// in. An item made while no one was signed in belongs to the first account that signs in after it:
// that account takes it (and its later changes made while signed out); no other account ever does.
// The desktop asks for these only from this computer (internal operations, never a device's call).
import type { CoreDomain } from "../core.js";
import { RpcError } from "../errors.js";

/** One item an account took: `view:<viewId>` or `drive:<path>`; `mark` is the version it has ("" while its first copy is under way). */
export type LocalImportClaim = { item: string; subject: string; mark: string };

const MAX_FIELD = 4_096;

const field = (value: unknown, name: string, allowEmpty = false): string => {
  if (typeof value !== "string" || value.length > MAX_FIELD || (!allowEmpty && value.length === 0)) {
    throw new RpcError("BAD_REQUEST", `${name} is required.`);
  }
  return value;
};

export const localImportsDomain: CoreDomain = {
  name: "localImports",
  migrations: [
    {
      id: "localImports.1-init",
      statements: [
        `CREATE TABLE local_owner_imports (
           item TEXT PRIMARY KEY,
           subject TEXT NOT NULL,
           mark TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         )`,
      ],
    },
  ],
  internal: {
    "imports.list": (ctx): LocalImportClaim[] =>
      ctx.db.all<LocalImportClaim>("SELECT item, subject, mark FROM local_owner_imports"),
    /**
     * Records that `subject` took `item` at `mark`. False, changing nothing, when another account
     * took it first.
     */
    "imports.claim": (ctx, args): boolean => {
      const input = args as Record<string, unknown>;
      const item = field(input.item, "item");
      const subject = field(input.subject, "subject");
      const mark = field(input.mark, "mark", true);
      const inTransaction = ctx.db.transaction ?? (<T,>(fn: () => T): T => fn());
      return inTransaction(() => {
        const held = ctx.db.one<{ subject: string }>("SELECT subject FROM local_owner_imports WHERE item = ?", item);
        if (held && held.subject !== subject) return false;
        ctx.db.run(
          `INSERT INTO local_owner_imports (item, subject, mark, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(item) DO UPDATE SET mark = excluded.mark, updated_at = excluded.updated_at`,
          item,
          subject,
          mark,
          ctx.now,
        );
        return true;
      });
    },
  },
};
