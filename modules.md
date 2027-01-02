# Kiến trúc Modular Monolith

![Sơ đồ kiến trúc](architecture.svg)

Một ứng dụng, một PostgreSQL, chia module theo nghiệp vụ. `test/modules.test.js` kiểm các quy tắc dưới đây.

## 1. Module và bảng sở hữu

| Module | Phân hệ | Bảng | Cổng cho module khác (`index.js`) |
| :--- | :--- | :--- | :--- |
| `audit` | M0 | `audit_log` | `audit`, `actorsOf`, `entriesOf`, `hasActivity` |
| `identity` | M0 | `users`, `roles`, `user_roles`, `user_scopes`, `role_permissions`, `approval_limits`, `delegations`, `revoked_tokens` | xác thực, quyền, phạm vi, `businessUsers`, `rolesWithPermission` |
| `catalog` | M0 | `divisions`, `cost_codes`, `cost_centers`, `projects`, `division_cost_codes` (không còn đọc từ migration 064), `division_groups`, `currencies`, `main_items`, `main_item_moves` | `activeCodes`, `knownCodes`, `createCodes`, `fillBudgetLevel`, `mainItems`, `setMainItem`, `onMainItemRenamed`, `activeRates`, `priceLine` |
| `workflow` | M0 | `workflows`, `approvals` | `startFlow`, `advance`, `assertCanDecide`, `record`, `history`, `getOptions`, `previewSteps` |
| `platform` | M0 | `announcements`, `notice_mails`, `feedback`, `feedback_events`, `feedback_images`, `roadmap_marks`, `roadmap_file` | `announce` |
| `budget` | M1 | `budget_plans`, `budget_lines`, `budget_ledger`, `budget_adjustments`, `budget_applications`, `budget_plan_versions`, `budget_signed_files`, `budget_cycles`, `budget_actual_batches`, `budget_actuals`, `budget_forecasts`, `budget_forecast_lines`, `budget_payments`, `budget_references`, `budget_assignments`, `budget_attachments`, `budget_packages`, `budget_package_decisions`, `budget_number_changes` (chỉ ghi thêm) | `cancelRecord`, `reserve`, `recordChanges` |
| `suppliers` | M2 (gồm đánh giá NCC) | `supplier_groups`, `suppliers`, `supplier_divisions`, `supplier_evaluations`, `evaluation_raters`, `evaluation_criteria`, `supplier_list_cycles`, `supplier_list_packages`, `supplier_list_votes`, `supplier_list_submissions`, `supplier_list_items` | `assertSupplierApproved`, `cancelRecord` |
| `purchasing` | M3 Yêu cầu mua sắm (đợt 1) | `purchase_settings`, `purchase_requests` | `openProposalHolds` |
| `contracts` | Theo dõi hợp đồng (N15, một phần M5); đọc hồ sơ rà soát qua view `public_review_contracts` | `contract_records`, `contract_milestones`, `contract_reminders`, `contract_scans`, `contract_annual_reviews`, `contract_corrections` | - |
| `review` | QT-03 tiếp nhận và rà soát hồ sơ | `review_counters`, `review_cases`, `review_parts`, `review_files`, `review_templates`, `review_decisions`, `review_messages`, `review_mail_outbox`, `review_mail_inbound`, `review_mail_settings`, `review_rules`, `review_outcomes`, `review_rule_dismissed`, `review_negotiations`, `review_notifications`, `review_exports`, `review_settings` | `runJobs`, `pollMailIfDue` |

`review` gọi `budget.reserve` để giữ chỗ ngân sách khi tờ trình được duyệt; `budget` không gọi `review`. `review` dùng `workflow` cho bước phê duyệt trên hệ thống và `catalog` để quy đổi giá trị ra VND.

`src/shared/` chứa cấu hình, kết nối DB, lỗi HTTP, kho tệp (`storage.js`), quét mã độc (`scan.js`), kiểm tra tệp tải lên (`file-policy.js`, `upload.js`); không có bảng và không gọi module nào.
`src/app.js`, `src/records.js` và `src/flow-monitor.js` (tổng quan luồng, gọi `runningFlows` của `budget`, `suppliers`, `review`) là lớp lắp ráp.

## 2. Quy tắc

1. Module chỉ đọc, ghi bảng của mình.
2. Đọc dữ liệu của module khác qua view công khai: `public_users`, `public_divisions`, `public_cost_codes` (migration 013), `public_contracts` (migration 062), `public_main_items` (migration 069). Đổi tên Main Item: `budget` đăng ký `catalog.onMainItemRenamed` để đổi tên trong phân công, cùng giao dịch.
3. Ghi, hoặc đọc có logic, thì gọi hàm trong `index.js` của module sở hữu. Truyền kết nối `c` để chung một giao dịch.
4. Module khác chỉ được `require` file `index.js`. `routes.js` chỉ dành cho `app.js`.
5. Module nền tảng (M0) không phụ thuộc module nghiệp vụ. Module nghiệp vụ không gọi nhau vòng tròn.

