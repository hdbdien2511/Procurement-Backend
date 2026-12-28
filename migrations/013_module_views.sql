-- Modular monolith: phần dữ liệu một module công bố cho module khác đọc. Ghi vẫn chỉ qua module sở hữu.
CREATE VIEW public_users AS SELECT id, full_name, active FROM users;
CREATE VIEW public_divisions AS SELECT code, name, group_name, active FROM divisions;
CREATE VIEW public_cost_codes AS SELECT code, name, expense_type, budget_level, active FROM cost_codes;
