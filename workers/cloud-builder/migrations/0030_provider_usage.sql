-- What a provider itself says we have spent, read hourly
-- (src/billing/provider-usage.ts), so recorded costs can be checked against
-- the provider's own figure. usage_usd is the provider's running total at
-- `at`; the spend between two readings is their difference.
CREATE TABLE provider_usage (
  provider TEXT NOT NULL,
  at INTEGER NOT NULL,
  usage_usd REAL NOT NULL,
  PRIMARY KEY (provider, at)
);
