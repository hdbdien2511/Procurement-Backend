-- Xử lý báo lỗi: người xử lý, kết quả, lịch sử trao đổi. Giữ cột admin_note để bản trước vẫn chạy được.
ALTER TABLE feedback DROP CONSTRAINT feedback_status_check;
ALTER TABLE feedback
  ADD CONSTRAINT feedback_status_check CHECK (status IN ('NEW','IN_PROGRESS','NEED_INFO','RESOLVED','REJECTED','CLOSED')),
  ADD COLUMN assignee_id int REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN resolution_type text CHECK (resolution_type IN ('FIXED','GUIDED','DUPLICATE','NOT_A_BUG','WONT_FIX')),
  ADD COLUMN resolution text,
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN version int NOT NULL DEFAULT 1;

CREATE TABLE feedback_events (
  id serial PRIMARY KEY,
  feedback_id int NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  actor_id int REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('CREATED','COMMENT','STATUS','ASSIGN')),
  from_status text,
  to_status text,
  body text,
  internal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feedback_events_feedback ON feedback_events (feedback_id, id);

-- Dữ liệu cũ
INSERT INTO feedback_events (feedback_id, actor_id, kind, to_status, created_at)
  SELECT id, created_by, 'CREATED', 'NEW', created_at FROM feedback ORDER BY id;
INSERT INTO feedback_events (feedback_id, kind, body, created_at)
  SELECT id, 'COMMENT', admin_note, updated_at FROM feedback WHERE admin_note IS NOT NULL ORDER BY id;
UPDATE feedback SET resolution = admin_note, resolved_at = updated_at WHERE status IN ('RESOLVED','CLOSED');
UPDATE feedback SET closed_at = updated_at WHERE status = 'CLOSED';
