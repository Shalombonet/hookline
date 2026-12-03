-- This migration tracks retry cycles while preserving earlier delivery attempts.
ALTER TABLE deliveries
  ADD COLUMN replay_count integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT deliveries_replay_count_nonnegative CHECK (replay_count >= 0);

ALTER TABLE delivery_attempts
  ADD COLUMN replay_number integer NOT NULL DEFAULT 0;

ALTER TABLE delivery_attempts
  DROP CONSTRAINT delivery_attempts_number_unique,
  ADD CONSTRAINT delivery_attempts_replay_attempt_unique
    UNIQUE (delivery_id, replay_number, attempt_number);
