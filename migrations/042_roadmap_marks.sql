-- Tab Roadmap: quản trị hệ thống báo "Đã làm" cho một việc trong roadmap.md.
CREATE TABLE roadmap_marks (
  code text PRIMARY KEY,
  -- Nội dung cần làm lúc báo; tệp đổi nội dung thì lời báo hết hiệu lực.
  ask text NOT NULL,
  done_by int NOT NULL REFERENCES users(id),
  done_at timestamptz NOT NULL DEFAULT now()
);
