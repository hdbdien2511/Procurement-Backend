-- Hợp đồng, phụ lục liên kết tờ trình nguồn. Tờ trình có thể còn đang rà soát (chạy song song).
ALTER TABLE review_cases ADD COLUMN source_case_id int REFERENCES review_cases(id);
