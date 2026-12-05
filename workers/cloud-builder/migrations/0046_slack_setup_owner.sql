-- The Stella account a Crew workspace's repo setup (repos, rules, GitHub connections, channel and thread
-- repos) belongs to. It stays set while the workspace is disconnected (owner_id NULL), so reconnecting the
-- same account keeps the setup and only connecting a different account purges it (src/slack/store.ts).
ALTER TABLE slack_installations ADD COLUMN setup_owner_id TEXT;

UPDATE slack_installations SET setup_owner_id = owner_id;
