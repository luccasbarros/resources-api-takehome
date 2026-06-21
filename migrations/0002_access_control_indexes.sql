-- 0002_access_control_indexes.sql — indexes for viewer-scoped listing.

CREATE INDEX IF NOT EXISTS idx_resources_created_at_id
  ON resources (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_resource_shares_user_id
  ON resource_shares (user_id);
