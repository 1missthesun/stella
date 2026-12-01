-- Replies people reported from a chat (Google Play's AI-generated content policy). They share
-- feedback's sender, rate limits, inbox email and erasure; `kind` tells them apart.
ALTER TABLE feedback ADD COLUMN kind TEXT NOT NULL DEFAULT 'feedback';
ALTER TABLE feedback ADD COLUMN conversation_id TEXT;
ALTER TABLE feedback ADD COLUMN message_id TEXT;
ALTER TABLE feedback ADD COLUMN reason TEXT;
ALTER TABLE feedback ADD COLUMN reported_text TEXT;

CREATE INDEX feedback_kind ON feedback (kind, created_at);
