-- Kết quả đàm phán do người rà soát nhập, dùng để quy ra lợi ích.
CREATE TABLE review_negotiations (
  case_id int PRIMARY KEY REFERENCES review_cases(id),
  data jsonb NOT NULL,
  updated_by int NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
