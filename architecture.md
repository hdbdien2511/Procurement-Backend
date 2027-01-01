# Luồng lập, kiểm soát và phê duyệt ngân sách

Tài liệu mô tả đúng những gì mã nguồn đang làm (2026-12-28). Phần của quy trình QT-02 chưa làm nằm ở mục 8.

Ký hiệu: **L** = Lập, **KS** = Kiểm soát, **PD** = Phê duyệt.

## 1. Toàn cảnh

```mermaid
flowchart LR
  L["L: Phòng ban lập phiếu<br/>(nhập tay hoặc nạp file)"] --> KS["KS: Trưởng đơn vị"]
  KS --> PD["PD: FAD ngân sách"]
  PD --> CHO["Đã duyệt,<br/>chờ áp dụng"]
  CHO --> NGOAI["TGĐ và ĐHĐCĐ phê duyệt<br/>(ngoài hệ thống)"]
  NGOAI --> AD["FAD bấm<br/>Áp dụng chính thức"]
  AD --> BC["Budget Control"]
  BC --> DC["Điều chỉnh, điều chuyển,<br/>bổ sung"]
  DC --> BC
```

## 2. Luồng chi tiết của một phiếu dự toán

```mermaid
sequenceDiagram
  autonumber
  actor L as Người lập
  actor KS as Trưởng đơn vị
  actor FAD as FAD ngân sách
  participant HT as Hệ thống

  L->>HT: Lập phiếu (Nháp)
  L->>HT: Gửi duyệt
  HT->>HT: Kiểm mã, chụp lại các bước duyệt (Chờ duyệt)
  KS->>HT: Kiểm soát
  alt Trả lại (bắt buộc ghi nhận xét)
    HT->>HT: Lưu bản v1, v2...
    HT-->>L: Trả lại để sửa và gửi lại
  else Đồng ý
    FAD->>HT: Phê duyệt
    alt Trả lại
      HT-->>L: Trả lại, lưu phiên bản
    else Đồng ý
      HT->>HT: Đã duyệt (chưa vào Budget Control)
    end
  end
  Note over FAD,HT: Chờ TGĐ, ĐHĐCĐ phê duyệt ngoài hệ thống
  alt Cấp trên yêu cầu sửa
    FAD->>HT: Mở điều chỉnh (ghi lý do)
    HT-->>L: Trả lại, lưu phiên bản
  else Được thông qua
    FAD->>HT: Áp dụng chính thức (nhập số văn bản)
    HT->>HT: Hiệu lực, ghi sổ biến động, đăng thông báo
  end
```

## 3. Trạng thái phiếu

```mermaid
stateDiagram-v2
  state "Nháp" as DRAFT
  state "Chờ duyệt" as PENDING
  state "Trả lại" as RETURNED
  state "Đã duyệt" as APPROVED
  state "Hiệu lực" as ACTIVE
  state "Đã hủy" as CANCELLED

  [*] --> DRAFT: Lập, nạp file, kế thừa
  DRAFT --> PENDING: Gửi duyệt
  RETURNED --> PENDING: Gửi lại
  PENDING --> PENDING: Qua một bước, còn bước sau
  PENDING --> RETURNED: Trả lại
  PENDING --> APPROVED: Qua bước cuối
  APPROVED --> RETURNED: FAD mở điều chỉnh
  APPROVED --> ACTIVE: FAD áp dụng chính thức
  DRAFT --> CANCELLED: ADMIN hủy hồ sơ lỗi
  PENDING --> CANCELLED: ADMIN hủy hồ sơ lỗi
  RETURNED --> CANCELLED: ADMIN hủy hồ sơ lỗi
  ACTIVE --> [*]
```

