-- Tab Roadmap: bản roadmap.md do quản trị hệ thống tải lên từ trình duyệt (một dòng).
CREATE TABLE roadmap_file (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  content text NOT NULL,
  uploaded_by int NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
