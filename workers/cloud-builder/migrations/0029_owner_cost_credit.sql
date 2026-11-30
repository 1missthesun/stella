-- Spend that prepaid usage credit paid for. from_credit is the part of
-- owner_cost_daily.charged drawn from the owner's credit balance, so a Free
-- owner who bought credit no longer reads as a Free owner past its allowance.
-- Rows exported before this column existed keep 0. Money is micro-cents.
ALTER TABLE owner_cost_daily ADD COLUMN from_credit INTEGER NOT NULL DEFAULT 0;

-- Each owner's billing account as of its last cost export
-- (src/owner-store/domains/billing-costs.ts), for the cross-owner cost report.
-- credit_purchased includes admin grants; credit_granted is that granted part.
CREATE TABLE owner_billing_state (
  owner_id TEXT PRIMARY KEY,
  plan TEXT NOT NULL,
  usage_mode TEXT NOT NULL,
  subscription_status TEXT NOT NULL,
  credit_balance INTEGER NOT NULL,
  credit_purchased INTEGER NOT NULL,
  credit_granted INTEGER NOT NULL,
  credit_consumed INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
