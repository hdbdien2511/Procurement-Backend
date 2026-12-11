ALTER TABLE users
  ADD COLUMN failed_attempts int NOT NULL DEFAULT 0,
  ADD COLUMN locked_until timestamptz,
  ADD COLUMN password_changed_at timestamptz;

ALTER TABLE divisions ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE cost_codes ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE cost_centers ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE projects ADD COLUMN active boolean NOT NULL DEFAULT true;
