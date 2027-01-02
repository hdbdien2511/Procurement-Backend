-- Forecast ngân sách FAD lập trước khi phát hành: ước cả năm trước từ thực chi, rồi đề xuất số năm lập.
-- forecast_settings: {ratePct, groupRates: {HWM: 7}, months, spreadPct}. Bỏ trống thì dùng mặc định trong mã.
ALTER TABLE budget_cycles ADD COLUMN forecast_settings jsonb NOT NULL DEFAULT '{}';

CREATE TABLE budget_forecasts (
  year int NOT NULL,
  division text NOT NULL,
  cost_center text NOT NULL,
  last_month int NOT NULL DEFAULT 0,
  actual_batch int NOT NULL DEFAULT 0,
  settings jsonb NOT NULL DEFAULT '{}',
  decision text CHECK (decision IN ('RETURNED', 'REJECTED')),
  decision_reason text,
  decided_by int,
  decided_at timestamptz,
  PRIMARY KEY (year, division)
);

-- actuals: 12 số thực chi năm trước tại lúc tính. estimate: ước cả năm trước. amount: forecast năm lập.
CREATE TABLE budget_forecast_lines (
  year int NOT NULL,
  division text NOT NULL,
  cost_code text NOT NULL,
  expense_type text NOT NULL DEFAULT 'BAU',
  actuals numeric(20,2)[] NOT NULL,
  method text CHECK (method IN ('AVERAGE', 'NONE', 'MANUAL')),
  months int,
  rate_pct numeric(7,2),
  manual_estimate numeric(20,2),
  override_amount numeric(20,2),
  estimate numeric(20,2) NOT NULL DEFAULT 0,
  amount numeric(20,2) NOT NULL DEFAULT 0,
  note text,
  comment text,
  excluded boolean NOT NULL DEFAULT false,
  edited_by int,
  edited_at timestamptz,
  PRIMARY KEY (year, division, cost_code, expense_type),
  FOREIGN KEY (year, division) REFERENCES budget_forecasts (year, division) ON DELETE CASCADE
);
