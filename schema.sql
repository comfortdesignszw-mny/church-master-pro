-- Church Master Pro - Cloudflare D1 (SQLite) Multi-Tenant Schema
-- Database Name: church-master-pro
-- Database ID: 14261a7e-4fab-4853-8dc9-68708d34ce18

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  branch TEXT DEFAULT '',
  district TEXT DEFAULT '',
  province TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  address TEXT DEFAULT '',
  email TEXT DEFAULT '',
  venue TEXT DEFAULT '',
  logo TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  username TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'secretary', 'finance_secretary', 'accountant', 'welfare_officer', 'standard')),
  profile_image TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  position TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_pin INTEGER NOT NULL DEFAULT 0,
  pin_length INTEGER DEFAULT NULL,
  pin_updated_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, username)
);

CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  rate_key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  locked_until INTEGER DEFAULT NULL,
  lock_level INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pin_resets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  reset_type TEXT NOT NULL CHECK(reset_type IN ('first_login_reset', 'first_login_kept', 'user_self_change', 'admin_reset')),
  initiated_by_user_id TEXT DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('pending', 'completed')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pin_resets_tenant_user ON pin_resets(tenant_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS members (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  position TEXT DEFAULT '',
  gender TEXT DEFAULT 'Male',
  member_group TEXT DEFAULT 'Adult',
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  address TEXT DEFAULT '',
  dob TEXT DEFAULT '',
  contribution_eligible INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_members_tenant_updated ON members(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS events (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  venue TEXT DEFAULT '',
  date TEXT DEFAULT '',
  end_date TEXT DEFAULT '',
  time TEXT DEFAULT '',
  expected_contribution REAL NOT NULL DEFAULT 0,
  reminder_set INTEGER NOT NULL DEFAULT 0,
  rsvps_json TEXT DEFAULT '{}',
  category TEXT DEFAULT 'Service',
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_events_tenant_updated ON events(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS transactions (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
  category TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  event_sync_id TEXT DEFAULT NULL,
  member_sync_id TEXT DEFAULT NULL,
  family_member_sync_ids_json TEXT DEFAULT '[]',
  family_label TEXT DEFAULT '',
  date TEXT NOT NULL,
  notes TEXT DEFAULT '',
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_transactions_tenant_updated ON transactions(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS settings_church (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT DEFAULT '',
  logo TEXT DEFAULT '',
  branch TEXT DEFAULT '',
  district TEXT DEFAULT '',
  province TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  address TEXT DEFAULT '',
  email TEXT DEFAULT '',
  venue TEXT DEFAULT '',
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_settings_church_tenant_updated ON settings_church(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS bible_interactions (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  version TEXT NOT NULL,
  book TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  verse INTEGER NOT NULL,
  type TEXT NOT NULL,
  color TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_bible_interactions_tenant_updated ON bible_interactions(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS study_notes (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  raw_content TEXT DEFAULT '',
  html_content TEXT DEFAULT '',
  linked_verses_json TEXT DEFAULT '[]',
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_study_notes_tenant_updated ON study_notes(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS study_topics (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  category TEXT DEFAULT '',
  verses_json TEXT DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_study_topics_tenant_updated ON study_topics(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS reading_progress (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  group_name TEXT NOT NULL,
  topic_sync_id TEXT NOT NULL,
  completed_verses_json TEXT DEFAULT '[]',
  progress_percent INTEGER NOT NULL DEFAULT 0,
  last_updated TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_reading_progress_tenant_updated ON reading_progress(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS settings_personal (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT DEFAULT '',
  name TEXT DEFAULT '',
  profile_image TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  position TEXT DEFAULT '',
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_settings_personal_tenant_updated ON settings_personal(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS bible_versions (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  version_abbreviation TEXT NOT NULL,
  version_name TEXT NOT NULL,
  language TEXT DEFAULT 'English',
  books_json TEXT DEFAULT '{}',
  chunk_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_bible_versions_tenant_updated ON bible_versions(tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS bible_version_chunks (
  tenant_id TEXT NOT NULL,
  version_sync_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  chunk_data TEXT NOT NULL,
  PRIMARY KEY (tenant_id, version_sync_id, chunk_index)
);

CREATE TABLE IF NOT EXISTS server_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS church_notices (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  heading TEXT NOT NULL,
  body TEXT NOT NULL,
  banner_image TEXT DEFAULT '',
  attachments_json TEXT DEFAULT '[]',
  tagged_users_json TEXT DEFAULT '[]',
  likes_json TEXT DEFAULT '[]',
  author_user_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL,
  author_avatar TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  edited_at TEXT DEFAULT NULL,
  edited_by_user_id TEXT DEFAULT NULL,
  edited_by_name TEXT DEFAULT NULL,
  edited_by_role TEXT DEFAULT NULL,
  is_admin_edited INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_church_notices_tenant_updated ON church_notices(tenant_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_church_notices_tenant_created ON church_notices(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS notice_replies (
  sync_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  notice_sync_id TEXT NOT NULL,
  body TEXT NOT NULL,
  tagged_users_json TEXT DEFAULT '[]',
  author_user_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL,
  author_avatar TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (tenant_id, sync_id)
);

CREATE INDEX IF NOT EXISTS idx_notice_replies_tenant_updated ON notice_replies(tenant_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_notice_replies_notice ON notice_replies(tenant_id, notice_sync_id);

