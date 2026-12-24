-- PHOTO BOOTH SAAS FULL SYSTEM - DATABASE SCHEMA (SQLite / Production Compatible)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator', -- 'super_admin', 'business_admin', 'operator'
  status TEXT NOT NULL DEFAULT 'active', -- 'active', 'suspended', 'inactive'
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  brand_config_json TEXT DEFAULT '{}',
  agent_key TEXT,
  status TEXT NOT NULL DEFAULT 'active', -- 'active', 'trial', 'suspended'
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'operator', -- 'business_admin', 'operator'
  operator_pin TEXT DEFAULT '1234',
  status TEXT NOT NULL DEFAULT 'active',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  billing_type TEXT NOT NULL, -- 'monthly', 'yearly', 'per_event'
  price INTEGER NOT NULL, -- in IDR
  currency TEXT NOT NULL DEFAULT 'IDR',
  entitlements_json TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending', 'active', 'trial', 'grace_period', 'expired'
  starts_at DATETIME,
  ends_at DATETIME,
  trial_until DATETIME,
  grace_until DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  amount INTEGER NOT NULL,
  unique_reference TEXT UNIQUE NOT NULL, -- e.g. INV-202610-3829
  bank_account TEXT NOT NULL DEFAULT 'BCA 8720192837 a/n PT Photobooth Indonesia',
  status TEXT NOT NULL DEFAULT 'pending_payment', -- 'pending_payment', 'submitted', 'under_review', 'approved', 'rejected', 'expired'
  due_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payment_proofs (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  review_status TEXT NOT NULL DEFAULT 'submitted', -- 'submitted', 'approved', 'rejected'
  reviewer_id TEXT REFERENCES users(id),
  reviewed_at DATETIME,
  reason TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  hardware_id_hash TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'windows', -- 'windows', 'macos', 'simulator'
  status TEXT NOT NULL DEFAULT 'active', -- 'active', 'offline', 'disabled'
  last_seen_at DATETIME,
  app_version TEXT DEFAULT '2.0.0',
  capabilities_json TEXT DEFAULT '{"camera":true,"printer":true,"ai":true,"touchscreen":true}',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', -- 'draft', 'active', 'completed', 'archived'
  timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  config_version INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  access_code TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published', -- 'draft', 'published', 'archived'
  width INTEGER NOT NULL DEFAULT 1200, -- px
  height INTEGER NOT NULL DEFAULT 1800, -- px
  dpi INTEGER NOT NULL DEFAULT 300,
  orientation TEXT NOT NULL DEFAULT 'portrait', -- 'portrait', 'landscape', 'strip', 'square'
  paper_size TEXT NOT NULL DEFAULT '4R', -- '4R', '5R', '2x6', '4x4'
  qr_position TEXT NOT NULL DEFAULT 'bottom-right', -- 'bottom-right', 'bottom-left', 'top-right', 'top-left', 'none'
  qr_coords_json TEXT NOT NULL DEFAULT '[]', -- Custom 1 or 2 draggable QR overlays [{id, x, y, size}]
  shots_mode TEXT NOT NULL DEFAULT 'event', -- 'event', 'slots', or '1'..'10'
  booth_mode TEXT NOT NULL DEFAULT 'kiosk', -- 'kiosk', 'mingle', 'both'
  current_version_id TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS template_versions (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  image_storage_key TEXT NOT NULL,
  slots_json TEXT NOT NULL DEFAULT '[]', -- Detected/Manual photo slots [{id, pose_index, x, y, width, height, rotation}]
  layers_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  published_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS guest_passes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  opaque_token_hash TEXT NOT NULL,
  token_plain TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active', -- 'active', 'revoked', 'expired'
  issued_via TEXT NOT NULL DEFAULT 'booth', -- 'booth', 'batch', 'registration'
  expires_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS photo_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id),
  guest_pass_id TEXT REFERENCES guest_passes(id) ON DELETE SET NULL,
  mode TEXT NOT NULL DEFAULT 'single', -- 'single', 'strip', 'collage', 'gif', 'boomerang', 'video', '360'
  status TEXT NOT NULL DEFAULT 'completed', -- 'capturing', 'processing', 'completed', 'abandoned'
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME,
  local_session_id TEXT,
  requested_print_paper TEXT,
  requested_print_copies INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS captures (
  id TEXT PRIMARY KEY,
  photo_session_id TEXT NOT NULL REFERENCES photo_sessions(id) ON DELETE CASCADE,
  pose_index INTEGER NOT NULL DEFAULT 1,
  image_url TEXT NOT NULL,
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
  status TEXT NOT NULL DEFAULT 'ready'
);

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  photo_session_id TEXT NOT NULL REFERENCES photo_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL, -- 'final_photo', 'strip', 'gif', 'video', 'raw_capture'
  variant TEXT NOT NULL DEFAULT 'print_hires', -- 'thumbnail', 'display', 'print_hires'
  file_path TEXT NOT NULL,
  checksum TEXT,
  size_bytes INTEGER DEFAULT 0,
  width INTEGER DEFAULT 0,
  height INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS printer_profiles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Epson SureLab D500 / L8050',
  model TEXT NOT NULL DEFAULT 'Epson L8050',
  driver_name TEXT NOT NULL DEFAULT 'EPSON L8050 Series',
  paper_sizes_json TEXT NOT NULL DEFAULT '["4x6","2x6","5x7","A4"]',
  media_type TEXT NOT NULL DEFAULT 'photographic-glossy',
  is_default INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id),
  photo_session_id TEXT NOT NULL REFERENCES photo_sessions(id) ON DELETE CASCADE,
  media_asset_id TEXT NOT NULL REFERENCES media_assets(id),
  copies INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'completed', -- 'queued', 'processing', 'spooled', 'completed', 'failed', 'cancelled'
  spooler_job_id TEXT,
  idempotency_key TEXT UNIQUE,
  error_message TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id),
  event_id TEXT NOT NULL REFERENCES events(id),
  job_type TEXT NOT NULL, -- 'upload_session', 'upload_media', 'sync_guest_pass'
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'completed', -- 'pending', 'processing', 'completed', 'failed'
  attempts INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT UNIQUE NOT NULL,
  last_error TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL, -- 'login', 'approve_invoice', 'reject_invoice', 'create_event', 'reprint', 'detect_template'
  details_json TEXT DEFAULT '{}',
  ip_address TEXT DEFAULT '127.0.0.1',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS privacy_consents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  photo_session_id TEXT REFERENCES photo_sessions(id) ON DELETE CASCADE,
  consent_type TEXT NOT NULL DEFAULT 'photo_and_ai',
  granted INTEGER NOT NULL DEFAULT 1,
  ip_address TEXT DEFAULT '127.0.0.1',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ai_usage_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  photo_session_id TEXT REFERENCES photo_sessions(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  feature TEXT NOT NULL, -- 'bg_removal', 'beauty_smoothing', 'cartoon_filter', 'face_swap'
  latency_ms INTEGER DEFAULT 0,
  cost_est INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'success',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for lightning fast queries and tenant isolation
CREATE INDEX IF NOT EXISTS idx_memberships_tenant ON memberships(tenant_id);
CREATE INDEX IF NOT EXISTS idx_events_tenant ON events(tenant_id);
CREATE INDEX IF NOT EXISTS idx_guest_passes_token ON guest_passes(token_plain);
CREATE INDEX IF NOT EXISTS idx_guest_passes_event ON guest_passes(event_id);
CREATE INDEX IF NOT EXISTS idx_sessions_event ON photo_sessions(event_id);
CREATE INDEX IF NOT EXISTS idx_sessions_guest_pass ON photo_sessions(guest_pass_id);
CREATE INDEX IF NOT EXISTS idx_media_session ON media_assets(photo_session_id);
CREATE INDEX IF NOT EXISTS idx_print_jobs_device ON print_jobs(device_id);
CREATE INDEX IF NOT EXISTS idx_print_jobs_tenant_state_created ON print_jobs(tenant_id, state, created_at);
CREATE INDEX IF NOT EXISTS idx_print_jobs_media_created ON print_jobs(media_asset_id, created_at);
CREATE INDEX IF NOT EXISTS idx_print_jobs_session_created ON print_jobs(photo_session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_assets_lookup ON media_assets(tenant_id, event_id, type, variant);
CREATE INDEX IF NOT EXISTS idx_media_assets_event_type_created ON media_assets(tenant_id, event_id, type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_assets_session_type_created ON media_assets(photo_session_id, type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_photo_sessions_local_id ON photo_sessions(local_session_id);
CREATE INDEX IF NOT EXISTS idx_captures_session_pose ON captures(photo_session_id, pose_index);
CREATE INDEX IF NOT EXISTS idx_photo_sessions_event_started ON photo_sessions(event_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenants_agent_key ON tenants(agent_key);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_state ON sync_jobs(state);
CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_logs(tenant_id);

CREATE TABLE IF NOT EXISTS sales_products (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Umum',
  price INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'pcs',
  active INTEGER NOT NULL DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sales_transactions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  receipt_id TEXT,
  event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  product_id TEXT REFERENCES sales_products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Umum',
  unit TEXT NOT NULL DEFAULT 'pcs',
  unit_price INTEGER NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL DEFAULT 1,
  total_amount INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'Tunai',
  customer_name TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  sold_date TEXT NOT NULL,
  sold_time TEXT NOT NULL DEFAULT '00:00',
  sold_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT DEFAULT 'Admin',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sales_products_tenant ON sales_products(tenant_id, active, name);
CREATE INDEX IF NOT EXISTS idx_sales_tx_tenant_date ON sales_transactions(tenant_id, sold_date, event_id);

CREATE TABLE IF NOT EXISTS running_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  order_number INTEGER NOT NULL,
  order_code TEXT NOT NULL,
  guest_pass_id TEXT REFERENCES guest_passes(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'qr_self',
  runner_name TEXT DEFAULT '',
  bib_number TEXT DEFAULT '',
  route_category TEXT DEFAULT '',
  route_map_url TEXT DEFAULT '',
  strava_distance_km TEXT DEFAULT '',
  strava_duration TEXT DEFAULT '',
  strava_pace TEXT DEFAULT '',
  strava_enabled INTEGER NOT NULL DEFAULT 1,
  strava_entries_json TEXT DEFAULT '[]',
  qty_4r INTEGER NOT NULL DEFAULT 0,
  qty_5r INTEGER NOT NULL DEFAULT 0,
  qty_magnet INTEGER NOT NULL DEFAULT 0,
  include_softcopy INTEGER NOT NULL DEFAULT 0,
  unit_price_4r INTEGER NOT NULL DEFAULT 20000,
  unit_price_5r INTEGER NOT NULL DEFAULT 25000,
  unit_price_magnet INTEGER NOT NULL DEFAULT 5000,
  unit_price_softcopy INTEGER NOT NULL DEFAULT 15000,
  total_amount INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'QRIS',
  payment_status TEXT NOT NULL DEFAULT 'pending_payment',
  payment_location TEXT NOT NULL DEFAULT 'field',
  paid_at DATETIME,
  paid_by TEXT DEFAULT '',
  sales_receipt_id TEXT,
  printer_station TEXT DEFAULT '',
  pickup_status TEXT NOT NULL DEFAULT 'waiting_payment',
  ready_at DATETIME,
  picked_up_at DATETIME,
  notes TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS running_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES running_orders(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  photo_session_id TEXT REFERENCES photo_sessions(id) ON DELETE SET NULL,
  media_asset_id TEXT REFERENCES media_assets(id) ON DELETE SET NULL,
  paper_size TEXT NOT NULL DEFAULT '4R',
  copies INTEGER NOT NULL DEFAULT 1,
  magnet_qty INTEGER NOT NULL DEFAULT 0,
  printer_station TEXT DEFAULT '',
  print_job_id TEXT REFERENCES print_jobs(id) ON DELETE SET NULL,
  pose_label TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_payment',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_running_orders_event_num ON running_orders(event_id, order_number DESC);
CREATE INDEX IF NOT EXISTS idx_running_orders_tenant_event ON running_orders(tenant_id, event_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_running_orders_pass ON running_orders(guest_pass_id);
CREATE INDEX IF NOT EXISTS idx_running_orders_code ON running_orders(event_id, order_code);
CREATE INDEX IF NOT EXISTS idx_running_order_items_order ON running_order_items(order_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_running_order_items_job ON running_order_items(print_job_id);