Script vận hành (`seed`, `create-users`, `create-super-admin`, `migrate`) được ghi thẳng.

Test không đọc được tên bảng ghép động (`${table}`) và SQL viết từ khóa chữ thường: khi review cần để ý.

## 3. Thêm module mới (M3 đến M8, MI)

1. Tạo `src/modules/<tên>/` với `index.js` và `routes.js`.
2. Khai bảng của module vào `OWNS` trong `test/modules.test.js`; module nghiệp vụ thêm vào `BUSINESS`.
3. Cập nhật bảng ở mục 1.

## 4. Phụ thuộc giữa các module

```mermaid
flowchart TD
  budget --> catalog & workflow & identity & audit & platform
  suppliers --> workflow & identity & audit
  workflow --> identity & audit
  identity --> audit & workflow
  catalog --> identity & audit
  platform --> identity & audit
  audit --> identity
  review --> budget & purchasing & workflow & catalog & identity & audit
  purchasing --> budget & identity & audit
```

Mũi tên hai chiều (`identity` với `audit`, `workflow`) chỉ ở lớp route. Ở mức file không có vòng tròn.

## 5. Quan hệ dữ liệu

Đường nét đứt là tham chiếu sang module khác.

```mermaid
erDiagram
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : has
  users ||--o{ user_scopes : has
  roles ||--o{ role_permissions : grants
  roles ||--o{ approval_limits : limits
  users ||--o{ delegations : delegates

  cost_codes ||--o{ division_cost_codes : allows
  main_items ||--o{ cost_codes : groups
  cost_codes ||..o{ main_item_moves : "move log"
  divisions ||--o{ division_cost_codes : allows

  budget_plans ||--o{ budget_lines : contains
  budget_plans ||--o{ budget_plan_versions : snapshots
  budget_plans ||..o{ budget_number_changes : "lich su so"
  budget_plans ||--o{ budget_signed_files : "signed copy"
  budget_lines ||--o{ budget_ledger : posts
  budget_lines ||--o{ budget_adjustments : "source, target"

  budget_plans ||--o{ budget_assignments : delegates
  budget_plans ||--o{ budget_attachments : attaches
  budget_packages ||--o{ budget_package_decisions : records
  budget_packages ||--o{ budget_attachments : proves
  budget_actual_batches ||--o{ budget_actuals : loads
  budget_cycles ||..o{ budget_plans : "by year"
  budget_forecasts ||--o{ budget_forecast_lines : has
  divisions ||..o{ budget_plans : owns
  cost_codes ||..o{ budget_lines : codes
  cost_centers ||..o{ budget_lines : charges
  projects |o..o{ budget_lines : tags
  currencies ||..o{ budget_lines : prices
  users ||..o{ user_scopes : scoped
  divisions ||..o{ user_scopes : scoped

  supplier_groups ||--o{ supplier_groups : parent
  supplier_groups ||--o{ suppliers : groups
  supplier_groups ||--o{ evaluation_criteria : defines
  suppliers ||--o{ supplier_evaluations : rated
  suppliers ||--o{ supplier_divisions : listed
  supplier_list_cycles ||--o{ supplier_list_submissions : collects
  supplier_list_submissions ||--o{ supplier_list_items : snapshots
  suppliers ||--o{ supplier_list_items : listed_in
  supplier_list_packages |o--o{ supplier_list_submissions : bundles
  supplier_list_packages ||--o{ supplier_list_votes : votes
  supplier_evaluations ||--o{ evaluation_raters : invites
  divisions ||..o{ supplier_divisions : keeps
  users ||..o{ evaluation_raters : rates

  review_cases ||--o{ review_parts : has
  review_cases ||--o{ review_files : versions
  review_cases ||--o{ review_messages : thread
  review_parts ||--o{ review_decisions : decides
  review_templates |o--o{ review_decisions : uses
  review_cases |o--o{ review_mail_outbox : sends
  review_cases |o--o{ review_mail_inbound : receives
  users |o..o{ review_mail_settings : configures
  users ||..o{ review_cases : requests
  users |o..o{ review_parts : assigned
  divisions |o..o{ review_cases : from
```

`approvals` và `audit_log` trỏ tới hồ sơ bằng cặp loại, mã nên không có khóa ngoại tới hồ sơ.
