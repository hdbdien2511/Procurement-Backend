-- Ảnh chụp thay đổi của hợp đồng đã ký (tính một lần) và đề xuất quy tắc đã bỏ qua.
CREATE TABLE review_outcomes (
  case_id int PRIMARY KEY REFERENCES review_cases(id),
  data jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE review_rule_dismissed (
  key varchar(300) PRIMARY KEY,
  dismissed_by int NOT NULL REFERENCES users(id),
  dismissed_at timestamptz NOT NULL DEFAULT now()
);
