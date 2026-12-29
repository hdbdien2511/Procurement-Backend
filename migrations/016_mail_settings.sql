-- QT-03: cấu hình kết nối Exchange (một dòng duy nhất), con trỏ nhận thư và trạng thái. Module review sở hữu.
CREATE TABLE review_mail_settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off','mock','ews','imap_smtp')),
  mail_address text NOT NULL DEFAULT '',
  username text NOT NULL DEFAULT '',
  domain text NOT NULL DEFAULT '',
  -- AES-256-GCM, khóa suy ra từ MAIL_SECRET_KEY. Không lưu mật khẩu rõ.
  password_enc text,
  ews_url text NOT NULL DEFAULT '',
  ews_auth text NOT NULL DEFAULT 'ntlm' CHECK (ews_auth IN ('ntlm','basic')),
  imap_host text NOT NULL DEFAULT '',
  imap_port int NOT NULL DEFAULT 993,
  imap_security text NOT NULL DEFAULT 'tls' CHECK (imap_security IN ('tls','starttls')),
  smtp_host text NOT NULL DEFAULT '',
  smtp_port int NOT NULL DEFAULT 587,
  smtp_security text NOT NULL DEFAULT 'starttls' CHECK (smtp_security IN ('tls','starttls')),
  ca_cert text NOT NULL DEFAULT '',
  poll_seconds int NOT NULL DEFAULT 60 CHECK (poll_seconds BETWEEN 30 AND 3600),
  max_message_mb int NOT NULL DEFAULT 70 CHECK (max_message_mb BETWEEN 1 AND 100),
  -- Vị trí đã đọc trong hộp thư và các thư đang chờ xử lý.
  cursor jsonb,
  last_poll_at timestamptz,
  last_poll_ok boolean,
  last_error text,
  last_received int NOT NULL DEFAULT 0,
  updated_by int REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
