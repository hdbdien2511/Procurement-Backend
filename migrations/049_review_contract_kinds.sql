-- Loại hợp đồng của hồ sơ; quy tắc chỉ áp cho loại liên quan (rỗng là mọi loại).
ALTER TABLE review_cases ADD COLUMN contract_kind varchar(20), ADD COLUMN contract_kind_by int REFERENCES users(id);
ALTER TABLE review_rules ADD COLUMN contract_kinds text[] NOT NULL DEFAULT '{}';

UPDATE review_rules SET contract_kinds = '{MUA_HANG,PHAN_MEM,DICH_VU,THI_CONG}' WHERE code IN ('A4', 'C4') AND updated_by IS NULL;
UPDATE review_rules SET contract_kinds = '{MUA_HANG,PHAN_MEM,DICH_VU,THI_CONG,TU_VAN,SU_KIEN,NHAN_SU}' WHERE code IN ('A3', 'A6') AND updated_by IS NULL;
UPDATE review_rules SET contract_kinds = '{MUA_HANG,PHAN_MEM,DICH_VU,THI_CONG,TU_VAN,SU_KIEN,NHAN_SU,SAAS,THUE_MAT_BANG}' WHERE code IN ('A1', 'A2', 'A5', 'A7', 'B1', 'B2', 'B3', 'B5', 'B6', 'C1', 'C1B', 'C3', 'C5', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'G1', 'H6', 'H8', 'E1', 'E8') AND updated_by IS NULL;
