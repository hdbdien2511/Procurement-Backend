-- Hạn xử lý rà soát và ngày nghỉ của công ty, chỉnh trên app. Một dòng; chưa lưu thì dùng mặc định trong mã.
CREATE TABLE review_settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  sla_days_to_trinh int NOT NULL DEFAULT 3 CHECK (sla_days_to_trinh BETWEEN 1 AND 30),
  sla_days_hop_dong int NOT NULL DEFAULT 5 CHECK (sla_days_hop_dong BETWEEN 1 AND 30),
  sla_days_phu_luc int NOT NULL DEFAULT 3 CHECK (sla_days_phu_luc BETWEEN 1 AND 30),
  remind_after_days int NOT NULL DEFAULT 3 CHECK (remind_after_days BETWEEN 1 AND 30),
  holidays date[] NOT NULL DEFAULT '{}',
  updated_by int REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
