-- Free's one-time allowance is one per computer: which account each computer key gave it to.
-- key_hash is "m:" + a hash of the OS machine id, or "d:" + the device key hash.
-- A deleted account's claims stay, with owner_id 'deleted'.
CREATE TABLE free_computers (
  key_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL
);
CREATE INDEX free_computers_owner ON free_computers (owner_id);
