-- Logging in on the website opens the SAZO Garage / SAZO Inspect app already signed in (5 Dec 2026): the website
-- asks for a one-time code for the signed-in person, and the app swaps it for its own session. A code works once,
-- within a minute; only its hash is kept.
CREATE TABLE iam.app_handoffs (
  code_hash   text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES iam.users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX ON iam.app_handoffs (user_id, created_at DESC);

ALTER TABLE iam.login_attempts DROP CONSTRAINT login_attempts_method_check;
ALTER TABLE iam.login_attempts ADD CONSTRAINT login_attempts_method_check CHECK (method IN ('password', 'phone_code', 'google', 'second_step', 'app_handoff'));
