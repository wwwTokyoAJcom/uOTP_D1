-- uOTP initial schema
-- Deviations from docs/otp-d1-implementation-plan.md §6.1 are documented in docs/development-plan.md §1:
--   D1: UNIQUE(project_id,user_id) replaced by per-status partial unique indexes (ACTIVE + PENDING may coexist during reset)
--   D3: totp_credentials.last_request_id guards follow-up statements inside D1 batch()
--   D8: project_api_keys.key_hint, auth_logs.error_code, auth_logs user index

CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    issuer TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE','DISABLED')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE project_api_keys (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    key_hash TEXT NOT NULL UNIQUE,
    key_hint TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    revoked_at INTEGER
);
CREATE INDEX idx_keys_project ON project_api_keys(project_id);

CREATE TABLE totp_credentials (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    user_id TEXT NOT NULL,
    encrypted_secret TEXT NOT NULL,
    encryption_iv TEXT NOT NULL,
    key_version INTEGER NOT NULL DEFAULT 1,
    algorithm TEXT NOT NULL DEFAULT 'SHA1',
    digits INTEGER NOT NULL DEFAULT 6,
    period INTEGER NOT NULL DEFAULT 30,
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING','ACTIVE','DISABLED')),
    last_used_step INTEGER NOT NULL DEFAULT -1,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    last_request_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    pending_expires_at INTEGER,
    activated_at INTEGER,
    last_verified_at INTEGER
);
CREATE UNIQUE INDEX uq_cred_active
    ON totp_credentials(project_id, user_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX uq_cred_pending
    ON totp_credentials(project_id, user_id) WHERE status = 'PENDING';
CREATE INDEX idx_credentials_pending
    ON totp_credentials(status, pending_expires_at);
CREATE INDEX idx_credentials_project_user
    ON totp_credentials(project_id, user_id);

CREATE TABLE recovery_codes (
    id TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL
        REFERENCES totp_credentials(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    used_at INTEGER,
    UNIQUE(credential_id, code_hash)
);

CREATE TABLE auth_logs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    user_id TEXT,
    event TEXT NOT NULL,
    result TEXT NOT NULL,
    error_code TEXT,
    challenge_id TEXT,
    request_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX idx_logs_project_time ON auth_logs(project_id, created_at);
CREATE INDEX idx_logs_project_user_time ON auth_logs(project_id, user_id, created_at);
CREATE INDEX idx_logs_expiry ON auth_logs(created_at);
