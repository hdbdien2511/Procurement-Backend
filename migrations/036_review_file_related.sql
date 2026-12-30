-- Tách tệp cần rà soát và tệp liên quan. Tệp đã có được coi là tệp cần rà soát.
ALTER TABLE review_files ADD COLUMN related boolean NOT NULL DEFAULT false;
