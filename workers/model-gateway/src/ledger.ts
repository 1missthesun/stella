import { DurableObject } from "cloudflare:workers";
import type {
  GatewayCapabilityCloseRequest,
  GatewayCapabilityCloseResult,
} from "@stella/contracts/gateway/capability";
import { billingControl } from "./billing-control.js";
import { flushUsageOutbox } from "./usage-outbox.js";
import {
  LedgerStore,
  type LedgerReserveArgs,
  type LedgerReserveResult,
  type LedgerSettleArgs,
  type LedgerSettleResult,
} from "./ledger-store.js";

export class CapabilityLedger extends DurableObject<Env> {
  private store!: LedgerStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      this.store = new LedgerStore(ctx.storage);
      ctx.storage.sql.exec(
        "UPDATE results SET jti = (SELECT jti FROM ledger LIMIT 1) WHERE jti IS NULL",
      );
    });
  }

  async reserve(args: LedgerReserveArgs): Promise<LedgerReserveResult> {
    const result = this.store.reserveSync(args);
    await this.store.armAlarm();
    return result;
  }

  async close(args: GatewayCapabilityCloseRequest): Promise<GatewayCapabilityCloseResult> {
    const result = this.store.closeSync(args);
    await this.store.armAlarm();
    return result;
  }

  async settle(args: LedgerSettleArgs): Promise<LedgerSettleResult> {
    const jti = this.ctx.storage.sql
      .exec<{ jti: string }>("SELECT jti FROM ledger LIMIT 1")
      .toArray()[0]?.jti;
    if (jti === undefined) {
      if (args.usage) {
        this.store.enqueueUsageSync(args.usage);
        await this.store.armAlarm();
      }
      return { ok: false, spentMicroCents: 0, reservedMicroCents: 0, cached: false };
    }
    const settled = this.store.settleSync({ ...args, jti });
    if (args.usage) await this.store.armAlarm();
    return settled;
  }

  async alarm(): Promise<void> {
    this.store.expireSync();
    try {
      await flushUsageOutbox(this.store, billingControl(this.env));
    } finally {
      const empty =
        !this.store.hasPendingUsage() &&
        this.ctx.storage.sql
          .exec<{ count: number }>("SELECT COUNT(*) AS count FROM ledger")
          .one().count === 0;
      if (empty) {
        await this.ctx.storage.deleteAll();
        this.store = new LedgerStore(this.ctx.storage);
      } else {
        await this.store.rearmAfterAlarm();
      }
    }
  }
}
