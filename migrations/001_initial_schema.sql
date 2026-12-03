-- This migration creates the core Hookline tables and their query indexes.
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lowercase CHECK (email = lower(email)),
  CONSTRAINT users_email_unique UNIQUE (email)
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name text NOT NULL,
  key_prefix varchar(8) NOT NULL,
  key_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT api_keys_prefix_length CHECK (char_length(key_prefix) = 8),
  CONSTRAINT api_keys_hash_unique UNIQUE (key_hash)
);

CREATE TABLE endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  url text NOT NULL,
  description text,
  event_types text[] NOT NULL DEFAULT '{}',
  secret_encrypted text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  type text NOT NULL,
  payload jsonb NOT NULL,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  endpoint_id uuid NOT NULL REFERENCES endpoints (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  attempt_count integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status_code integer,
  last_error text,
  locked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deliveries_status_check CHECK (status IN ('pending', 'processing', 'succeeded', 'failed')),
  CONSTRAINT deliveries_attempt_count_nonnegative CHECK (attempt_count >= 0)
);

CREATE TABLE delivery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES deliveries (id) ON DELETE CASCADE,
  attempt_number integer NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  duration_ms integer,
  status_code integer,
  response_snippet text,
  error text,
  CONSTRAINT delivery_attempts_number_positive CHECK (attempt_number > 0),
  CONSTRAINT delivery_attempts_duration_nonnegative CHECK (duration_ms IS NULL OR duration_ms >= 0),
  CONSTRAINT delivery_attempts_number_unique UNIQUE (delivery_id, attempt_number)
);

CREATE INDEX projects_user_id_idx ON projects (user_id);
CREATE INDEX api_keys_project_id_idx ON api_keys (project_id);
CREATE INDEX api_keys_key_prefix_idx ON api_keys (key_prefix);
CREATE INDEX endpoints_project_id_idx ON endpoints (project_id);
CREATE INDEX endpoints_project_enabled_idx ON endpoints (project_id, enabled);
CREATE INDEX endpoints_event_types_idx ON endpoints USING gin (event_types);
CREATE INDEX events_project_id_idx ON events (project_id);
CREATE INDEX events_project_created_at_idx ON events (project_id, created_at DESC);
CREATE UNIQUE INDEX events_project_idempotency_key_idx
  ON events (project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX deliveries_event_id_idx ON deliveries (event_id);
CREATE INDEX deliveries_endpoint_id_idx ON deliveries (endpoint_id);
CREATE INDEX deliveries_status_next_attempt_idx ON deliveries (status, next_attempt_at);
CREATE INDEX deliveries_status_locked_at_idx ON deliveries (status, locked_at);
CREATE INDEX delivery_attempts_delivery_id_idx ON delivery_attempts (delivery_id);