| Thao tác | Ai làm (mặc định) | Khi phiếu đang |
| :--- | :--- | :--- |
| Lập, sửa, gửi | `REQUESTER`, `FAD_BUDGET` | Nháp, Trả lại |
| Xóa | Người có quyền lập | Nháp, Trả lại và chưa có phiên bản |
| Kiểm soát, phê duyệt | `BUDGET_OWNER`, `FAD_BUDGET` theo cấu hình | Chờ duyệt |
| Mở điều chỉnh | `FAD_BUDGET` | Đã duyệt |
| Áp dụng chính thức | `FAD_BUDGET` | Đã duyệt (cả năm, nhiều phiếu một lần) |
| Hủy hồ sơ lỗi | `ADMIN` | Nháp, Chờ duyệt, Trả lại |

## 4. Quy tắc kiểm soát

| Quy tắc | Nội dung |
| :--- | :--- |
| Không tự duyệt | Người lập hoặc đã sửa phiếu không được duyệt phiếu đó. Ngoại lệ: GĐNV được tự làm bước Kiểm soát phiếu mình lập, bằng vai trò của chính mình (không qua ủy quyền) |
| Không duyệt hai bước | Một người chỉ xử lý một bước trên một phiếu |
| Phạm vi | `REQUESTER`, `BUDGET_OWNER` chỉ thao tác trên Phòng ban được gán |
| Hạn mức | Vai trò có hạn mức không phê duyệt được phiếu vượt hạn mức |
| Ủy quyền | Người được ủy quyền duyệt thay; không có quyền lập hay sửa |
| Quản trị | `SUPER_ADMIN`, `ADMIN` không lập, không duyệt số liệu |
| Một phiếu mỗi năm | Mỗi Phòng ban một phiếu cho mỗi năm (không tính phiếu đã hủy) |
| Mã chi phí | Phòng ban đã khai danh sách mã thì chỉ dùng mã trong đó |

## 5. Cấu hình luồng duyệt

`ADMIN` sửa ở trang **Luồng phê duyệt**: thêm bớt bước, chọn vai trò, loại Kiểm soát hoặc Phê duyệt, ngưỡng tiền. Luôn cần ít nhất một bước Phê duyệt không đặt ngưỡng. Phiếu đã gửi giữ nguyên các bước lúc gửi.

## 6. Sau khi áp dụng

```mermaid
flowchart LR
  A["Dự toán<br/>(áp dụng + điều chỉnh)"] --> C["Còn lại = Dự toán - Tạm giữ - Thực chi"]
  R["Tạm giữ"] --> C
  T["Thực chi"] --> C
  DN["Đề nghị điều chỉnh<br/>(Bổ sung, Điều chuyển, Giảm)"] --> KD{"Duyệt<br/>(mặc định FAD)"}
  KD -- Đồng ý --> A
  KD -- Từ chối --> X["Không đổi số liệu"]
```

Tạm giữ và Thực chi hiện chỉ ghi thử ở trang Sổ biến động; quy trình mua sắm chưa làm.

## 7. Nơi xem trong mã

| Phần | File |
| :--- | :--- |
| Quy tắc duyệt, các bước | `src/modules/workflow/engine.js` |
| Phiếu dự toán, tổng hợp, áp dụng | `src/modules/budget/plans.js`, `src/modules/budget/consolidate.js` |
| Điều chỉnh | `src/modules/budget/adjustments.js` |
| Budget Control, sổ biến động | `src/modules/budget/control.js`, `src/modules/budget/ledger.js` |
| Hủy hồ sơ lỗi | `src/records.js` |
| Quyền | `src/modules/identity/permissions.js` |

## 8. Chưa làm so với QT-02

- Kỳ ngân sách, timeline, nhắc hạn, cờ trễ hạn.
- Phiên bản Model và bước Phòng ban xác nhận số liệu Yes/No.
- HRD và khối chuyên môn thẩm định; kế hoạch kinh doanh; tệp đính kèm.
- Cập nhật kết quả kinh doanh cuối năm, đồng bộ SUN và HRIS, gửi email.
