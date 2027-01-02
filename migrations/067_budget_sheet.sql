-- Bảng lập ngân sách dạng Excel: tệp Payment, ngân sách năm trước và các cột nhập tay của FAD, Khối.
-- sheet: {payForecast, basis, outlook: [3 số], khoiAmount, khoiFactors, khoiComment}.
ALTER TABLE budget_forecast_lines ADD COLUMN sheet jsonb NOT NULL DEFAULT '{}';

CREATE TABLE budget_payments (
  year int NOT NULL,
  month int NOT NULL CHECK (month BETWEEN 1 AND 12),
  division text NOT NULL,
  cost_code text NOT NULL,
  amount numeric(20,2) NOT NULL
);
CREATE INDEX idx_budget_payments ON budget_payments (year, division);

-- year: năm của ngân sách gốc/điều chỉnh. prior_actual: thực chi của năm liền trước year.
CREATE TABLE budget_references (
  year int NOT NULL,
  division text NOT NULL,
  cost_code text NOT NULL,
  original numeric(20,2) NOT NULL DEFAULT 0,
  adjustment numeric(20,2) NOT NULL DEFAULT 0,
  prior_actual numeric(20,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (year, division, cost_code)
);
