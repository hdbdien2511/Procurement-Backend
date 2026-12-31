-- Đợt A: trao đổi theo chuỗi có trạng thái, thông báo trong app, bản ký cuối của hợp đồng.
ALTER TABLE review_messages
  ADD COLUMN parent_id int REFERENCES review_messages(id),
  ADD COLUMN status text NOT NULL DEFAULT 'NOTE' CHECK (status IN ('NOTE','OPEN','RESOLVED')),
  ADD COLUMN kind text NOT NULL DEFAULT 'CHAT' CHECK (kind IN ('CHAT','SUMMARY')),
  ADD COLUMN mentions int[] NOT NULL DEFAULT '{}',
  ADD COLUMN resolved_by int REFERENCES users(id),
  ADD COLUMN resolved_at timestamptz;

CREATE TABLE review_notifications (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id),
  case_id int REFERENCES review_cases(id),
  title text NOT NULL,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_notifications_user ON review_notifications (user_id, id DESC);

ALTER TABLE review_cases DROP CONSTRAINT review_cases_status_check;
ALTER TABLE review_cases ADD CONSTRAINT review_cases_status_check
  CHECK (status IN ('MOI_NHAN','DANG_REVIEW','CHO_BO_SUNG','DAT_YEU_CAU','CHO_DUYET','TU_CHOI','DA_HUY','DA_GOP','DA_KY_DUYET','KHONG_DUYET','HOAN_TAT'));
UPDATE review_cases SET status = 'HOAN_TAT'
  WHERE status = 'DA_KY_DUYET' AND confirmed_at IS NOT NULL AND doc_type IN ('HOP_DONG','PHU_LUC');
