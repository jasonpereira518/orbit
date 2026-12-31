import { drizzle as drizzleNeon } from "drizzle-orm/neon-http";
import type { BatchItem } from "drizzle-orm/batch";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { neon } from "@neondatabase/serverless";
// Type-only on purpose. PGlite is the local-development database (no DATABASE_URL); a real
// import would load it — and make the bundler trace its 21MB of WASM into every serverless
// function — in production, where it can never run. `ensureReady` imports it lazily instead.
import type { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema";
import { formatVectorLiteral } from "@/lib/pgvector";
import { noteQuery } from "@/lib/query-counter";
import { RELATED_SQL_LOWER } from "@/lib/related-contacts-sql";
import { AI_DERIVED_SOURCE, EXCHANGE_TOUCH_TYPES, MEETING_TOUCH_TYPES, NOTE_TOUCH_TYPES, sqlList } from "@/lib/touch-kinds";
import { sha256Hex } from "@/lib/crypto";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs";

/**
 * Drizzle's logger hook is the only place every statement funnels through regardless of
 * driver, which is why the statement counter hangs off it rather than off `db.execute`.
 * It logs nothing — `logQuery` is used purely as a per-statement callback.
 */
const countingLogger = { logQuery: (query: string) => noteQuery(query) };

type Db =
  | ReturnType<typeof drizzleNeon<typeof schema>>
  | ReturnType<typeof drizzlePglite<typeof schema>>;

const globalForDb = globalThis as unknown as {
  orbitPglite?: PGlite;
  orbitDrizzlePglite?: typeof drizzlePglite;
  orbitNeonSql?: ReturnType<typeof neon>;
  orbitReady?: Promise<void>;
  orbitPgvector?: boolean;
  orbitTrigram?: boolean;
  orbitDrizzle?: Db;
};

// Resets on HMR so new DDL/columns are applied after schema changes.
let schemaReconciled: Promise<void> | undefined;

export const DDL = `
CREATE TABLE IF NOT EXISTS user_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL UNIQUE,
  ai_provider text DEFAULT 'gemini',
  gemini_api_key_encrypted text,
  openai_api_key_encrypted text,
  anthropic_api_key_encrypted text,
  openrouter_api_key_encrypted text,
  typesafe_api_key_encrypted text,
  ai_model text DEFAULT 'gemini-3.8-flash',
  ai_model_migrated_from text,
  writing_instructions text,
  writing_style_profile text,
  writing_style_profile_updated_at timestamptz,
  writing_style_profile_auto boolean NOT NULL DEFAULT false,
  own_words_since timestamptz,
  writing_edit_lessons text,
  writing_edit_lessons_updated_at timestamptz,
  email_signature_text text,
  email_signature_html text,
  default_send_provider text,
  onboarding_completed_at timestamptz,
  onboarding_path text,
  tour_started_at timestamptz,
  tour_stop text,
  tour_exited_at timestamptz,
  tour_completed_at timestamptz,
  linkedin_export_requested_at timestamptz,
  linkedin_reminder_shown_at timestamptz,
  credits_intro_shown_at timestamptz,
  cloud_notes_auto_extract integer NOT NULL DEFAULT 0,
  first_name text,
  last_name text,
  profile_image_url text,
  sender_bio text,
  career_profile jsonb,
  email_activity_sync integer NOT NULL DEFAULT 0,
  signup_referrer text,
  signup_utm_source text,
  signup_utm_medium text,
  signup_utm_campaign text,
  signup_landing_path text,
  signup_attributed_at timestamptz,
  signup_attribution_source text,
  last_touch_source text,
  last_touch_medium text,
  last_touch_campaign text,
  last_touch_landing_path text,
  last_touch_at timestamptz,
  signup_session_id text,
  account_kind text,
  ai_key_added_at timestamptz,
  invite_id uuid,
  interest_signup_id uuid,
  comped_plan text,
  lifetime_purchased_at timestamptz,
  lifetime_checkout_session_id text,
  lifetime_checkout_started_at timestamptz,
  stripe_customer_id text,
  subscription_plan text,
  subscription_status text,
  subscription_period_end timestamptz,
  subscription_monthly_cents integer,
  subscription_interval text,
  subscription_event_at timestamptz,
  comped_note text,
  comped_at timestamptz,
  comped_by text,
  subscription_period_start timestamptz,
  founding_eligible boolean NOT NULL DEFAULT false,
  founding_redeemed_at timestamptz,
  founding_window_ends_at timestamptz,
  founding_subscription_id text,
  ai_key_preference text,
  max_nudge_seen_at timestamptz,
  credit_email_enabled integer NOT NULL DEFAULT 1,
  credit_notice_period_start timestamptz,
  credit_notice_level integer NOT NULL DEFAULT 0,
  credit_email_unsub_token_hash text,
  clerk_user_updated_at timestamptz,
  last_active_at timestamptz,
  recruiter_sharing integer NOT NULL DEFAULT 0,
  terms_accepted_at timestamptz,
  terms_version text,
  timeline_backfill_enabled integer NOT NULL DEFAULT 1,
  work_history_auto_enabled integer NOT NULL DEFAULT 1,
  email_intel_enabled integer NOT NULL DEFAULT 0,
  email_intel_cursor_at timestamptz,
  email_intel_next_at timestamptz,
  linkedin_refresh_interval_days integer,
  chat_auto_apply integer NOT NULL DEFAULT 0,
  relationship_engine_enabled integer NOT NULL DEFAULT 1,
  chat_self_names jsonb NOT NULL DEFAULT '[]',
  timeline_backfill_forced_on integer NOT NULL DEFAULT 1,
  suspended_at timestamptz,
  suspended_reason text,
  suspended_by text,
  speech_tag_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  inbound_log_token text,
  inbound_log_token_created_at timestamptz,
  inbound_log_last_received_at timestamptz,
  stealth_cleared_at timestamptz,
  radar_next_at timestamptz,
  radar_lease_until timestamptz,
  radar_last_run_at timestamptz,
  radar_paused integer NOT NULL DEFAULT 0,
  radar_model jsonb,
  radar_autopilot jsonb NOT NULL DEFAULT '{}',
  radar_capture_linkedin_activity integer NOT NULL DEFAULT 0,
  radar_digest_enabled integer NOT NULL DEFAULT 1,
  radar_digest_tz text,
  radar_digest_last_week text,
  radar_digest_unsub_token_hash text,
  radar_daily_enabled integer NOT NULL DEFAULT 1,
  radar_auto_projects integer NOT NULL DEFAULT 1,
  radar_web_next_at timestamptz,
  radar_moment_last_day text,
  radar_moment_email_enabled integer NOT NULL DEFAULT 1,
  radar_enabled_at timestamptz,
  radar_opened_at timestamptz,
  radar_dirty_at timestamptz,
  radar_dirty_contact_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  radar_steering jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS user_settings_inbound_log_token_uidx ON user_settings(inbound_log_token) WHERE inbound_log_token IS NOT NULL;
CREATE TABLE IF NOT EXISTS companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  name text NOT NULL,
  name_normalized text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS companies_user_idx ON companies(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS companies_user_name_uidx ON companies(user_id, name_normalized);
CREATE TABLE IF NOT EXISTS contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  full_name text NOT NULL,
  first_name text,
  last_name text,
  preferred_name text,
  name_guess jsonb,
  name_pronunciation jsonb,
  field_sources jsonb,
  company text,
  company_id uuid REFERENCES companies(id) ON DELETE SET NULL,
  title text,
  location text,
  school text,
  email text,
  phone text,
  linkedin_url text,
  x_handle text,
  website text,
  bluesky_handle text,
  mastodon_acct text,
  profile_image_url text,
  profile_image_checked_at timestamp,
  profile_image_source text,
  profile_image_due_at timestamptz,
  profile_image_misses integer NOT NULL DEFAULT 0,
  relationship_score integer NOT NULL DEFAULT 2,
  priority_level integer NOT NULL DEFAULT 0,
  source text,
  industry text,
  constellation_pin text,
  met_context text,
  date_met timestamptz,
  how_met text,
  shared_interests jsonb DEFAULT '[]',
  key_facts jsonb DEFAULT '[]',
  opportunities jsonb DEFAULT '[]',
  first_interaction_at timestamptz,
  last_interaction_at timestamptz,
  next_follow_up_at timestamptz,
  follow_up_status text DEFAULT 'none',
  ai_summary text,
  notes text,
  embedding_stale_at timestamptz,
  work_history_due_at timestamptz,
  work_history_misses integer NOT NULL DEFAULT 0,
  work_history_miss_slug text,
  work_history_jev_skipped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contacts_user_id_idx ON contacts(user_id);
CREATE INDEX IF NOT EXISTS contacts_user_linkedin_idx ON contacts(user_id, linkedin_url);
CREATE INDEX IF NOT EXISTS contacts_user_x_idx ON contacts(user_id, x_handle);
CREATE TABLE IF NOT EXISTS extension_usage (
  user_id text PRIMARY KEY,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 0,
  ai_window_started_at timestamptz NOT NULL DEFAULT now(),
  ai_count integer NOT NULL DEFAULT 0,
  last_seen_at timestamptz,
  first_seen_at timestamptz,
  version text
);
CREATE TABLE IF NOT EXISTS user_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  text text NOT NULL,
  progress text,
  category text,
  active integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_goals_user_idx ON user_goals(user_id);
CREATE TABLE IF NOT EXISTS user_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  title text NOT NULL,
  summary text,
  topics jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active',
  detected_from text NOT NULL,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence integer NOT NULL DEFAULT 80,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_projects_user_status_idx ON user_projects(user_id, status);
CREATE INDEX IF NOT EXISTS user_projects_user_activity_idx ON user_projects(user_id, last_activity_at);
CREATE TABLE IF NOT EXISTS radar_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  url text,
  why text,
  starts_at timestamptz,
  expires_at timestamptz,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  related_contact_ids uuid[] NOT NULL DEFAULT '{}',
  score integer NOT NULL DEFAULT 0,
  base_score integer,
  ai_delta integer,
  bucket text,
  play_type text,
  ai_note jsonb,
  draft jsonb,
  inputs_hash text,
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  seen_count integer NOT NULL DEFAULT 0,
  acted_at timestamptz,
  outcome_at timestamptz,
  status text NOT NULL DEFAULT 'found',
  dismiss_reason text,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS radar_opportunities_user_dedupe_uidx ON radar_opportunities(user_id, dedupe_key);
CREATE INDEX IF NOT EXISTS radar_opportunities_user_status_idx ON radar_opportunities(user_id, status);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  failure_count integer NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_uidx ON push_subscriptions(endpoint);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id);
CREATE TABLE IF NOT EXISTS chat_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  text text NOT NULL,
  source_thread_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_memories_user_idx ON chat_memories(user_id, created_at);
CREATE TABLE IF NOT EXISTS tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS contact_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  tag_id uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS interactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  interaction_type text NOT NULL DEFAULT 'note',
  interaction_date timestamptz NOT NULL DEFAULT now(),
  same_day_order integer NOT NULL DEFAULT 0,
  source text,
  external_id text,
  note_batch_id uuid,
  import_id uuid,
  raw_notes text,
  ai_summary text,
  topics jsonb DEFAULT '[]',
  action_items jsonb DEFAULT '[]',
  sentiment text,
  direction text,
  own_words boolean,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reminder_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  name text NOT NULL,
  name_normalized text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  is_inbox integer NOT NULL DEFAULT 0,
  icon text,
  color text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reminder_lists_user_idx ON reminder_lists(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS reminder_lists_user_name_uidx ON reminder_lists(user_id, name_normalized);
CREATE TABLE IF NOT EXISTS reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE,
  list_id uuid REFERENCES reminder_lists(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text,
  due_date timestamptz,
  status text NOT NULL DEFAULT 'pending',
  reminder_type text NOT NULL DEFAULT 'manual',
  action_kind text NOT NULL DEFAULT 'task',
  priority text NOT NULL DEFAULT 'normal',
  category text NOT NULL DEFAULT 'action_item',
  timing_rationale text,
  importance_reason text,
  created_by text NOT NULL DEFAULT 'user',
  note_batch_id uuid,
  import_id uuid,
  source_interaction_id uuid REFERENCES interactions(id) ON DELETE SET NULL,
  action_item_id uuid,
  source_excerpt text,
  raw_date_phrase text,
  date_basis text,
  item_hash text,
  calendar_event_key text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS suggested_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  capture_batch_id uuid NOT NULL,
  title text NOT NULL,
  description text,
  raw_date_phrase text NOT NULL,
  due_date timestamptz NOT NULL,
  year_inferred integer NOT NULL DEFAULT 0,
  source_excerpt text NOT NULL,
  source_hash text NOT NULL,
  item_hash text NOT NULL,
  action_kind text NOT NULL DEFAULT 'task',
  priority text NOT NULL DEFAULT 'normal',
  category text NOT NULL DEFAULT 'action_item',
  timing_rationale text,
  importance_reason text,
  confidence_score integer,
  status text NOT NULL DEFAULT 'pending',
  reminder_id uuid REFERENCES reminders(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS suggested_reminders_user_status_idx ON suggested_reminders(user_id, status);
CREATE INDEX IF NOT EXISTS suggested_reminders_user_priority_idx ON suggested_reminders(user_id, priority, status);
CREATE INDEX IF NOT EXISTS reminders_user_priority_idx ON reminders(user_id, priority, status);
CREATE INDEX IF NOT EXISTS suggested_reminders_batch_idx ON suggested_reminders(capture_batch_id);
CREATE UNIQUE INDEX IF NOT EXISTS suggested_reminders_user_item_uidx ON suggested_reminders(user_id, item_hash);
CREATE TABLE IF NOT EXISTS note_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  source_hash text NOT NULL,
  source_text text NOT NULL,
  entry_point text NOT NULL DEFAULT 'capture',
  seed_contact_id uuid,
  anchor_date timestamptz NOT NULL,
  anchor_basis text NOT NULL DEFAULT 'upload',
  status text NOT NULL DEFAULT 'saved',
  result jsonb NOT NULL,
  input_sources jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz
);
CREATE INDEX IF NOT EXISTS note_batches_user_created_idx ON note_batches(user_id, created_at);
CREATE INDEX IF NOT EXISTS note_batches_user_source_idx ON note_batches(user_id, source_hash);
CREATE TABLE IF NOT EXISTS capture_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  note_batch_id uuid REFERENCES note_batches(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  file_name text,
  storage text NOT NULL,
  blob_url text,
  inline_data text,
  content_type text NOT NULL,
  byte_size integer NOT NULL,
  width integer,
  height integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS capture_photos_batch_idx ON capture_photos(note_batch_id, position);
CREATE INDEX IF NOT EXISTS capture_photos_user_created_idx ON capture_photos(user_id, created_at);
CREATE TABLE IF NOT EXISTS interaction_mentions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  interaction_id uuid NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  mention_text text NOT NULL,
  confidence real NOT NULL,
  matched_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS interaction_mentions_interaction_contact_uidx ON interaction_mentions(interaction_id, contact_id);
CREATE INDEX IF NOT EXISTS interaction_mentions_user_contact_idx ON interaction_mentions(user_id, contact_id);
CREATE TABLE IF NOT EXISTS action_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  interaction_id uuid NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
  text text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open',
  completed_at timestamptz,
  item_hash text NOT NULL,
  reminder_id uuid REFERENCES reminders(id) ON DELETE SET NULL,
  owed_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS action_items_user_item_hash_uidx ON action_items(user_id, item_hash);
CREATE INDEX IF NOT EXISTS action_items_user_contact_status_idx ON action_items(user_id, contact_id, status);
CREATE TABLE IF NOT EXISTS contact_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  label text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  direction text,
  source_interaction_id uuid REFERENCES interactions(id) ON DELETE SET NULL,
  note_batch_id uuid,
  source_excerpt text,
  due_date timestamptz,
  raw_date_phrase text,
  confidence_score integer,
  created_by text NOT NULL DEFAULT 'user',
  item_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS contact_opportunities_user_contact_idx ON contact_opportunities(user_id, contact_id, status);
CREATE INDEX IF NOT EXISTS contact_opportunities_user_status_due_idx ON contact_opportunities(user_id, status, due_date);
CREATE INDEX IF NOT EXISTS contact_opportunities_status_kind_idx ON contact_opportunities(status, kind);
CREATE UNIQUE INDEX IF NOT EXISTS contact_opportunities_user_item_hash_uidx ON contact_opportunities(user_id, item_hash);
CREATE TABLE IF NOT EXISTS contact_briefs (
  contact_id uuid PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  standing text NOT NULL,
  recent_discussions jsonb NOT NULL DEFAULT '[]',
  generated_at timestamptz NOT NULL DEFAULT now(),
  basis_interaction_id uuid,
  model text,
  input_hash text
);
CREATE TABLE IF NOT EXISTS relationship_digests (
  contact_id uuid PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  what_they_do text,
  working_on text,
  summary text,
  topics jsonb NOT NULL DEFAULT '[]',
  open_threads jsonb NOT NULL DEFAULT '[]',
  message_count integer NOT NULL DEFAULT 0,
  sources jsonb NOT NULL DEFAULT '[]',
  watermark_at timestamptz,
  watermark_interaction_id uuid,
  history_truncated_before timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  batch_job_id uuid,
  batch_pending_until timestamptz,
  run_id uuid,
  origin jsonb,
  relationship jsonb,
  needs jsonb NOT NULL DEFAULT '[]'::jsonb,
  offers jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relationship_digests_user_idx ON relationship_digests(user_id);
CREATE TABLE IF NOT EXISTS relationship_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  import_id uuid,
  status text NOT NULL DEFAULT 'queued',
  claim_token text,
  lease_until timestamptz,
  inline_used integer NOT NULL DEFAULT 0,
  processed integer NOT NULL DEFAULT 0,
  skipped integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  reminders_created integer NOT NULL DEFAULT 0,
  facts_added integer NOT NULL DEFAULT 0,
  open_threads_added integer NOT NULL DEFAULT 0,
  flags jsonb NOT NULL DEFAULT '[]',
  note_batch_id uuid,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS relationship_runs_user_status_idx ON relationship_runs(user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS relationship_runs_one_active_uidx ON relationship_runs(user_id) WHERE status IN ('queued', 'running', 'waiting_key');
CREATE TABLE IF NOT EXISTS imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  import_type text NOT NULL,
  file_name text,
  status text NOT NULL DEFAULT 'pending',
  total_rows integer,
  rows_processed integer DEFAULT 0,
  contacts_created integer DEFAULT 0,
  contacts_updated integer DEFAULT 0,
  duplicates_found integer DEFAULT 0,
  error_message text,
  stats jsonb DEFAULT '{}',
  stall_resumes integer NOT NULL DEFAULT 0,
  reverted_at timestamptz,
  revert_stats jsonb,
  claim_token text,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS import_job_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  row_index integer NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  contact_id uuid,
  outcome text,
  revert_snapshot jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS import_job_rows_import_status_idx ON import_job_rows(import_id, status);
CREATE TABLE IF NOT EXISTS import_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  import_id uuid NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  path text NOT NULL,
  byte_size integer NOT NULL,
  role text NOT NULL,
  gz text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS import_files_user_idx ON import_files(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS import_files_import_path_uidx ON import_files(import_id, path);
CREATE TABLE IF NOT EXISTS ai_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  suggestion_type text NOT NULL,
  title text NOT NULL,
  description text,
  related_contact_ids jsonb DEFAULT '[]',
  confidence_score integer,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  score integer NOT NULL,
  bucket text NOT NULL,
  reasons jsonb NOT NULL DEFAULT '[]',
  evidence jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'pending',
  snoozed_until timestamptz,
  expires_at timestamptz NOT NULL,
  run_id uuid,
  inputs_hash text NOT NULL,
  dossier_hash text,
  ai_note jsonb,
  base_score integer,
  ai_delta integer,
  ai_angle text,
  draft jsonb,
  autopilot jsonb,
  suggested_calendar_invite jsonb,
  secondary_contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  play_type text,
  play_state jsonb,
  pinned_until timestamptz,
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  seen_count integer NOT NULL DEFAULT 0,
  acted_at timestamptz,
  outcome_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS recommendations_live_v2_uidx ON recommendations(user_id, contact_id, kind) WHERE status IN ('pending', 'snoozed', 'auto_applied');
CREATE INDEX IF NOT EXISTS recommendations_user_status_score_idx ON recommendations(user_id, status, score DESC);
CREATE TABLE IF NOT EXISTS radar_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  trigger text NOT NULL,
  status text NOT NULL DEFAULT 'running',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms integer,
  stats jsonb NOT NULL DEFAULT '{}',
  error text,
  stage text,
  progress integer NOT NULL DEFAULT 0,
  detail text
);
CREATE INDEX IF NOT EXISTS radar_runs_user_started_idx ON radar_runs(user_id, started_at DESC);
CREATE TABLE IF NOT EXISTS recommendation_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  recommendation_id uuid,
  kind text,
  action text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recommendation_feedback_user_contact_idx ON recommendation_feedback(user_id, contact_id, created_at DESC);
CREATE TABLE IF NOT EXISTS contact_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  occurred_at timestamptz NOT NULL,
  source text NOT NULL,
  external_item_id uuid,
  payload jsonb NOT NULL DEFAULT '{}',
  dedupe_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS contact_signals_dedupe_uidx ON contact_signals(user_id, dedupe_hash);
CREATE INDEX IF NOT EXISTS contact_signals_user_occurred_idx ON contact_signals(user_id, occurred_at DESC);
CREATE TABLE IF NOT EXISTS contact_embeddings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  source_type text NOT NULL,
  source_id text,
  embedding jsonb NOT NULL,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The user's own writing, cut into passages that can be retrieved on their own.
--
-- Deliberately NOT more source_type rows in contact_embeddings. Two reasons, and the first is
-- the expensive one: semanticArm selects contact_id ordered by distance with a 4x overscan
-- and takes the best row per contact, so several rows per contact would spend that overscan
-- on duplicates of one person and move a recall floor that is currently measured and passing.
-- The second is that contact_embeddings.contact_id is NOT NULL, while a passage does not
-- always have exactly one subject: a note about a dinner names four people, and one written
-- before anyone was resolved names none.
--
-- No backticks in this block. It is inside a template literal, and a pair of them would both
-- end the string and read as a statement to the schema-DDL smoke.
CREATE TABLE IF NOT EXISTS memory_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  -- 'interaction' | 'note_batch' | 'brief'. Text, not an enum, for the same reason every
  -- other discriminator here is: a new kind must not need a migration to be writable.
  source_kind text NOT NULL,
  source_id uuid NOT NULL,
  -- The passage's primary subject. Nullable so a note nobody has been resolved from is still
  -- indexed. contact_ids carries the full set including anyone merely mentioned.
  --
  -- NO SEMICOLONS IN THESE COMMENTS, not even quoted ones. This template is split into
  -- statements on that character by a splitter that does not respect quotes, so one inside a
  -- comment cuts the CREATE TABLE in half and both halves fail at runtime — while the
  -- schema-DDL guard, which reads the source rather than running it, still passes.
  contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE,
  contact_ids uuid[] NOT NULL DEFAULT '{}',
  occurred_at timestamptz,
  chunk_index integer NOT NULL DEFAULT 0,
  content text NOT NULL,
  content_hash text NOT NULL,
  -- md5 of the SOURCE this chunk set was built from, identical across the set. The sweep
  -- claims an interaction when no chunk of it carries the hash of the text the interaction
  -- holds NOW, which is one predicate for two cases: never indexed, and indexed then edited.
  -- Postgres md5() and node crypto md5 agree byte for byte, so the claim can compute it in
  -- SQL while the writer computes it in TypeScript. See memorySourceHash in
  -- @/lib/memory-chunks, where the two renderings live side by side.
  --
  -- NO SEMICOLONS OR BACKTICKS IN THESE COMMENTS, for the reason spelled out above.
  source_hash text,
  -- The staleness predicate is embedded_hash IS DISTINCT FROM content_hash, per chunk.
  -- Deliberately not contacts.embedding_stale_at, which is contact-grained and already has
  -- five writers stamping it.
  embedded_hash text,
  embedding jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS knowledge_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE,
  source_kind text NOT NULL,
  source_key text NOT NULL,
  evidence_id uuid REFERENCES interactions(id) ON DELETE CASCADE,
  evidence_revision text,
  extractor_version integer NOT NULL DEFAULT 1,
  effective_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  origin text NOT NULL,
  facts jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS knowledge_history_contact_idx ON knowledge_history(user_id,contact_id,effective_at);
CREATE INDEX IF NOT EXISTS knowledge_history_stream_idx ON knowledge_history(user_id,source_kind,source_key,effective_at,observed_at);
CREATE INDEX IF NOT EXISTS knowledge_history_evidence_idx ON knowledge_history(evidence_id) WHERE evidence_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS knowledge_history_contact_fk_idx ON knowledge_history(contact_id) WHERE contact_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS strategy_signals (
  chunk_id uuid PRIMARY KEY REFERENCES memory_chunks(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  revision text NOT NULL,
  roles text[] NOT NULL,
  topics text[] NOT NULL,
  related uuid[],
  occurred_at timestamptz,
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS strategy_signals_owner_idx ON strategy_signals(user_id, occurred_at);
CREATE INDEX IF NOT EXISTS strategy_signals_topics_idx ON strategy_signals USING gin(topics);
CREATE INDEX IF NOT EXISTS strategy_signals_roles_idx ON strategy_signals USING gin(roles);
CREATE INDEX IF NOT EXISTS strategy_signals_pending_idx ON strategy_signals(user_id, occurred_at) WHERE related IS NULL;
CREATE INDEX IF NOT EXISTS strategy_signals_related_idx ON strategy_signals USING gin(related);
CREATE TABLE IF NOT EXISTS strategy_decisions (
  user_id text NOT NULL,
  subject text NOT NULL,
  decision text NOT NULL,
  detail text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS strategy_decision_idx ON strategy_decisions(user_id, subject);
CREATE TABLE IF NOT EXISTS embedding_failures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  source_type text NOT NULL,
  source_id text NOT NULL,
  error_kind text,
  failed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS embedding_failures_source_uidx ON embedding_failures(user_id, source_type, source_id);
CREATE TABLE IF NOT EXISTS contact_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  headline text,
  about text,
  skills jsonb NOT NULL DEFAULT '[]',
  certifications jsonb NOT NULL DEFAULT '[]',
  volunteering jsonb NOT NULL DEFAULT '[]',
  publications jsonb NOT NULL DEFAULT '[]',
  source text NOT NULL,
  source_url text,
  adapter_version text,
  warnings jsonb NOT NULL DEFAULT '[]',
  captured_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS contact_experiences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  organization text NOT NULL,
  organization_normalized text NOT NULL,
  title text,
  field_of_study text,
  location text,
  description text,
  start_year integer,
  start_month integer,
  end_year integer,
  end_month integer,
  is_current boolean NOT NULL DEFAULT false,
  sort_index integer NOT NULL DEFAULT 0,
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS contact_career_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  from_org text,
  from_title text,
  to_org text,
  to_title text,
  started_year integer,
  started_month integer,
  source text NOT NULL,
  dedupe_key text NOT NULL,
  detected_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS calendar_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  label text DEFAULT 'Calendar',
  ics_url text NOT NULL,
  self_email text,
  enabled integer NOT NULL DEFAULT 1,
  last_synced_at timestamptz,
  last_sync_status text,
  last_sync_error text,
  last_sync_stats jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS calendar_subscriptions_user_idx ON calendar_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS contacts_company_idx ON contacts(user_id, company);
CREATE INDEX IF NOT EXISTS contacts_follow_up_idx ON contacts(user_id, next_follow_up_at);
CREATE INDEX IF NOT EXISTS tags_user_id_idx ON tags(user_id);
CREATE INDEX IF NOT EXISTS contact_tags_contact_idx ON contact_tags(contact_id);
CREATE INDEX IF NOT EXISTS interactions_contact_idx ON interactions(contact_id);
CREATE INDEX IF NOT EXISTS interactions_user_idx ON interactions(user_id);
CREATE INDEX IF NOT EXISTS interactions_user_type_idx ON interactions(user_id, interaction_type);
CREATE INDEX IF NOT EXISTS interactions_user_contact_type_date_idx ON interactions(user_id, contact_id, interaction_type, interaction_date);
CREATE INDEX IF NOT EXISTS interactions_user_contact_direction_idx ON interactions(user_id, contact_id, direction) WHERE interaction_type = 'linkedin_message';
CREATE UNIQUE INDEX IF NOT EXISTS interactions_user_external_uidx ON interactions(user_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS reminders_user_status_idx ON reminders(user_id, status);
CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders(user_id, due_date);
CREATE INDEX IF NOT EXISTS reminders_list_idx ON reminders(user_id, list_id);
CREATE INDEX IF NOT EXISTS ai_suggestions_user_idx ON ai_suggestions(user_id, status);
CREATE INDEX IF NOT EXISTS embeddings_user_idx ON contact_embeddings(user_id);
CREATE INDEX IF NOT EXISTS embeddings_contact_idx ON contact_embeddings(contact_id);
CREATE TABLE IF NOT EXISTS outreach_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  audience_query text,
  audience_filters jsonb DEFAULT '{}',
  message_intent text,
  reply_cta text,
  tone text DEFAULT 'professional',
  default_channel text DEFAULT 'email',
  sequence_steps jsonb DEFAULT '[]',
  last_search_source text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outreach_campaigns_user_idx ON outreach_campaigns(user_id, status);
CREATE TABLE IF NOT EXISTS outreach_prospects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES outreach_campaigns(id) ON DELETE CASCADE,
  external_id text NOT NULL,
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  full_name text NOT NULL,
  title text,
  company text,
  email text,
  phone text,
  linkedin_url text,
  location text,
  enrichment jsonb DEFAULT '{}',
  status text NOT NULL DEFAULT 'suggested',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outreach_prospects_campaign_idx ON outreach_prospects(campaign_id);
CREATE UNIQUE INDEX IF NOT EXISTS outreach_prospects_campaign_external_uidx ON outreach_prospects(campaign_id, external_id);
CREATE TABLE IF NOT EXISTS outreach_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prospect_id uuid NOT NULL REFERENCES outreach_prospects(id) ON DELETE CASCADE,
  channel text NOT NULL,
  subject text,
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  step_index integer NOT NULL DEFAULT 0,
  parent_message_id uuid,
  scheduled_for timestamptz,
  outcome text,
  outcome_notes text,
  replied_at timestamptz,
  sent_at timestamptz,
  last_action_at timestamptz,
  error_message text,
  delivery_id text,
  rfc_message_id text,
  provider_thread_id text,
  ai_body text,
  delivered_at timestamptz,
  opened_at timestamptz,
  clicked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outreach_messages_delivery_idx ON outreach_messages(delivery_id) WHERE delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS outreach_messages_prospect_idx ON outreach_messages(prospect_id);
CREATE INDEX IF NOT EXISTS outreach_messages_status_idx ON outreach_messages(status);
CREATE INDEX IF NOT EXISTS outreach_messages_outcome_idx ON outreach_messages(outcome);
CREATE INDEX IF NOT EXISTS outreach_messages_scheduled_idx ON outreach_messages(scheduled_for);
CREATE TABLE IF NOT EXISTS chat_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  title text,
  context_note text,
  stopped_turn_id text,
  pending_steer jsonb,
  pinned_at timestamptz,
  archived_at timestamptz,
  temporary_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_threads_user_idx ON chat_threads(user_id);
CREATE INDEX IF NOT EXISTS chat_threads_user_updated_idx ON chat_threads(user_id, updated_at);
CREATE TABLE IF NOT EXISTS chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  role text NOT NULL,
  content text NOT NULL,
  recommendations jsonb,
  attached_contacts jsonb DEFAULT '[]',
  activity jsonb DEFAULT '[]',
  evidence jsonb DEFAULT '{}',
  proposed_actions jsonb DEFAULT '[]',
  feedback text,
  feedback_note text,
  answer_outcome text,
  follow_ups jsonb DEFAULT '[]',
  attachments jsonb,
  client_turn_id text,
  slot uuid,
  version integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_messages_thread_idx ON chat_messages(thread_id);
CREATE INDEX IF NOT EXISTS chat_messages_user_idx ON chat_messages(user_id);
CREATE INDEX IF NOT EXISTS chat_messages_slot_idx ON chat_messages(slot);
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_slot_version_role_uidx ON chat_messages(slot, version, role) WHERE slot is not null;
CREATE TABLE IF NOT EXISTS recruiters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL,
  name_normalized text NOT NULL,
  firm text,
  firm_normalized text,
  specialty jsonb DEFAULT '[]',
  email text,
  email_normalized text,
  linkedin_url text,
  phone text,
  created_by_user_id text,
  avg_rating integer NOT NULL DEFAULT 0,
  rating_count integer NOT NULL DEFAULT 0,
  log_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recruiters_name_idx ON recruiters(name_normalized);
CREATE INDEX IF NOT EXISTS recruiters_firm_idx ON recruiters(firm_normalized);
CREATE INDEX IF NOT EXISTS recruiters_email_idx ON recruiters(email_normalized);
CREATE INDEX IF NOT EXISTS recruiters_rating_idx ON recruiters(avg_rating, log_count);
CREATE TABLE IF NOT EXISTS user_recruiter_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  recruiter_id uuid NOT NULL REFERENCES recruiters(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'planned',
  personal_rating integer,
  notes text,
  source text NOT NULL DEFAULT 'manual',
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  shared_to_pool integer NOT NULL DEFAULT 1,
  ai_summary text,
  companies_mentioned jsonb DEFAULT '[]',
  roles_discussed jsonb DEFAULT '[]',
  role_interviewing_for text,
  first_email_at timestamptz,
  last_email_at timestamptz,
  email_count integer NOT NULL DEFAULT 0,
  gmail_thread_id text,
  email text,
  phone text,
  linkedin_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_recruiter_links_user_idx ON user_recruiter_links(user_id);
CREATE INDEX IF NOT EXISTS user_recruiter_links_recruiter_idx ON user_recruiter_links(recruiter_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_recruiter_links_user_recruiter_uidx ON user_recruiter_links(user_id, recruiter_id);
CREATE TABLE IF NOT EXISTS recruiter_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  recruiter_id uuid NOT NULL REFERENCES recruiters(id) ON DELETE CASCADE,
  intent text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  gmail_message_id text,
  gmail_thread_id text,
  sent_at timestamptz,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recruiter_messages_user_idx ON recruiter_messages(user_id, status);
CREATE INDEX IF NOT EXISTS recruiter_messages_recruiter_idx ON recruiter_messages(recruiter_id);
CREATE INDEX IF NOT EXISTS recruiter_messages_sent_idx ON recruiter_messages(user_id, sent_at);
CREATE TABLE IF NOT EXISTS recruiter_contact_unlocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  recruiter_id uuid NOT NULL REFERENCES recruiters(id) ON DELETE CASCADE,
  cost_credits integer NOT NULL DEFAULT 1,
  unlocked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recruiter_contact_unlocks_user_idx ON recruiter_contact_unlocks(user_id);
CREATE INDEX IF NOT EXISTS recruiter_contact_unlocks_recruiter_idx ON recruiter_contact_unlocks(recruiter_id);
CREATE UNIQUE INDEX IF NOT EXISTS recruiter_contact_unlocks_user_recruiter_uidx ON recruiter_contact_unlocks(user_id, recruiter_id);
CREATE TABLE IF NOT EXISTS recruiter_scan_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL UNIQUE,
  last_scan_at timestamptz,
  last_full_scan_at timestamptz,
  prompt_version integer NOT NULL DEFAULT 1,
  window_months integer NOT NULL DEFAULT 24,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recruiter_scan_state_user_idx ON recruiter_scan_state(user_id);
CREATE TABLE IF NOT EXISTS gmail_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL UNIQUE,
  email_address text NOT NULL,
  access_token_encrypted text NOT NULL,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  scopes text,
  status text NOT NULL DEFAULT 'active',
  last_synced_at timestamptz,
  sync_cursor jsonb,
  next_sync_at timestamptz,
  sync_status text,
  sync_started_at timestamptz,
  sync_error text,
  sync_failures integer NOT NULL DEFAULT 0,
  calendar_sync_enabled integer NOT NULL DEFAULT 1,
  contacts_sync_enabled integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gmail_connections_user_idx ON gmail_connections(user_id);
CREATE TABLE IF NOT EXISTS outlook_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL UNIQUE,
  email_address text NOT NULL,
  access_token_encrypted text NOT NULL,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  scopes text,
  status text NOT NULL DEFAULT 'active',
  last_synced_at timestamptz,
  sync_cursor jsonb,
  next_sync_at timestamptz,
  sync_status text,
  sync_started_at timestamptz,
  sync_error text,
  sync_failures integer NOT NULL DEFAULT 0,
  calendar_sync_enabled integer NOT NULL DEFAULT 1,
  contacts_sync_enabled integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outlook_connections_user_idx ON outlook_connections(user_id);
CREATE TABLE IF NOT EXISTS apple_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL UNIQUE,
  email_address text NOT NULL,
  app_password_encrypted text NOT NULL,
  principal_url text,
  calendar_home_url text,
  scopes text,
  status text NOT NULL DEFAULT 'active',
  last_synced_at timestamptz,
  sync_cursor jsonb,
  next_sync_at timestamptz,
  sync_status text,
  sync_started_at timestamptz,
  sync_error text,
  sync_failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS apple_connections_user_idx ON apple_connections(user_id);
CREATE INDEX IF NOT EXISTS apple_connections_due_idx ON apple_connections(next_sync_at) WHERE next_sync_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS calendar_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  provider text NOT NULL,
  connection_id uuid NOT NULL,
  calendar_id text NOT NULL,
  display_name text,
  color text,
  read_only integer NOT NULL DEFAULT 0,
  enabled integer NOT NULL DEFAULT 1,
  sync_cursor jsonb,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS calendar_sources_user_idx ON calendar_sources(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_sources_conn_cal_uidx ON calendar_sources(connection_id, calendar_id);
CREATE TABLE IF NOT EXISTS calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  source_id uuid NOT NULL REFERENCES calendar_sources(id) ON DELETE CASCADE,
  provider_event_id text NOT NULL,
  ical_uid text,
  series_id text,
  title text NOT NULL DEFAULT '',
  start_at timestamptz NOT NULL,
  end_at timestamptz,
  all_day boolean NOT NULL DEFAULT false,
  location text,
  agenda text,
  conference_url text,
  conference_kind text,
  attendees jsonb NOT NULL DEFAULT '[]',
  attendee_count integer NOT NULL DEFAULT 0,
  guests_hidden boolean NOT NULL DEFAULT false,
  self_response text,
  organizer_email text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_events_source_event_uidx ON calendar_events(source_id, provider_event_id);
CREATE INDEX IF NOT EXISTS calendar_events_user_start_idx ON calendar_events(user_id, start_at);
CREATE TABLE IF NOT EXISTS usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  operation text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  kind text NOT NULL,
  input_tokens integer,
  output_tokens integer,
  cached_input_tokens integer,
  estimated_cost_micros integer,
  web_searches integer,
  cost_source text NOT NULL DEFAULT 'estimated',
  key_owner text NOT NULL DEFAULT 'user',
  success integer NOT NULL DEFAULT 1,
  error_kind text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_events_user_created_idx ON usage_events(user_id, created_at);
CREATE INDEX IF NOT EXISTS usage_events_created_idx ON usage_events(created_at);
CREATE INDEX IF NOT EXISTS usage_events_model_idx ON usage_events(provider, model);
CREATE TABLE IF NOT EXISTS ai_result_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  operation text NOT NULL,
  input_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_result_cache_key_uidx ON ai_result_cache(user_id, operation, input_hash);
CREATE INDEX IF NOT EXISTS ai_result_cache_created_idx ON ai_result_cache(created_at);
CREATE TABLE IF NOT EXISTS ai_batch_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  operation text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  key_owner text NOT NULL DEFAULT 'user',
  provider_batch_id text NOT NULL,
  status text NOT NULL DEFAULT 'submitted',
  request_count integer NOT NULL,
  est_cost_micros integer,
  payload jsonb NOT NULL DEFAULT '{}',
  provider_meta jsonb,
  attempts integer NOT NULL DEFAULT 0,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_batch_jobs_user_idx ON ai_batch_jobs(user_id, status);
CREATE INDEX IF NOT EXISTS ai_batch_jobs_status_idx ON ai_batch_jobs(status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS ai_batch_jobs_provider_batch_uidx ON ai_batch_jobs(provider, provider_batch_id);
CREATE TABLE IF NOT EXISTS plan_upgrade_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  plan text NOT NULL,
  source text NOT NULL,
  event_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz
);
CREATE TABLE IF NOT EXISTS admin_provider_snapshots (
  provider text PRIMARY KEY,
  status text NOT NULL,
  summary jsonb DEFAULT '{}',
  error_kind text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id text NOT NULL,
  action text NOT NULL,
  target_user_id text,
  resource_type text,
  resource_id text,
  detail jsonb DEFAULT '{}',
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log(created_at);
CREATE INDEX IF NOT EXISTS admin_audit_log_target_idx ON admin_audit_log(target_user_id);
CREATE TABLE IF NOT EXISTS account_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_user_id text NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  resource_type text,
  resource_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_audit_log_subject_idx ON account_audit_log(subject_user_id, created_at);
CREATE INDEX IF NOT EXISTS account_audit_log_action_idx ON account_audit_log(action, created_at);
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'api',
  prefix text NOT NULL,
  key_hash text NOT NULL,
  scopes jsonb NOT NULL DEFAULT '["read"]',
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS api_keys_hash_uidx ON api_keys(key_hash);
CREATE INDEX IF NOT EXISTS api_keys_user_idx ON api_keys(user_id);
CREATE TABLE IF NOT EXISTS api_idempotency_keys (
  user_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  status_code integer NOT NULL,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS api_idempotency_uidx ON api_idempotency_keys(user_id, idempotency_key);
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  url text NOT NULL,
  secret_encrypted text NOT NULL,
  event_types jsonb NOT NULL DEFAULT '[]',
  description text,
  status text NOT NULL DEFAULT 'pending',
  consecutive_failures integer NOT NULL DEFAULT 0,
  disabled_at timestamptz,
  disabled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_endpoints_user_idx ON webhook_endpoints(user_id);
CREATE TABLE IF NOT EXISTS outbound_webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  endpoint_id uuid NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  last_status_code integer,
  last_error text,
  last_attempted_at timestamptz,
  delivered_at timestamptz,
  claimed_by text,
  claimed_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS outbound_deliveries_endpoint_event_uidx ON outbound_webhook_deliveries(endpoint_id, event_id);
CREATE INDEX IF NOT EXISTS outbound_deliveries_due_idx ON outbound_webhook_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS outbound_deliveries_user_created_idx ON outbound_webhook_deliveries(user_id, created_at);
CREATE TABLE IF NOT EXISTS cron_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job text NOT NULL,
  status text NOT NULL DEFAULT 'running',
  trigger text NOT NULL DEFAULT 'schedule',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms integer,
  stats jsonb NOT NULL DEFAULT '{}',
  error text
);
CREATE INDEX IF NOT EXISTS cron_runs_job_started_idx ON cron_runs(job, started_at);
CREATE INDEX IF NOT EXISTS cron_runs_started_idx ON cron_runs(started_at);
CREATE TABLE IF NOT EXISTS ops_alert_state (
  id text PRIMARY KEY,
  severity text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_notified_at timestamptz,
  notify_count integer NOT NULL DEFAULT 0,
  detail jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_send_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  channel text NOT NULL DEFAULT 'email',
  to_email text NOT NULL,
  subject text,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  client_name text,
  error_message text,
  delivery_id text,
  decided_at timestamptz,
  sent_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_send_requests_user_status_idx ON agent_send_requests(user_id, status, created_at);
CREATE INDEX IF NOT EXISTS agent_send_requests_contact_idx ON agent_send_requests(contact_id);
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket text PRIMARY KEY,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  count integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS rate_limit_buckets_window_started_idx ON rate_limit_buckets(window_started_at);
CREATE TABLE IF NOT EXISTS job_feed_sources (
  id text PRIMARY KEY,
  label text NOT NULL,
  url text NOT NULL,
  season text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  etag text,
  last_modified text,
  last_fetched_at timestamptz,
  last_changed_at timestamptz,
  last_max_date_updated integer NOT NULL DEFAULT 0,
  last_status text,
  last_error text,
  consecutive_failures integer NOT NULL DEFAULT 0,
  bytes_last_fetched integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS job_postings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id text NOT NULL REFERENCES job_feed_sources(id) ON DELETE CASCADE,
  external_id text NOT NULL,
  company_name text NOT NULL,
  company_key text NOT NULL,
  company_url text,
  title text NOT NULL,
  url text NOT NULL,
  terms jsonb NOT NULL DEFAULT '[]',
  locations jsonb NOT NULL DEFAULT '[]',
  active boolean NOT NULL DEFAULT true,
  is_visible boolean NOT NULL DEFAULT true,
  sponsorship text,
  date_posted timestamptz NOT NULL,
  date_updated timestamptz NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS job_postings_source_external_uidx ON job_postings(source_id, external_id);
CREATE INDEX IF NOT EXISTS job_postings_company_key_idx ON job_postings(company_key, date_posted);
CREATE INDEX IF NOT EXISTS job_postings_date_updated_idx ON job_postings(date_updated);
CREATE TABLE IF NOT EXISTS job_posting_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  posting_id uuid NOT NULL REFERENCES job_postings(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  opportunity_id uuid,
  company_key text NOT NULL,
  match_kind text NOT NULL,
  suggestion_id uuid,
  status text NOT NULL DEFAULT 'notified',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS job_posting_matches_user_posting_contact_uidx ON job_posting_matches(user_id, posting_id, contact_id);
CREATE INDEX IF NOT EXISTS job_posting_matches_user_created_idx ON job_posting_matches(user_id, created_at);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL DEFAULT 'clerk',
  event_id text,
  event_type text,
  outcome text NOT NULL,
  reason text,
  target_user_id text,
  resource_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  error text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_created_idx ON webhook_deliveries(created_at);
CREATE INDEX IF NOT EXISTS webhook_deliveries_event_idx ON webhook_deliveries(event_id);
CREATE INDEX IF NOT EXISTS webhook_deliveries_target_idx ON webhook_deliveries(target_user_id);
CREATE INDEX IF NOT EXISTS webhook_deliveries_type_created_idx ON webhook_deliveries(event_type, created_at);
CREATE TABLE IF NOT EXISTS stripe_processed_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS data_purge_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id text NOT NULL,
  categories jsonb NOT NULL DEFAULT '[]',
  keep_settings boolean NOT NULL DEFAULT true,
  full_purge boolean NOT NULL DEFAULT false,
  completed_steps jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'running',
  attempts integer NOT NULL DEFAULT 1,
  last_error text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS data_purge_runs_status_attempt_idx ON data_purge_runs(status, last_attempt_at);
CREATE INDEX IF NOT EXISTS data_purge_runs_target_idx ON data_purge_runs(target_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_settings_stripe_customer_uidx ON user_settings(stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS user_settings_speech_tag_uidx ON user_settings(speech_tag_id) WHERE speech_tag_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS error_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  kind text NOT NULL,
  user_id text,
  message text,
  context jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS error_events_created_idx ON error_events(created_at);
CREATE INDEX IF NOT EXISTS error_events_source_created_idx ON error_events(source, created_at);
CREATE INDEX IF NOT EXISTS error_events_user_created_idx ON error_events(user_id, created_at);
CREATE TABLE IF NOT EXISTS feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  kind text NOT NULL,
  score integer,
  text text,
  subject text,
  area text,
  category text,
  status text NOT NULL DEFAULT 'new',
  status_changed_at timestamptz,
  status_changed_by text,
  resolution_note text,
  triage jsonb,
  thanks_credits integer,
  user_read_at timestamptz,
  operator_read_at timestamptz,
  thanks_seen_at timestamptz,
  user_typing_at timestamptz,
  operator_typing_at timestamptz,
  context jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS feedback_screenshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id uuid NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  message_id uuid,
  user_id text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  note text,
  storage text NOT NULL,
  blob_url text,
  inline_data text,
  content_type text NOT NULL,
  byte_size integer NOT NULL,
  width integer,
  height integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedback_kind_created_idx ON feedback(kind, created_at);
CREATE INDEX IF NOT EXISTS feedback_user_created_idx ON feedback(user_id, created_at);
CREATE INDEX IF NOT EXISTS feedback_status_created_idx ON feedback(status, created_at);
CREATE INDEX IF NOT EXISTS feedback_screenshots_feedback_idx ON feedback_screenshots(feedback_id, position);
CREATE INDEX IF NOT EXISTS feedback_screenshots_user_idx ON feedback_screenshots(user_id);
CREATE TABLE IF NOT EXISTS feedback_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id uuid NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  author text NOT NULL,
  body text NOT NULL,
  credits integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedback_messages_feedback_idx ON feedback_messages(feedback_id, created_at);
CREATE INDEX IF NOT EXISTS feedback_messages_user_idx ON feedback_messages(user_id);
CREATE TABLE IF NOT EXISTS interest_list_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  referrer text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  landing_path text,
  unsubscribe_token text,
  unsubscribe_token_hash text,
  unsubscribe_token_encrypted text,
  unsubscribed_at timestamptz,
  welcome_planet text,
  follow_up_sent_at timestamptz,
  share_token text,
  share_token_hash text,
  share_token_encrypted text,
  referred_by_id uuid,
  first_name text,
  last_name text,
  referral_slug text,
  pass_check_count integer NOT NULL DEFAULT 0,
  pass_last_checked_at timestamptz,
  signup_event_label text,
  join_session_id text,
  user_id text,
  converted_at timestamptz,
  referral_tier_mailed integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_email_uidx ON interest_list_signups(email);
CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_token_uidx ON interest_list_signups(unsubscribe_token);
CREATE INDEX IF NOT EXISTS interest_list_signups_created_idx ON interest_list_signups(created_at);
CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_share_token_uidx ON interest_list_signups(share_token);
CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_referral_slug_uidx ON interest_list_signups(referral_slug);
CREATE INDEX IF NOT EXISTS interest_list_signups_referred_by_idx ON interest_list_signups(referred_by_id);
CREATE TABLE IF NOT EXISTS site_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  interest_list_signup_id uuid,
  wave_id text,
  clerk_invitation_id text,
  source text NOT NULL DEFAULT 'manual',
  invited_by text,
  emailed boolean NOT NULL DEFAULT false,
  sent_at timestamptz NOT NULL DEFAULT now(),
  accepted_user_id text,
  accepted_at timestamptz,
  revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS site_invites_clerk_invitation_uidx ON site_invites(clerk_invitation_id);
CREATE INDEX IF NOT EXISTS site_invites_email_idx ON site_invites(email);
CREATE INDEX IF NOT EXISTS site_invites_wave_sent_idx ON site_invites(wave_id, sent_at);
CREATE INDEX IF NOT EXISTS site_invites_accepted_user_idx ON site_invites(accepted_user_id);
CREATE TABLE IF NOT EXISTS product_events (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  user_id text,
  session_id text,
  surface text NOT NULL,
  actor text NOT NULL,
  is_internal boolean NOT NULL DEFAULT false,
  properties jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_events_name_occurred_idx ON product_events(name, occurred_at);
CREATE INDEX IF NOT EXISTS product_events_user_occurred_idx ON product_events(user_id, occurred_at);
CREATE INDEX IF NOT EXISTS product_events_session_idx ON product_events(session_id);
CREATE TABLE IF NOT EXISTS waitlist_poll_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  option_id text NOT NULL,
  voter_key text NOT NULL,
  signup_id uuid,
  stars jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_poll_votes_voter_uidx ON waitlist_poll_votes(voter_key);
CREATE INDEX IF NOT EXISTS waitlist_poll_votes_option_idx ON waitlist_poll_votes(option_id);
CREATE TABLE IF NOT EXISTS broadcasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  recipient_count integer NOT NULL DEFAULT 0,
  sent_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS broadcasts_created_idx ON broadcasts(created_at);
CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id uuid NOT NULL,
  signup_id uuid NOT NULL,
  email text NOT NULL,
  sent_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS broadcast_recipients_pair_uidx ON broadcast_recipients(broadcast_id, signup_id);
CREATE INDEX IF NOT EXISTS broadcast_recipients_broadcast_idx ON broadcast_recipients(broadcast_id);
CREATE TABLE IF NOT EXISTS billing_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  event_id text NOT NULL,
  kind text NOT NULL,
  user_id text,
  amount_cents integer NOT NULL DEFAULT 0,
  mrr_delta_cents integer NOT NULL DEFAULT 0,
  effective_at timestamptz NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS billing_events_source_event_uidx ON billing_events(source, event_id);
CREATE INDEX IF NOT EXISTS billing_events_effective_idx ON billing_events(effective_at);
CREATE INDEX IF NOT EXISTS billing_events_user_effective_idx ON billing_events(user_id, effective_at);
CREATE INDEX IF NOT EXISTS billing_events_kind_effective_idx ON billing_events(kind, effective_at);
CREATE TABLE IF NOT EXISTS infra_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  period_month timestamptz NOT NULL,
  amount_cents integer NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS infra_costs_provider_month_uidx ON infra_costs(provider, period_month);
CREATE INDEX IF NOT EXISTS infra_costs_month_idx ON infra_costs(period_month);
CREATE TABLE IF NOT EXISTS gate_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  feature text NOT NULL,
  plan text NOT NULL,
  unlock_plan text,
  context jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gate_events_feature_created_idx ON gate_events(feature, created_at);
CREATE INDEX IF NOT EXISTS gate_events_user_created_idx ON gate_events(user_id, created_at);
CREATE TABLE IF NOT EXISTS credit_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text,
  kind text NOT NULL,
  grant_key text NOT NULL,
  plan text,
  micros_granted integer NOT NULL,
  micros_remaining integer NOT NULL,
  period_start timestamptz,
  period_end timestamptz,
  amount_cents integer,
  stripe_ref text,
  status text NOT NULL DEFAULT 'active',
  revoked_at timestamptz,
  revoked_reason text,
  micros_revoked integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_grants_key_uidx ON credit_grants(grant_key);
CREATE INDEX IF NOT EXISTS credit_grants_user_idx ON credit_grants(user_id, kind, status);
CREATE INDEX IF NOT EXISTS credit_grants_stripe_ref_idx ON credit_grants(stripe_ref);
CREATE TABLE IF NOT EXISTS credit_accounts (
  user_id text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS credit_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  micros integer NOT NULL,
  operation text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_holds_user_idx ON credit_holds(user_id, expires_at);
CREATE INDEX IF NOT EXISTS credit_holds_expires_idx ON credit_holds(expires_at);
CREATE TABLE IF NOT EXISTS plan_meter_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  meter text NOT NULL,
  period_key text NOT NULL,
  used integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS plan_meter_usage_uidx ON plan_meter_usage(user_id, meter, period_key);
CREATE INDEX IF NOT EXISTS admin_audit_log_action_idx ON admin_audit_log(action, created_at);
CREATE TABLE IF NOT EXISTS app_surface_flags (
  surface_key text PRIMARY KEY,
  hidden_at timestamptz NOT NULL DEFAULT now(),
  hidden_by text NOT NULL
);
CREATE TABLE IF NOT EXISTS constellation_settings (
  id integer PRIMARY KEY DEFAULT 1,
  filter_enabled boolean NOT NULL DEFAULT true,
  min_inbound_messages integer NOT NULL DEFAULT 3,
  min_outbound_messages integer NOT NULL DEFAULT 3,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  CONSTRAINT constellation_settings_single_row CHECK (id = 1)
);
CREATE TABLE IF NOT EXISTS org_brand_colors (
  name_key text NOT NULL,
  kind text NOT NULL,
  name text NOT NULL,
  hex text,
  domain text,
  source text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS org_brand_colors_key_uidx ON org_brand_colors(name_key, kind);
CREATE TABLE IF NOT EXISTS linkedin_avatars (
  slug text PRIMARY KEY,
  image_url text,
  source text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  next_check_at timestamptz,
  check_misses integer NOT NULL DEFAULT 0,
  blocked_at timestamptz,
  blocked_by text
);
CREATE INDEX IF NOT EXISTS linkedin_avatars_resolved_at_idx ON linkedin_avatars(resolved_at);
CREATE INDEX IF NOT EXISTS linkedin_avatars_next_check_idx ON linkedin_avatars(next_check_at) WHERE blocked_at IS NULL;
CREATE TABLE IF NOT EXISTS email_avatars (
  email_hash text PRIMARY KEY,
  image_url text,
  source text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  next_check_at timestamptz,
  check_misses integer NOT NULL DEFAULT 0,
  blocked_at timestamptz,
  blocked_by text
);
CREATE INDEX IF NOT EXISTS email_avatars_next_check_idx ON email_avatars(next_check_at) WHERE blocked_at IS NULL;
CREATE TABLE IF NOT EXISTS public_work_history (
  slug text PRIMARY KEY,
  answer jsonb,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  blocked_at timestamptz,
  blocked_by text
);
CREATE TABLE IF NOT EXISTS cloud_note_sources (
  user_id text NOT NULL,
  provider text NOT NULL,
  cursor text,
  backfilled_at timestamptz,
  next_scan_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  last_scan_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider)
);
CREATE INDEX IF NOT EXISTS cloud_note_sources_due_idx ON cloud_note_sources(next_scan_at);
CREATE TABLE IF NOT EXISTS cloud_note_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  provider text NOT NULL,
  file_id text NOT NULL,
  name text NOT NULL,
  web_url text,
  modified_at timestamptz,
  status text NOT NULL DEFAULT 'found',
  reason text,
  detected_by text NOT NULL DEFAULT 'rules',
  from_backfill integer NOT NULL DEFAULT 0,
  capture_job_id uuid,
  notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_note_files_user_file_uidx ON cloud_note_files(user_id, provider, file_id);
CREATE INDEX IF NOT EXISTS cloud_note_files_user_status_idx ON cloud_note_files(user_id, status);
CREATE TABLE IF NOT EXISTS site_settings (
  id integer PRIMARY KEY DEFAULT 1,
  stealth_enabled boolean,
  stealth_since timestamptz,
  waitlist_demo_enabled boolean,
  managed_ai_paused boolean,
  web_search_paused boolean,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  CONSTRAINT site_settings_single_row CHECK (id = 1)
);
CREATE TABLE IF NOT EXISTS startup_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category text NOT NULL,
  amount_usd real NOT NULL,
  incurred_at timestamptz NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cash_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  as_of timestamptz NOT NULL,
  balance_usd real NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS acquisition_spend (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL,
  amount_usd real NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fundraising_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  target_usd real NOT NULL,
  status text NOT NULL DEFAULT 'open',
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fundraising_investors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL REFERENCES fundraising_rounds(id),
  name text NOT NULL,
  amount_usd real NOT NULL,
  committed_at timestamptz NOT NULL,
  received_at timestamptz,
  note text
);
CREATE TABLE IF NOT EXISTS non_dilutive_funding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  kind text NOT NULL,
  form text NOT NULL DEFAULT 'cash',
  repayable boolean NOT NULL DEFAULT false,
  repaid_usd real NOT NULL DEFAULT 0,
  amount_usd real NOT NULL,
  awarded_at timestamptz NOT NULL,
  received_at timestamptz,
  expires_at timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  title text NOT NULL,
  starts_at timestamptz,
  ends_at timestamptz,
  timezone text,
  venue text,
  city text,
  url text,
  role text NOT NULL DEFAULT 'attended',
  source text NOT NULL DEFAULT 'manual',
  provider text,
  provider_event_id text,
  description text,
  organizer_name text,
  organizer_url text,
  attendance_mode text,
  cover_image_url text,
  cover_source_url text,
  theme_color text,
  theme_source text,
  theme_locked integer NOT NULL DEFAULT 0,
  attendee_count integer,
  notes text,
  discovered_via text,
  rsvp_status text,
  role_source text,
  dismissed_at timestamptz,
  enrich_due_at timestamptz,
  enrich_attempts integer NOT NULL DEFAULT 0,
  enriched_at timestamptz,
  enrich_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS event_companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role text NOT NULL,
  source text NOT NULL,
  evidence text,
  dismissed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS target_companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  priority integer NOT NULL DEFAULT 2,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS event_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  kind text NOT NULL,
  value text NOT NULL,
  event_id uuid REFERENCES events(id) ON DELETE SET NULL,
  source text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS event_attendees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  full_name text,
  email text,
  company text,
  title text,
  linkedin_url text,
  x_handle text,
  phone text,
  attendee_role text,
  source text NOT NULL DEFAULT 'paste',
  external_ref text,
  ai_note jsonb,
  person_key_kind text,
  person_key_value text,
  spoke_to integer NOT NULL DEFAULT 0,
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  converted_at timestamptz,
  identity_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS event_provider_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  provider text NOT NULL,
  auth_kind text NOT NULL,
  label text,
  account_ref text,
  api_key_encrypted text,
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  scopes text,
  status text NOT NULL DEFAULT 'active',
  last_synced_at timestamptz,
  sync_cursor jsonb,
  next_sync_at timestamptz,
  sync_status text,
  sync_started_at timestamptz,
  sync_error text,
  sync_failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS connector_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  connector_id text NOT NULL,
  auth_kind text NOT NULL,
  label text,
  account_ref text,
  api_key_encrypted text,
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  scopes text,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active',
  last_synced_at timestamptz,
  sync_cursor jsonb,
  next_sync_at timestamptz,
  sync_status text,
  sync_started_at timestamptz,
  sync_error text,
  sync_failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS connector_connections_user_uidx ON connector_connections(user_id, connector_id);
CREATE INDEX IF NOT EXISTS connector_connections_due_idx ON connector_connections(next_sync_at) WHERE next_sync_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS external_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  connector_id text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  remote_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS external_links_entity_uidx ON external_links(user_id, connector_id, entity_type, entity_id);
CREATE TABLE IF NOT EXISTS connector_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  connector_id text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  claimed_by uuid,
  claimed_until timestamptz,
  last_error text,
  last_attempted_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS connector_outbox_action_uidx ON connector_outbox(user_id, connector_id, action, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS connector_outbox_due_idx ON connector_outbox(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS email_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  provider text NOT NULL,
  from_email text NOT NULL,
  from_name text,
  to_emails jsonb NOT NULL,
  cc jsonb NOT NULL DEFAULT '[]'::jsonb,
  bcc jsonb NOT NULL DEFAULT '[]'::jsonb,
  subject text NOT NULL,
  body_text text NOT NULL,
  body_html text,
  contact_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  origin text NOT NULL,
  origin_ref text,
  idempotency_key text,
  status text NOT NULL DEFAULT 'queued',
  send_at timestamptz NOT NULL,
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  claimed_by uuid,
  lease_until timestamptz,
  last_error text,
  failure_kind text,
  rfc_message_id text NOT NULL,
  provider_message_id text,
  provider_thread_id text,
  in_reply_to_send_id uuid,
  in_reply_to_rfc_id text,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  dismissed_at timestamptz,
  own_words boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_sends_idempotency_uidx ON email_sends(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND (status IN ('queued','sending','sent') OR failure_kind = 'ambiguous');
CREATE INDEX IF NOT EXISTS email_sends_due_idx ON email_sends(send_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS email_sends_user_created_idx ON email_sends(user_id, created_at);
CREATE INDEX IF NOT EXISTS email_sends_user_status_idx ON email_sends(user_id, status);
CREATE INDEX IF NOT EXISTS email_sends_contact_ids_idx ON email_sends USING gin (contact_ids);
CREATE TABLE IF NOT EXISTS contact_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  value text NOT NULL,
  source text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS contact_merges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  winner_contact_id uuid NOT NULL,
  loser_contact_id uuid NOT NULL,
  loser_snapshot jsonb NOT NULL,
  repointed jsonb NOT NULL DEFAULT '{}'::jsonb,
  deleted jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'in_progress',
  reason text,
  confidence real,
  merged_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS draft_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  surface text NOT NULL,
  kind text NOT NULL,
  ai_text text NOT NULL,
  final_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  learned_at timestamptz
);
CREATE INDEX IF NOT EXISTS draft_edits_user_idx ON draft_edits(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS draft_fingerprints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  text_hash text NOT NULL,
  runs text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS draft_fingerprints_user_text_uidx ON draft_fingerprints(user_id, text_hash);
CREATE TABLE IF NOT EXISTS contact_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'field',
  field text,
  before jsonb,
  after jsonb,
  source text,
  status text NOT NULL DEFAULT 'applied',
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS contact_changes_user_idx ON contact_changes(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS contact_changes_open_suggestion_uidx ON contact_changes(contact_id, field) WHERE status = 'suggested';
CREATE TABLE IF NOT EXISTS duplicate_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  contact_a_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  contact_b_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  reason text NOT NULL,
  confidence real NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE TABLE IF NOT EXISTS meeting_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  title text,
  attendees jsonb NOT NULL DEFAULT '[]',
  capture_surface text,
  includes_mic integer NOT NULL DEFAULT 1,
  recorder_id text,
  status text NOT NULL DEFAULT 'recording',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  duration_ms integer NOT NULL DEFAULT 0,
  off_deepgram_ms integer NOT NULL DEFAULT 0,
  last_seq integer NOT NULL DEFAULT -1,
  digest jsonb,
  digest_error text,
  note_batch_id uuid,
  calendar_event_key text,
  calendar_series_id text,
  user_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS meeting_transcript_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES meeting_sessions(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  seq integer NOT NULL,
  start_ms integer NOT NULL,
  end_ms integer NOT NULL,
  text text NOT NULL,
  engine text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS speech_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  kind text NOT NULL,
  seconds integer NOT NULL DEFAULT 0,
  source text NOT NULL,
  session_id uuid,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meeting_sessions_user_status_idx ON meeting_sessions(user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS meeting_segments_session_seq_uidx ON meeting_transcript_segments(session_id, seq);
CREATE INDEX IF NOT EXISTS meeting_segments_user_idx ON meeting_transcript_segments(user_id);
CREATE TABLE IF NOT EXISTS capture_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  transcript text,
  page_count integer NOT NULL DEFAULT 0,
  sources text,
  error text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS capture_handoffs_token_uidx ON capture_handoffs(token_hash);
CREATE INDEX IF NOT EXISTS capture_handoffs_expiry_idx ON capture_handoffs(expires_at);
CREATE TABLE IF NOT EXISTS capture_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  source_kind text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  entry_point text NOT NULL DEFAULT 'capture',
  seed_contact_id uuid,
  input_text text,
  input_hints jsonb NOT NULL DEFAULT '{}'::jsonb,
  ingested_blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  photo_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  transcription_engine text,
  source_text text,
  source_hash text,
  meeting_session_id uuid,
  event_id uuid,
  result jsonb,
  decisions jsonb NOT NULL DEFAULT '{}'::jsonb,
  claim_token text,
  claimed_at timestamptz,
  note_batch_id uuid,
  error text,
  stall_resumes integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS capture_jobs_user_status_idx ON capture_jobs(user_id, status, updated_at);
CREATE INDEX IF NOT EXISTS capture_jobs_stall_idx ON capture_jobs(status, updated_at);
CREATE TABLE IF NOT EXISTS email_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  provider text NOT NULL DEFAULT 'gmail',
  thread_id text NOT NULL,
  last_message_id text NOT NULL,
  subject text NOT NULL DEFAULT '',
  participants jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_direction text NOT NULL DEFAULT 'in',
  decision text NOT NULL,
  triage_score integer NOT NULL DEFAULT 0,
  status text NOT NULL,
  claim_token uuid,
  claimed_at timestamptz,
  stall_resumes integer NOT NULL DEFAULT 0,
  processed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_threads_thread_uidx ON email_threads(user_id, provider, thread_id);
CREATE INDEX IF NOT EXISTS email_threads_pending_idx ON email_threads(user_id, status) WHERE status = 'pending_ai';
CREATE TABLE IF NOT EXISTS email_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  thread_row_id uuid NOT NULL REFERENCES email_threads(id) ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'rule',
  kind text NOT NULL,
  company text,
  role text,
  stage text,
  occurred_at timestamptz NOT NULL,
  due_at timestamptz,
  summary text NOT NULL,
  evidence_quote text NOT NULL DEFAULT '',
  confidence real NOT NULL DEFAULT 0,
  people jsonb NOT NULL DEFAULT '[]'::jsonb,
  asks jsonb NOT NULL DEFAULT '[]'::jsonb,
  dismissed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_events_rule_uidx ON email_events(thread_row_id, kind) WHERE source = 'rule';
CREATE INDEX IF NOT EXISTS email_events_user_idx ON email_events(user_id, occurred_at);
CREATE TABLE IF NOT EXISTS recruiting_overrides (
  user_id text NOT NULL,
  company_key text NOT NULL,
  hidden_at timestamptz,
  stage text,
  stage_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, company_key)
);
CREATE TABLE IF NOT EXISTS ignored_people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  name_key text NOT NULL,
  display_name text NOT NULL,
  reason text NOT NULL,
  context text,
  company text,
  capture_job_id uuid,
  note_batch_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ignored_people_user_name_uidx ON ignored_people(user_id, name_key);
CREATE TABLE IF NOT EXISTS page_views (
  id uuid PRIMARY KEY,
  visitor_hash text NOT NULL,
  session_id text NOT NULL,
  user_id text,
  route text NOT NULL,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  country text,
  region text,
  city text,
  device text NOT NULL,
  is_bot boolean NOT NULL DEFAULT false,
  is_internal boolean NOT NULL DEFAULT false,
  dwell_ms integer,
  load_ms integer,
  nav_type text,
  lcp_ms integer,
  inp_ms integer,
  cls_milli integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS page_views_created_idx ON page_views(created_at);
CREATE INDEX IF NOT EXISTS page_views_route_created_idx ON page_views(route, created_at);
CREATE INDEX IF NOT EXISTS page_views_session_idx ON page_views(session_id, created_at);
CREATE INDEX IF NOT EXISTS page_views_visitor_idx ON page_views(visitor_hash, created_at);
CREATE INDEX IF NOT EXISTS page_views_country_created_idx ON page_views(country, created_at);
CREATE INDEX IF NOT EXISTS page_views_internal_created_idx ON page_views(is_internal, created_at);
CREATE TABLE IF NOT EXISTS metrics_daily (
  day date NOT NULL,
  metric text NOT NULL,
  dim text NOT NULL DEFAULT '',
  value bigint NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, metric, dim)
);
`;

// NOTE: the admin-console indexes are deliberately NOT in the DDL template above. Several of
// them cover columns (`user_settings.email`, `last_active_at`) that the template's CREATE
// TABLE does not declare — they only exist after the column migrations below run, so an
// index here fails the whole bootstrap on a fresh database. They live in
// ADMIN_V2_STATEMENTS instead, which both engines run after their column pass.

/**
 * Schema version.
 *
 * **Bump this whenever you add DDL** — to the `DDL` template, `SCALE_DDL`, `alters`,
 * `ADMIN_V2_STATEMENTS`, or the `ensureColumn` calls in `migratePglite`. A database whose
 * recorded version already matches skips the entire sweep, so new DDL that arrives without
 * a bump never runs on an instance that has already migrated.
 *
 * The gate exists because `getDb()` replayed every one of those statements on the cold
 * start of each serverless instance — ~165 sequential HTTPS round trips on `neon-http`, all
 * of them no-ops after the first deploy, blocking the first request. One SELECT confirms a
 * warm schema instead. A database with no version row (anything migrated before this
 * shipped) reads as out of date and takes the full pass once.
 *
 * v17 = note processing tables (note_batches, interaction_mentions, action_items,
 * contact_briefs) plus reminder/interaction provenance columns.
 * v18 = legacy action-item backfill guards on jsonb_typeof(action_items) = 'array'.
 * v19 = YC-mode read indexes (startup_expenses, cash_snapshots, acquisition_spend,
 * fundraising_rounds/investors) plus the admin audit-log lookup index.
 * v20 = the Money section's cash ledger and cost tables.
 * v21 = the merge of the two: a database stamped 19 is missing v20's tables and one
 * stamped 20 is missing v19's indexes, so neither number can stand for both.
 * v22 = non_dilutive_funding, plus fundraising_investors.received_at.
 * v23 = contact_embeddings.content_hash (hybrid contact search).
 * v24 = ops_alert_state (the production-readiness ops sweep's alert ledger).
 * v25 = imports.stall_resumes (the process-stalled cron's give-up counter).
 * v26 = rate_limit_buckets (DB-backed rate limiting for chat, capture, and avatar resolve).
 * v27 = contact_profiles + contact_experiences (LinkedIn experience extraction).
 * v28 = the constellation filter: constellation_settings, contacts.constellation_pin,
 * interactions.direction, and the partial index that keeps the eligibility aggregate an
 * index-only scan once `direction` joins its predicate.
 * v29 = feedback triage columns (area, category, status, status_changed_at/by,
 * resolution_note) plus the feedback_screenshots child table.
 *
 * (Three branches have now collided on a number here, and each time the one that merged
 * second had to move: the feedback work called itself 27, then 28, and lands as 29. The
 * rule is the one v21 records — a database stamped N by the branch that merged first has
 * none of the second branch's DDL, so re-using N would skip the sweep on every instance
 * that had already migrated, and the columns would simply never appear.)
 *
 * v30 = continuous provider sync: sync_cursor/next_sync_at/sync_status/sync_started_at/
 * sync_error/sync_failures on both connection tables, plus their partial due indexes.
 * v31 = the connector platform: api_keys, api_idempotency_keys, webhook_endpoints,
 * outbound_webhook_deliveries.
 * v32 = the events feature: events, event_attendees, event_provider_connections.
 * v33 = duplicate prevention: contact_identities (the unique index that actually stops
 * duplicates being created), contact_merges (a merged contact archived whole, so the
 * loser's row can be deleted rather than flagged), duplicate_suggestions (name-tier
 * matches, which no longer auto-merge).
 * v34 = chat_messages.attached_contacts: the people attached to a chat question (#141).
 * v35 = the last-interaction index the chat composer's person pickers order on (#141).
 * v36 = user_settings.wispr_api_key_encrypted: the voice-note transcription key (#161).
 * v38 = capture_handoffs: the phone-to-desktop scanning handoff (#143). Written as 33,
 * then 34, and moved each time another branch landed first with that number. It skips
 * 37 instead of taking the next free integer, because 37 is #146's open claim. (36 was
 * skipped too while it was unsafe: #146's pre-merge preview builds stamped it onto the
 * production database with different DDL. #141's v35 deploy re-stamped that database
 * before #161 took 36, so #161's DDL still ran.) A number some database may already hold
 * is the one choice that silently skips this table, so the next free integer was not free.
 * v39 = events revision: organizer_name, organizer_url, attendance_mode on events. Also
 * built as 33 and moved when duplicate prevention landed first — the fifth collision, and
 * the same rule: re-using 33 would have left those columns unapplied on every database
 * main had already stamped.
 * v40 = contact photo cooldown (#146): contacts.profile_image_checked_at. This PR has been
 * 33, 36 and 37 in turn. 37 was reserved for it (#152 skipped past it to 39), but it can't
 * be reused now: this branch's own preview stamped 37 onto the preview database with DDL
 * that predates #152's columns, so a 37 carrying them would skip on that database. 38 is
 * claimed by the scan-notes branch. Also worth knowing: until Sep 11 2026 Preview shared
 * Production's DATABASE_URL, so preview builds stamped production directly. Previews now
 * migrate their own Neon project.
 * v41 and this branch's own 40 = capture_handoffs again, renumbered as main's DDL was
 * merged in (#161's column, then #152's). Neither reached main, and this branch's 40 is not
 * main's v40 above: two different DDL sets carried that number, so neither 40 nor 41 is
 * safe to reuse. Merging another branch's DDL is a DDL change, so it takes a new number:
 * a database a pre-merge build already stamped would otherwise skip the merged-in columns
 * (this worktree's own did, and every user_settings read failed).
 * v42 = meeting capture (#163): meeting_sessions, meeting_transcript_segments.
 * v43 = capture_handoffs with #146's v40 column merged in. Never reached main.
 * v45 = capture_handoffs with #163's v42 tables merged in. Builds of this branch pushed at 43
 * lack those tables, so 43 cannot carry them. 44 is claimed by admin-console-page-metrics.
 * v47 = page_views (first-party traffic analytics). Built as 33, then carried 44 and 46 on
 * its branch, moving each time main's DDL merged in (meeting capture, then scan notes):
 * this PR's previews stamped each of those numbers without the merged-in tables, so
 * neither can carry them. 44 and 46 are burned for the same reason 40, 41 and 43 are.
 * v49 = capture history (#164): the capture_photos table and note_batches.input_sources.
 * Built as 41, then 46 (see v47 — burned by the page_views branch too), then 48 — which
 * the event-platform branch below also landed on independently. Same DDL-change rule:
 * two branches on one number means one of them silently never runs its migration.
 *
 * (Make that four. This branch has been renumbered 27/28 -> 28/29 -> 29/30 -> 30/31 as the
 * LinkedIn, constellation and feedback branches each landed first. If this one collides
 * too, renumber and regenerate scripts/schema-ddl.lock.json rather than reusing 34.)
 */
// Pick a number above anything ANY branch has claimed and anything a database may already
// be stamped with, not just one above main. A repeated version is the one real failure
// mode this counter has. The alters are all `IF NOT EXISTS` and merge harmlessly, but a
// collision means one branch's DDL never runs. The changelog above says which numbers are
// taken and why 44 is skipped.
// 34 and 35 are this branch's, above main's 33 (duplicate prevention, #148). 33 was
// skipped here deliberately while it was still claimed by unmerged branches — a repeated
// version is the one real failure mode this counter has, since the alters are all
// `IF NOT EXISTS` and concatenate harmlessly on merge but a collision means one branch's
// DDL never runs. That skip is why this merge resolved to a number rather than a clash.
//
// Two bumps on this branch because the guard requires one per DDL change: 34 added
// `chat_messages.attached_contacts`, 35 the last-interaction index the composer's pickers
// order on.
//
// 39 is the events revision (PR #152): organizer_name, organizer_url, attendance_mode on
// events. Built as 33, moved to 34 when #148 took 33, and moved again here because while it
// waited 34-36 landed on main and 37 and 38 were claimed by open branches. Every step was
// the same rule — a shared number means one branch's DDL silently never runs.
//
// 40 = event discovery: discovered_via, rsvp_status, role_source, dismissed_at,
// enrich_due_at and enrich_attempts on events, plus the event_aliases table and its unique
// index. If another branch lands 40 first, renumber to the next free value and regenerate
// scripts/schema-ddl.lock.json rather than reusing it.
//
// 41 = cross-event identity: person_key_kind/person_key_value on event_attendees and the
// index the "people you keep seeing" aggregate groups on.
//
// 42 = companies at events: the event_companies and target_companies tables, events.kind,
// user_settings.schools, and the generated company_key on event_attendees (in SCALE_DDL,
// with the indexes, because a generated column must exist before an index can read it).
//
// 43 = the repair for a v40 mistake: the `event_aliases` entry in `alters` had three
// CREATE TABLEs spliced into one string, which PGlite and Neon both reject as "multiple
// commands" — so on any database that already existed, `event_aliases` was never created and
// discovery would have failed on its first write. A version bump is the only thing that
// re-runs the sweep on an instance already stamped 40, 41 or 42.
//
// 46 = everything above (the event-platform work, built as 40-43) renumbered past main's
// 40-45 and the 44 that admin-console-page-metrics has claimed. Those four numbers carried
// different DDL on main — contact photo cooldown, capture handoffs, meeting capture — so
// reusing any of them would have left this branch's tables unapplied on every database main
// had already stamped. None of 40-43 as built here ever reached a deployed database.
//
// 48 = the same event-platform DDL again, with main's v47 (page_views) merged in. 46 cannot
// carry it twice over: the traffic-analytics branch's previews stamped 46, and so did this
// PR's own preview (#168) — with the event tables but without page_views. 47 is main's.
//
// 49 = capture history (#164): the capture_photos table and note_batches.input_sources.
// Landed on 48 independently of the event-platform branch above — two different DDL sets
// cannot share one number, so this one moves again.
//
// 50 = user_settings.desktop_notifications_enabled, so the desktop-notification preference
// syncs across devices instead of living only in one browser's localStorage.
// 51 = capture jobs (the /capture redesign): capture_jobs (with photo_ids), ignored_people,
// and capture_handoffs.capture_job_id. Built as 50 before #164 merged, then 51 once #164
// took 49 and settings-page-improvements took 50.
// 52 = the same capture tables, re-stamped: the preview database was stamped 51 by this
// branch BEFORE main's 50 (desktop_notifications_enabled) was merged in, so a database at
// 51 must still pick up that column. Nothing is new at 52; the bump only forces the pass.
// 53 = recruiter scan v2: recruiter_scan_state (per-user watermark so a bounded, incremental
// Gmail query replaces the full-mailbox walk that was blowing the Gmail "Total Query Cost"
// quota). Built as 34 before this branch merged main's DDL through 52.
// 54 = provider status + upgrade celebrations: admin_provider_snapshots,
// plan_upgrade_events and their three indexes. Built on 49, renumbered to 51 when main
// took 49 (capture history) and 50 (desktop notifications), to 53 when main took 51 and
// 52 for the capture redesign, and now to 54 because main's recruiter scan v2 landed on
// 53 first. Note the shape of that collision: both sides wrote `SCHEMA_VERSION = 53`, so
// git merged that line without a conflict and only the changelog above it clashed. The
// number agreeing is exactly what makes reuse silent — a database stamped 53 by a
// recruiter-scan build would skip this branch's two tables and nothing would fail.
//
// 55 = interest_list_signups.share_token + referred_by_id, the share link and referral
// moons behind the /interest boarding pass. Built as 52, then 54, before this merge of
// main revealed 54 was ALSO the provider-status branch's number — the same silent
// collision described above, one entry later. Both sides again agreed on the literal
// `SCHEMA_VERSION = 54`, so only this changelog conflicted; a database already at 54 from
// either branch still needs this table's two columns, hence one more bump rather than
// reusing the number either side shipped it under.
//
// 58 = user_settings.terms_accepted_at, terms_version and timeline_backfill_enabled (launch
// Phase 1: recorded Terms consent and the opt-in LinkedIn timeline backfill). 56 is claimed by
// three open branches (calendar enrichment, both outreach redesigns) and 57 by the AI-key
// gating branch, whose columns are different — and whose bump was still UNPUSHED, so the
// "scan every remote branch" rule could not see it. Two branches sharing a number is the
// trap in docs: a database stamped 57 by that branch would never run these ALTERs.
//
// 59 = launch Phase 2: user_settings.subscription_event_at (the Stripe ordering clock) and
// the partial unique index on user_settings.stripe_customer_id, stripe_processed_events
// (webhook dedupe), data_purge_runs (the resumable deletion ledger), and
// recruiters.created_by_user_id plus user_recruiter_links.email/phone/linkedin_url with
// their one-time PII backfill in alters.
// 60 = embedding_failures, the backfill's mark for rows the provider refused on their
// own, so one poison row stops failing its batch every hour (launch phase 3a).
//
// 61 = user_settings.lifetime_checkout_session_id + lifetime_checkout_started_at, the pending
// Lifetime checkout the AI gate asks Stripe about before refusing a just-paid account. Built
// as 57; renumbered past every open claim at PR time — 56 (calendar-contact-enrichment,
// outreach-redesign ×2) and 58/59/60 (the launch-p1/p2/p3 stack). A database stamped by any
// of those must still pick these columns up, which only a higher number guarantees.
//
// 62 = the meeting-notes workflow, in ONE bump: contact_opportunities (typed opportunity
// capture, replacing the untyped contacts.opportunities array, which survives as a derived
// mirror); job_feed_sources / job_postings / job_posting_matches (the internship feed that
// turns a posting at a watched company into a suggestion); contacts.cadence_days/_phrase/
// _source/_set_at (a rhythm the notes stated); reminders.origin/confidence_score (explicit
// vs. inferred next steps); contact_briefs.next_step; capture_jobs.batch_group_id/
// source_label/mention_picks (one uploaded file = one meeting, plus the contacts an @-pick
// named); and contacts.search_tsv REBUILT to include opportunities at weight C, so a
// referral is findable by keyword and not only by the semantic arm.
//
// Built as 56 and 57 — two bumps, because the search_tsv rebuild redefines a generated
// column and a database already stamped 56 would have skipped it. Collapsed back to one on
// merging main, which had moved to 61: no database can ever have been stamped 62, so the
// whole set arrives together and the split has nothing left to protect. Renumbered past
// main's 61 and past the 56/58/59/60 claims its comment above records.
//
// 64 = merging main (61, 62) into the launch stack (58, 59, 60). No DDL of its own. A
// database stamped 62 by main never ran 58-60's statements, and one stamped 60 by the launch
// stack never ran 61-62's, so only a number above both makes each pick up the other. 63 is
// claimed by the unpushed onboarding-flow-revision worktree, the same trap 57 was.
//
// 65 = launch Phase 4 polish: no DDL. Two idempotent data migrations at the end of
// `alters` — calendar feed tokens hashed in place, li-event interactions tagged ai_derived.
//
// 66 = the reminders redesign: no DDL. One idempotent data migration at the end of `alters`
// folds the legacy `completed` reminder status into `done`. Checked against every remote
// branch on Sep 18 2026: none claimed anything above main's 65.
//
// 67 = reminder_lists.icon / .color, for the list editor. Its own bump rather than folded into
// 66: PR #220's preview build may already have stamped its preview database 66, which would
// then skip these columns. Checked against every remote branch on Sep 18 2026.
//
// 68 = page_views.load_ms + nav_type, the page-load timing the navigation-speed work is
// measured by (PR #222). Built as 67; renumbered past #220's 66 and 67.
//
// 69 = merging main (66, 67) into #222 (68). No DDL of its own. #222's preview builds stamped
// the shared preview database 68 WITHOUT 67's reminder_lists columns, so a merged build at
// 68 would skip them there; only a number above both makes every database pick up both.
//
// 70 = chat_threads.context_note: freeform context the user types for one chat conversation
// (never extracted into contacts). Built as 34, then 63, before this branch merged main's DDL
// through 69; renumbered past every claim (checked against all remote branches and local
// worktrees on Sep 18 2026: none above 69).
//
// 71 = the AI cost work's first schema: contact_briefs.input_hash (skip a brief regeneration
// whose inputs did not change) and the ai_result_cache table (recruiter verdicts, extension
// profile reads, follow-up drafts keyed by exactly what was asked). Checked against every
// remote branch and local worktree on Sep 19 2026: none above 70.
//
// 72 = ai_batch_jobs: background AI work submitted to a provider's Batch API (half price,
// results minutes to a day later). Checked against every remote branch on Sep 19 2026.
//
// 73 = user_settings.ai_model_migrated_from, plus the move of accounts on the old Gemini
// default (3.5 Flash) to 3.8 Flash — half the price, and the eval in docs/ai-evals/ found
// nothing lost. Checked against every remote branch on Sep 19 2026.
//
// 74 = connector_connections: one credential row per (user, connector) for every connector
//      that is not Gmail or Outlook, with a capabilities list so write-back stays opt-in.
//      71-73 were already claimed on other branches (checked against every remote branch and
//      local worktree on Sep 19 2026: both ai-api-optimization and mcp-server-vision-5e9a07
//      are at 73, the highest found).
//
// 75 = external_links + connector_outbox: at-least-once write-back to other systems, with
//      the remote id recorded so a re-send updates instead of duplicating. Re-checked against
//      every remote and local branch on Sep 20 2026: 74 (this branch) was the highest found.
//
// 76 = connector_outbox.claimed_by + claimed_until: the outbox claim becomes an identity with
//      its own lease, instead of overloading next_attempt_at as the lock and `attempts` as the
//      mutual-exclusion token. The overloaded version double-delivered, because enqueue's
//      `attempts: 0` revive made a stale drain's token recur (ABA). Re-checked against every
//      remote and local branch on Sep 20 2026: 75 (this branch) was the highest found.
//
// 77 = agent_send_requests: messages an assistant drafted through MCP, held until the user
// approves them in Orbit. Built as 73, which main then took for the AI model migration above
// — and because BOTH sides wrote `SCHEMA_VERSION = 73`, that line merged silently with no
// conflict, which would have left every database main had already stamped 73 skipping this
// table forever. Renumbered past 74-76, claimed by the unpushed integrations-strategy
// worktree (connector_connections, external_links + connector_outbox, and the outbox lease).
// Checked against every remote branch and local worktree on Sep 20 2026.
//
// 78 = showing the chat its own work: chat_messages.activity (the stages an answer actually
// ran, with their real counts and durations), plus feedback and feedback_note for thumbs on
// an answer. Checked against all 493 refs on Sep 20 2026 — main was at 77, and the only
// other claimant of 77 is the unmerged mcp-server-vision branch, which has the same silent
// collision described above waiting for it. 78 is free.
//
// 79 = memory_chunks: the user's own writing, chunked and retrievable at passage level, plus
// tsvector columns on `interactions` and `reminders` — the first full-text index either has
// ever had. Chat could rank a contact by a note it then could not quote from, because notes
// were embedded as one blob per contact and the prompt took the head of the field.
//
// NOT 78. 78 was claimed by the unpushed `recursing-matsumoto-4f1d1d` worktree (chat ask-bar
// narration), whose own changelog note says "78 is free" — it was, when that line was
// written. 76 is likewise claimed by the unpushed `brave-bouman-df6c4f` worktree. This is the
// third time a number has been contested, so: the scan has to cover `git worktree list`, not
// just the remote. Checked against every remote branch AND all 69 local worktrees on
// Sep 20 2026; 78 was the highest found anywhere.
// 82 = chat_messages.evidence — citations for a chat answer, keyed by the `[eN]` id each
// interaction or contact's summary/notes was cited under. Branch B, item 1 of the chat plan.
// #252 (chat UX branch) holds 80/81 unmerged; rescanned against every local and remote ref on
// Sep 22 2026 — nothing else claims 82.
//
// 83 = chat_messages.proposed_actions — log/remind/follow-up actions a chat answer PROPOSED,
// never one it took; a person's own click is the only path to the real write. Branch B, item
// 2. Rescanned against every local and remote ref on Sep 22 2026 — nothing claims 83.
//
// 84 (landed in main via PR #256) = user_settings.typesafe_api_key_encrypted — a person's own
// TypeSafe key, for Jev, the decision model behind the recruiter gate and the chat rerank
// (src/lib/decisions/).
//
// 85 (landed in main via PR #252, chat-ux-features-v2) = user_settings.writing_instructions
// and chat_messages.slot/version/is_active, for the chat Context sheet's writing preferences
// and edit-and-regenerate on the last turn of a chat.
//
// NOT 83 anymore. Both 84 and 85 above landed in main while this branch (chat-source-chips)
// was still in review. Rescanned against every remote branch and every local worktree on
// Sep 22 2026, after merging main (now at 85) into this branch a second time; 86 is still
// the highest found anywhere and is still free.
//
// 87 = merging main (77-86) into the connector foundation branch (74, 75, 76). No DDL of its
// own. Same rule as 69 above: this branch's preview databases are stamped 76 WITHOUT main's
// 77-86 columns, and main's are stamped 86 without 74-76, so only a number above both makes
// every database pick up both halves. Rescanned against every remote branch and every local
// worktree on Sep 22 2026: 86 was the highest found anywhere.
//
// 88 = memory_chunks.source_hash — what the passage index was built from, so an edited note
// can be told from an unindexed one. The sweep's claim was a pure anti-join ("has no
// passages"), so an interaction was indexed once and never revisited: editing a note left its
// original passages in the index, and chat could quote text the user had since rewritten or
// deleted. Five paths change that text and three of them are bulk (import upsert, calendar
// ingest upsert, calendar event update), so a write-path hook could not have covered it.
//
// NOT 87. That is held by the unpushed `brave-bouman-df6c4f` worktree
// (claude/orbit-integrations-strategy-0b8be6), which took it for its own main merge. Scanned
// every remote branch and every local worktree on Sep 22 2026: 87 was the highest found
// anywhere, so this takes 88.
//
// 89 = merging main (88) into the connector foundation branch (74-76, 87). No DDL of its own,
// and the third time this branch has needed one: its preview databases are stamped 87 WITHOUT
// main's `memory_chunks.source_hash`, and main's are stamped 88 without 74-76, so only a
// number above both makes every database pick up both halves. Scanned every remote branch and
// every local worktree on Sep 23 2026: 88 was taken by main and 90-95 by five other branches,
// and 89 was free between them.
// 89 (also) = speech_usage, meeting_transcript_segments.speaker, and the Deepgram engine value;
// also drops user_settings.wispr_api_key_encrypted, retired with Wispr in #245 and kept
// until now so the removal and its migration were one version, not two. 87 and 88 were
// already claimed (integrations-strategy, and the re-chunk fix in #263). Rescanned against
// every remote branch and every local worktree on Sep 22 2026.
//
// 95 = the review fixes on the same Deepgram branch: meeting_sessions.off_deepgram_ms (the
// audio a meeting did not spend on Orbit's key, so a fallback stretch is not charged to the
// user's meeting cap) and user_settings.speech_tag_id plus its partial unique index (the
// opaque per-account identifier that replaced the raw Clerk user id in the `shortform:` tag
// Deepgram keeps in its usage records). 90 through 93 were already claimed while this branch
// was in review — leads-p2-teams, calendar-connections-apple, leads-p3-pipeline and
// onboarding-flow-revision-b7be62.
//
// NOT 94 anymore. This branch wrote 94 and so, thirteen minutes earlier the same morning, did
// `claude/leads-p4-hubspot` (63f2e17e) — the same silent collision 53, 54 and 73 above record,
// and for the same reason: both sides scanned, both sides were right at the time, and neither
// line would have conflicted on merge. Rescanned against every remote ref, every local branch
// and every worktree's working file on Sep 23 2026 immediately before committing: 94 is the
// highest claimed anywhere, and 95 is free.
//
// 96 = no new DDL of its own. This branch merged main (then at 88, carrying
// memory_chunks.source_hash) after preview builds had already stamped databases with 95, and
// `reconcileSchema` only runs when the stored version differs — so those databases would have
// matched 95, skipped the merged-in column, and 500'd on it, which is exactly what PR #143 hit
// in September. The merge itself is what needs the new number. Rescanned every remote ref,
// every local branch and every worktree's working file on Sep 23 2026: 95 was this branch's
// own, 94 the highest elsewhere, so 96 is free.
// 97 = merging main (89, 95, 96 — Deepgram and the re-chunk fix) into the connector
// foundation branch (74-76, 87, 89). No DDL of its own, and the fourth time this branch has
// needed one. Note the 89 above it: main and this branch both wrote 89, thirteen entries
// apart, the same silent collision 53, 54, 73 and 94 record — neither line conflicted on
// merge, and only the fingerprint check saved the databases stamped by one build and served
// by the other. This branch's preview databases are stamped 89 WITHOUT main's Deepgram
// columns, and main's are stamped 96 without 74-76, so only a number above both makes every
// database pick up both halves. Scanned every remote ref, every local branch and every
// worktree's working file on Sep 23 2026: 96 was the highest found anywhere.
// 98 = user_settings.inbound_log_token (+ created/last-received) and its partial unique
// index: the BCC logging address, `log-<token>@<domain>`. The column holds the token's
// SHA-256, never the token — same rule as calendar_feed_token, and a sharper one, because
// this address is a WRITE path into the account rather than a read of it.
//
// NOT 96 anymore. This branch wrote 96 and so did the Deepgram branch's own main merge, two
// entries up — the fifth silent collision this log records, and caught only because both
// landed before either merged. Rescanned every remote ref, every local branch and every
// worktree's working file on Sep 23 2026: 97 is the connector foundation's own merge below
// this one, so 98 is free.
//
// 99 = apple_connections (an iCloud CalDAV connection — an app-specific password rather than
// OAuth tokens) and calendar_sources (one row per calendar Orbit can read, for all three
// providers; the sync cursor moves down from the connection to the calendar, since iCloud
// accounts routinely hold several calendars with no obvious primary).
//
// NOT 91, which is what this branch carried through its whole review, and NOT 98, which it
// carried for the last hour of it. Both were the same failure. `isSchemaCurrent` returns true
// for any recorded version ABOVE the running one (the never-downgrade rule), so a build
// declaring a number main had already passed would have skipped its own DDL in silence and
// created neither table, with nothing failing anywhere to say so. Main was at 96 when 91 was
// corrected to 98; then the connector foundation (#262, #272) and the BCC logging address
// (#275) all merged within a minute of each other at 14:59-15:00 on Sep 23 2026, and #275
// took 98 — the sixth silent collision this log records, and again only visible because both
// branches declared it before either merged. Rescanned every remote ref, every local branch
// and every worktree's working file on Sep 23 2026 immediately before committing: 98 is the
// highest claimed anywhere, so 99 is free.
//
// 102 = site_settings (stealth as an admin-console switch rather than a build-time env var)
// and user_settings.stealth_cleared_at. NOT 100 or 101: the waitlist-referral branch claims
// 101 and skipped 100 for a sibling. Rescanned every remote ref, every local branch and every
// worktree's working file on Sep 24 2026: 101 was the highest claimed anywhere.
//
// 103 = page_views.is_internal (traffic analytics accuracy pass). Rescanned every remote ref,
// every local branch and every worktree's working file on Sep 24 2026: 102 was the highest
// claimed anywhere.
// 104 (this branch, integrations-dialog P3) = user_settings.openrouter_api_key_encrypted —
// OpenRouter becomes a provider the type system knows about, ahead of the one-click connect
// flow. Rescanned every local and remote ref on Sep 25 2026: 86 is still this branch's own
// number, and 87 through 103 have all been claimed elsewhere at one point or another; 104 is
// the next free integer and is still free.
//
// 105 (this branch, integrations-dialog P3, task 4) = usage_events.cost_source — a second,
// separate DDL change on this same branch, given its own version rather than folded into
// 104: `smoke-schema-ddl.ts`'s lock file already recorded 104's fingerprint, and changing
// the DDL again at that version would either fail the guard or force rewriting the lock to
// match a diff, which is exactly what the guard exists to catch. Rescanned every local
// worktree and every remote branch on Sep 25 2026 (git refs plus each worktree's own
// uncommitted src/db/index.ts): the highest SCHEMA_VERSION found anywhere is 104, so 105 is
// the next free integer and is still free.
//
// 107 = merging P2b (which carries main at 103 — apple_connections/calendar_sources at 99,
// site_settings at 102, page_views.is_internal at 103) into this branch (104, 105). No DDL
// of its own. NOT the silent-skip hazard recorded at 87, 96, 97 and 99 above: those entries
// predate `schemaFingerprint()`, and `isSchemaCurrent` now compares fingerprints at an EQUAL
// version, so a database stamped 105 by this branch would disagree with a merged-105 build
// and re-sweep on its own. The reasons to bump are narrower, and all three hold:
//
//   - `smoke-schema-ddl.ts` refuses 105 outright. The lock holds 105 with a different
//     fingerprint, which takes its `lock.version === schemaVersion` branch — the one whose
//     remedy text says to bump first and only then `--update`. Keeping 105 would mean
//     re-recording the lock at an un-bumped version, which is the exact move that guard
//     exists to prevent.
//   - The runtime fingerprint is a narrower net than the version integer, and deliberately
//     so: `schemaFingerprint()` hashes DDL, SCALE_DDL and `alters`, but NOT `migratePglite`'s
//     `ensureColumn` calls or `migratePgvector` (see the comment above it). It is not a
//     general substitute for a bump.
//   - This file's convention, set at 87, 96 and 99, is never to reuse a number another
//     branch shipped.
//
// NOT 106, which is claimed (and pushed) by claude/onboarding-flow-revision-b7be62. Scanned
// every remote ref, every local branch and every worktree's working src/db/index.ts on
// Sep 25 2026: 106 is the highest claimed anywhere, so 107 is free.
//
// 108 (this branch, integrations dialog Task 9) = user_settings.timeline_backfill_enabled's
// default flips from 0 to 1, and every existing row is flipped on with it (the `alters`
// entry above). The column's own DDL type does not change, but the DEFAULT clause in the
// CREATE TABLE template is part of what `schemaFingerprint()` hashes, so this is a real DDL
// change and needs its own version, not just a data migration riding on 107's number.
// Rescanned every local ref, every remote ref, and every sibling worktree's working
// src/db/index.ts (including uncommitted changes) on Sep 26 2026: 107 (this branch) is the
// highest claimed anywhere, so 108 is the next free integer and is still free.
// of its own. Keeping 105 was the plan and is wrong for the reason recorded at 87, 96, 97
// and 99 above: this branch's preview databases are stamped 105 WITHOUT main's 99/102/103
// columns, and main's are stamped 103 without 104/105, and `isSchemaCurrent` returns true
// for any recorded version at or above the running one — so either half would be skipped in
// silence. `smoke-schema-ddl.ts` caught it: same version 105, different DDL fingerprint.
// NOT 106, which is claimed (and pushed) by claude/onboarding-flow-revision-b7be62.
// Scanned every remote ref, every local branch and every worktree's working
// src/db/index.ts on Sep 25 2026: 106 is the highest claimed anywhere, so 107 is free.
//
// 109 = site_settings.waitlist_demo_enabled (the admin console's switch for the waitlist page's
// product demo). NOT 104: rescanned every remote ref and every worktree's working file on Sep 26
// 2026 — 108 (claude/integrations-ui-pass, and a worktree) was the highest claimed anywhere.
//
// 113 = merging main (109 — site_settings.waitlist_demo_enabled, on top of the 99/102/103
// columns this branch already carried) into this branch (104, 105, 107). No DDL of its own.
// Keeping either side's number is the failure recorded at 87, 96, 97, 99 and 107 above: this
// branch's databases are stamped 107 WITHOUT main's waitlist_demo_enabled, main's are stamped
// 109 without openrouter_api_key_encrypted and cost_source, and `isSchemaCurrent` returns true
// for any recorded version at or above the running one — so whichever half lost would be
// skipped in silence. Both sides' `alters` are kept; only the version is new.
// NOT 110, 111 or 112, all of which are claimed elsewhere. Scanned every local and remote ref
// and every worktree's working src/db/index.ts on Sep 26 2026: 112 is the highest claimed
// anywhere, so 113 is the next free integer.
//
// 114 = merging the P3 branch at 113 (which carries main's 109 waitlist_demo_enabled plus
// 104/105) into this branch at 108 (timeline_backfill_enabled defaulting on, and its
// timeline_backfill_forced_on marker). No DDL of its own. Same reasoning as 107 and 113
// above: databases stamped 108 would never get waitlist_demo_enabled, databases stamped 113
// would never get the timeline marker, and `isSchemaCurrent` returns true for any recorded
// version at or above the running one, so the losing half would be skipped in silence. Both
// sides' `alters` are kept; only the version is new. Scanned every local and remote ref and
// every worktree's working src/db/index.ts on Sep 26 2026: 113 is the highest claimed
// anywhere, so 114 is the next free integer.
// 117 = org_brand_colors (learned brand colors for companies and schools the curated table
// does not know), merged onto main at 113. This branch first shipped it as 110, which was
// then claimed elsewhere. NOT 114–116: scanned every remote ref and every worktree's working
// src/db/index.ts on Sep 26 2026 — 116 was the highest claimed anywhere.
//
// 119 = merging main at 117 into this branch at 114. No DDL of its own. Same reasoning as
// 107, 113 and 114 above: each side carries columns the other does not, `isSchemaCurrent`
// returns true for any recorded version at or above the running one, and so whichever half
// lost the merge would be skipped in silence on databases already stamped with the winner.
// Both sides' `alters` are kept; only the version is new. Scanned every local and remote ref
// and every worktree's working src/db/index.ts on Sep 26 2026: 118 is the highest claimed
// anywhere, so 119 is the next free integer.
// 118 = foreign-key, sweep and admin-window indexes (database performance pass, first stamped
// 111 on its branch) merged with main at 113. Keeping either number is the failure recorded
// above: main's databases are stamped 113 without these indexes. NOT 114-117, all claimed
// elsewhere. Scanned every remote ref on Sep 26 2026: 117 was the highest claimed anywhere.
//
// Still 118 after merging main at 117 (org_brand_colors): 118 is above main's number, so main's
// databases take this pass, and a database this branch stamped 118 without org_brand_colors
// re-sweeps on the fingerprint mismatch (isSchemaCurrent compares it at an equal version).
// Scanned every remote ref on Sep 26 2026: 118 is claimed only here.
//
// 120 = merging main at 118 (the foreign-key/sweep/admin-window index pass) into this branch
// at 119. P3's columns are no longer in dispute — main carries them now, #324 having merged —
// so the only thing each side still holds alone is main's indexes and this branch's
// timeline_backfill_forced_on marker. A database stamped 119 would be treated as current and
// would never get main's indexes; one stamped 118 would never get the marker. Both sides'
// `alters` are kept and the version is new, so every database re-runs the full list once.
// Scanned every local and remote ref and every worktree's working src/db/index.ts on Sep 26
// 2026: 119 is the highest claimed anywhere, so 120 is the next free integer.
//
// 125 = interest_list_signups.first_name + last_name, the name the waitlist's second join step
// collects, and referral_slug, the `/waitlist/<slug>` in a person's share link (folded into
// 125 before it shipped). NOT 121-124, which the Leads stack (#264 -> #343) claims. Scanned every local and
// remote ref and every worktree's working src/db/index.ts on Sep 27 2026: 124 is the highest
// claimed anywhere, so 125 is the next free integer.
//
// 126 was this branch's own version for waitlist_poll_votes, stamped before merging main at
// 125 (the waitlist join-step name + referral_slug pass above). Keeping 126 through that merge
// would repeat the failure recorded at 118/120 above: a database already stamped 126 from
// before the merge would never re-sweep for main's first_name/last_name/referral_slug columns,
// because `isSchemaCurrent` treats any recorded version at or above the running one as current.
// So the merge gets its own number.
//
// 127 = merging main at 125 into this branch's 126. Both sides' DDL and alters are kept; only
// the version is new, so every database re-runs the full list once. Scanned every local and
// remote ref and every worktree's working src/db/index.ts on Sep 27 2026: 126 is the highest
// claimed anywhere, so 127 is the next free integer.
//
// 128 = interest_list_signups.pass_check_count + pass_last_checked_at, how many times someone
// opened their own waitlist pass and when they last did. Scanned every local and remote ref
// on Sep 27 2026: 127 is the highest claimed anywhere, so 128 is the next free integer.
//
// 129 = interest_list_signups.signup_event_label for operator-added event signups. Scanned
// every local and remote ref on Sep 27 2026: 128 is the highest claimed anywhere, so 129
// is the next free integer.
//
// 132 = capture_jobs.source_file_hashes (text[], GIN-indexed): the SHA-256 of every original
// file a capture was read from, so the same file dropped again is flagged "Already captured"
// instead of being read and billed twice. In SCALE_DDL, which both engines run. NOT 130 or
// 131: scanned every local and remote ref and every worktree's working src/db/index.ts on
// Sep 29 2026 — every ref is at 129, but the orbit-pricing-plans worktree claims 130 and
// the linkedin-work-history worktree claims 131, so 132 is the next free integer.
//
// 133 = contact_career_moves (the job-movement log — not "contact_job_changes", which open
// PR #187 already created with another shape on the shared preview database),
// contacts.work_history_due_at (the
// staggered re-check schedule) and user_settings.work_history_auto_enabled. This branch
// first claimed 131, but main moved to 132 meanwhile; a database already stamped 132 would
// treat 131 as current and never add these, so it takes a new number. Scanned every local
// and remote ref and every worktree's working src/db/index.ts on Sep 29 2026: 132 is the
// highest claimed anywhere, so 133 is the next free integer.
//
// Radar P0 (recommendations, radar_runs, recommendation_feedback, and
// user_settings.radar_next_at + radar_lease_until + radar_last_run_at + radar_paused) was
// stamped 133 on its own branch, and the Radar flagship 135 on top of it (contact_signals,
// external_sources + external_items + external_item_companies for global news,
// recommendations.base_score / ai_delta / ai_angle / draft / first_seen_at / last_seen_at /
// seen_count / acted_at / outcome_at and the v2 live index that covers auto_applied,
// contacts.bluesky_handle + mastodon_acct, and user_settings radar_model / radar_autopilot /
// radar_capture_linkedin_activity / radar_digest_* / radar_apollo_cursor). Main took 133 for
// the work-history log above while that branch was open, and claude/waitlist-pass-news
// claims 134.
//
// 136 = merging main at 133 into the Radar branch at 135, plus recommendations.autopilot
// (what autopilot scheduled, so its Undo reverses exactly that). A database stamped 135 by
// the branch's preview never ran main's 133, and one stamped 133 by main never ran Radar's,
// so the merge takes its own number and every database re-runs the full list once. Scanned
// every remote ref on Sep 29 2026: 135 is the highest claimed anywhere, so 136 is the next
// free integer.
//
// 130 = pricing v2 as first claimed (never on main; main skipped 130 and 131 for it): credit_grants, credit_accounts, credit_holds and plan_meter_usage (managed-AI
// credits and the monthly Apollo enrichment meter); user_settings.subscription_period_start,
// founding_eligible/_redeemed_at/_window_ends_at/_subscription_id, ai_key_preference and
// max_nudge_seen_at; gate_events.unlock_plan; site_settings.managed_ai_paused. Scanned every
// local and remote ref and all 48 worktrees' working src/db/index.ts on Sep 29 2026: 129 is
// the highest claimed anywhere, so 130 is the next free integer.
//
// 137 = merging main at 133 into pricing v2 (130). Both sides' DDL and alters are kept; only the
// version is new, so a database stamped 130 from this branch's previews still re-sweeps for
// main's 132/133 columns, and main's databases pick up the pricing tables. NOT 134–136:
// scanned every local and remote ref and every worktree's working src/db/index.ts on Sep 29
// 2026 — waitlist-pass-news claims 134 and inspiring-fermi-npcgb7 claims 136, so 137 is the
// next free integer.
//
// 138 = merging main at 136 (Radar) into pricing v2 at 137. Both sides' DDL and alters are kept;
// only the version is new, so a database stamped 137 by this branch's previews still runs
// Radar's DDL, and main's databases stamped 136 pick up the pricing tables. Scanned every
// local and remote ref and every worktree's working src/db/index.ts on Sep 29 2026: 137 (this
// branch) is the highest claimed anywhere, so 138 is the next free integer.
//
// 139 = user_settings.credit_email_enabled, credit_notice_period_start and credit_notice_level:
// the emails at 80% and 100% of an account's monthly AI credits, sent at most once per level
// per allowance cycle. Scanned every local and remote ref and every worktree's working
// src/db/index.ts on Sep 29 2026: 138 (this branch) is the highest claimed anywhere, so 139 is
// the next free integer.
//
// 141 = waitlist_poll_votes.stars, the feature poll's star budgets (3 stars, +1 per friend who
// joined through your link, capped at +10). Originally stamped 134 on
// claude/waitlist-pass-news; main had moved to 136 by the time it shipped, and a database
// already at 136 would never run a 134, so it takes its own number. Scanned every local and
// remote ref on Sep 30 2026: 140 (claude/orbit-direct-email-cc0746) is the highest claimed
// anywhere, so 141 is the next free integer.
//
// 142 = merging main at 141 (the waitlist poll's stars) into pricing v2 at 139. Both sides' DDL
// and alters are kept; only the version is new, so a database stamped 139 by this branch's
// previews still runs the 141 DDL, and main's databases stamped 141 pick up the credit emails'
// columns. Scanned every local and remote ref and every worktree's working src/db/index.ts on
// Sep 30 2026: 141 is the highest claimed anywhere (140 is claude/orbit-direct-email-cc0746),
// so 142 is the next free integer.
//
// 143 = drops user_settings.radar_apollo_cursor, the cursor for a Radar-owned Apollo re-check
// that was never built (job moves come from contact_career_moves). #371 took it out of the
// code first, so the deployment still serving while this migration runs never selects it:
// the same two steps as wispr_api_key_encrypted (#245, then v89). This PR first claimed 141,
// but claude/waitlist-ship took 141 and pricing v2 142 on main meanwhile; a database already
// at 142 would never run a 141, so it takes its own number. Scanned every remote ref on Sep 30
// 2026: 142 (main) is the highest claimed anywhere, so 143 is the next free integer.
//
// 144 = contact_briefs.goal_fit, how a person bears on the user's active goals, judged by the
// brief's model call and shown on the Knowledge page's dossier. Nullable with no backfill: a
// brief with no fit is "not judged yet", and the dossier regenerates it on open. Scanned every
// remote ref on Sep 30 2026: 143 (main, the radar_apollo_cursor drop) is the highest claimed
// anywhere, so 144 is the next free integer.
//
// 146 = email_sends (the person-to-person outbox every 1:1 send goes through — direct email P1)
// and user_settings.email_signature_text / email_signature_html / default_send_provider. First
// claimed 140 on claude/orbit-direct-email-cc0746; main moved to 143 while it was open, and a
// database already at 143 would never run a 140, so it takes its own number. Scanned every local
// and remote ref and every worktree's working src/db/index.ts on Sep 30 2026: 145
// (claude/email-search-context-7329e6) is the highest claimed anywhere, so 146 is the next free
// integer. Re-checked Oct 4 2026 when merging main (144): still free; 147/148 are
// claimed by the relationship-engine branches, which merge after.
//
// 147 = the relationship engine: relationship_digests + relationship_runs (new tables),
// action_items.owed_by, user_settings.relationship_engine_enabled. Re-scanned every remote ref
// on Oct 4 2026 when merging main (146, the direct-email outbox): 146 is the highest claimed
// outside the relationship-engine branches, so 147 stays free.
//
// 148 = user_settings.chat_self_names (relationship engine P2). 147 is P1 (merged as #398).
//
// 149 = this branch (PR #187): user_settings.sender_bio, user_settings.email_activity_sync
// and contacts_user_last_touch_idx. Built as 35-39, merged once as 66, and renumbered again
// here because main has since claimed every number up to 148 for different DDL — a database
// stamped by any of those would treat 66 as ancient and never run these.
//
// `contact_job_changes` is NOT in this list any more. Main built the same feature as
// `contact_career_moves` (v133) with a typed `kind`, start dates and a dedupe-key unique
// index, and its changelog names this PR as the reason it picked a different table name.
// Keeping both would give one database two job-movement logs, so this branch's table, its
// detection module and its suggestion type are dropped in favour of main's.
//
// 150 = the onboarding revision (quick setup + guided tour over the real pages), built as 93
// and renumbered 106, then 149, on its main merges: user_settings.onboarding_path,
// tour_started_at, tour_stop, tour_exited_at, tour_completed_at, linkedin_export_requested_at
// and linkedin_reminder_shown_at. NOT 149: main took it for #187 (sender_bio,
// email_activity_sync) while this branch also declared 149 — the same silent collision this
// log records above, caught on the merge. Rescanned every remote ref, every local branch and
// every worktree's working file on Oct 6 2026: 149 was the highest claimed anywhere.
//
// 151 = importing the user's OWN LinkedIn profile (Profile, Positions, Skills, SavedJobAlerts):
// user_settings.career_profile. Rescanned every remote ref and every worktree's working file on
// Oct 8 2026: 150 was the highest claimed anywhere.
//
// 154 = the one-time "your AI credits are here" screen: user_settings.credits_intro_shown_at.
// NOT 152 or 153: claude/calendar-events-p0 holds 152 and claude/sprint-c-audience holds 153.
// Rescanned every remote ref, every local branch and every worktree's working file on
// Oct 12 2026: 153 was the highest claimed anywhere.
//
// 159 = the shared LinkedIn photo cache: linkedin_avatars (global, keyed by profile slug) and
// contacts.profile_image_source. NOT 155, 156 or 158: the calendar branches hold them
// (claude/calendar-prep-c holds 158, and the gate never re-runs a lower version).
//
// 164 = cloud notes (Drive/OneDrive meeting notes): cloud_note_sources, cloud_note_files and
// user_settings.cloud_notes_auto_extract. NOT 160–163: the calendar stack holds them
// (#420–#436 renumbered Oct 14). Rescanned every local branch and remote ref on Oct 14 2026:
// 163 was the highest claimed anywhere.
//
// 165 = the raw files of a LinkedIn export: import_files. NOT 160-164: the calendar stack holds
// 160-163 and claude/cloud-notes-auto-extract-799187 holds 164 (the job-change-alerts-radar
// worktree also has an uncommitted 164). Rescanned every ref and worktree on Oct 15 2026.
//
// 166 = calendar_events (new table): a mirror of the near calendar (two days back, two weeks
// ahead) for calendar-aware chat, event-linked reminders and the recorder. Built as 152 on
// Oct 11, renumbered to 160 on Oct 14, and to 166 on Oct 15 when merging main: main reached
// 164 (#446), and a database stamped 164 would never run a 160. NOT 165:
// claude/linkedin-export-upload-cc7326 holds it. Rescanned every local and remote ref and
// every worktree's working file on Oct 15 2026: 165 was the highest claimed anywhere.
//
// 167 = reminders.calendar_event_key + meeting_sessions.calendar_event_key (event-linked
// reminders and recordings). Built as 155 on Oct 12, renumbered to 161 on Oct 14 and to 167 on
// Oct 15, above 166 (this stack's calendar_events), since main reached 164. Rescanned Oct 15
// 2026: 166 was the highest claimed.
//
// 168 = calendar_events.agenda + meeting_sessions.calendar_series_id (the summarizer reads the
// calendar invite). Built as 156 on Oct 13, renumbered to 162 on Oct 14 and to 168 on Oct 15,
// above 167, since main reached 164. Rescanned Oct 15 2026: 167 (this stack) was the highest claimed.
//
// 169 = guest_profiles (new table): what an on-demand "Look up" found about a meeting guest who
// is not a contact. Built as 158 on Oct 13, renumbered to 163 on Oct 14 and to 169 on Oct 15,
// above 168, since main reached 164. Rescanned Oct 15 2026: 168 (this stack) was the highest claimed.
//
// 170 = guest_profiles dropped: guest "Look up" runs on Find people's research (researchPerson)
// and its briefs live in ai_result_cache, read back by key. The table was a day old (v169) and
// held only cached web lookups. Rescanned every ref and worktree on Oct 15 2026: 169 was the
// highest claimed anywhere.
//
// 171 = the performance pass (PERFORMANCE_AUDIT.md): indexes only — contacts_user_name_norm_idx,
// contacts_unscored_idx, interactions_user_contact_date_idx, contact_career_moves_contact_fk_idx,
// contacts_user_email_prefix_idx, the related-contacts corpus functions with
// contacts_unusual_json_idx and contacts_related_corpus_trgm, contacts_goal_relevance_idx.
// Rescanned every remote ref on Oct 17 2026: 170 was the highest claimed anywhere.
//
// 178 = contact_touch_counts (new table) with its statement-level triggers on interactions and a
// one-time recount; contacts_with_notes_idx. The dashboard reads eligibility tallies from it
// instead of aggregating every interaction (PERFORMANCE_AUDIT.md, round 3 follow-up). NOT
// 172-177: branches claim up to 177 (claude/trusting-wozniak-ebsks3 at 177). Rescanned every
// remote ref on Oct 19 2026: 177 was the highest claimed anywhere.
//
// 179 = this branch's web-search budget, renumbered from 175 + 178 when merging main (main took
// 178 for contact_touch_counts, and a database stamped 178 would never run a 175):
// site_settings.web_search_paused (the admin switch that stops hosted web search for every
// account), usage_events.web_searches (searches per call, for the per-feature breakdown), and
// contacts.work_history_misses + work_history_miss_slug (two misses against the same LinkedIn
// slug stop automatic work-history checks; a new URL lifts it). Rescanned every remote ref on
// Oct 19 2026: 178 (main) was the highest claimed anywhere.
//
// 181 = measurement (docs: ANALYTICS_PLAN.md): user_settings.account_kind / ai_key_added_at /
// signup_attribution_source / signup_session_id / invite_id / interest_signup_id,
// reminders.completed_at, extension_usage.first_seen_at + version, interest_list_signups
// .join_session_id / user_id / converted_at, and two new tables: site_invites (Orbit's own
// invitation ledger) and product_events (append-only, schema-validated telemetry). Renumbered from 171 on Oct 19 2026
// after main reached 179; rescanned every remote ref that day: 180 was the highest claimed anywhere.
//
// 182 = chat_messages.answer_outcome: each chat answer labelled answered, partial or abstained
// (`@/lib/chat-abstention`), so the share of "I don't know" answers is measured. Built as 176 on
// Oct 19 and renumbered the same day when main reached 178: a database stamped 178 would never
// apply a 176. Rescanned every remote ref and worktree on Oct 19 2026: 179
// (claude/web-search-cost-reduction-3e2210, now main) was the highest claimed anywhere; rescanned
// again on merging it: 181 (claude/sweet-maxwell-bu2l9z) sat above. Renumbered 180 → 182 when that
// 181 reached main (a database stamped 181 would never apply a 180); rescanned every remote ref:
// 181 (main) was the highest claimed anywhere.
//
// 183 = user_settings.chat_auto_apply: the person lets chat make its small, reversible changes
// itself (`@/lib/chat-auto-apply`), each a done card with Undo. Off by default. Rescanned every
// remote ref on Oct 19 2026: 182 (claude/chat-agent-p0-prefetch, this branch's base) was the
// highest claimed anywhere.
//
// 185 = contacts.name_guess: a name read from a handle ("jsmith42", "john.doe") and how sure
// Orbit is of it (`@/lib/contact-name-guess`); weak ones get a "?" to confirm or change.
// Rescanned every remote ref on Oct 28 2026: 184 (claude/events-v2-nudge,
// claude/nifty-mendel-250e9b) was the highest claimed anywhere.
//
// 186 = meeting_sessions.user_notes: the notes box from a recorded meeting, stored with it
// instead of only in the browser, so /meetings can show and edit them. Rescanned every remote
// ref and worktree on Nov 5 2026: 185 (main) was the highest claimed anywhere.
//
// 188 = user_settings.linkedin_refresh_interval_days: how often Orbit nudges for a fresh
// LinkedIn export (null = monthly, today's rule; 0 = off), set on the LinkedIn integration page.
// NOT 187: the unpushed admin-tracking-events worktree claims it. Rescanned every remote ref
// and worktree on Nov 5 2026: 187 (admin-tracking-events) was the highest claimed anywhere.
//
// 189 = email insights (Email Intelligence P0/P1): user_settings.email_intel_enabled /
// email_intel_cursor_at / email_intel_next_at plus the email_threads and email_events tables.
// Built as 145 on Sep 30 2026 and renumbered here on Nov 5 2026 when merging main: main reached
// 186, and a database stamped 186 would never run a 145. NOT 187 or 188: 188 is main's linkedin_refresh_interval_days
// and claude/admin-tracking-events holds 187 (unpushed). Rescanned every
// remote ref and every worktree's working file on Nov 5 2026: 188 was the highest claimed anywhere.
// (Merged main at 186: both sides' DDL and alters are kept, and only the version is new, so a
// database stamped 186 by main still runs this branch's 189 DDL.)
//
// 191 (built as 187) = standard tracking: page_views.lcp_ms / inp_ms / cls_milli (web vitals on a document's
// first view), user_settings.last_touch_source / _medium / _campaign / _landing_path / _at (the
// last channel-bearing landing before signup), and outreach_messages.delivered_at / opened_at /
// clicked_at with outreach_messages_delivery_idx (Resend engagement, matched on delivery_id);
// metrics_daily (new table: the daily rollup `src/lib/metrics-rollup.ts` writes, kept forever);
// and indexes reminders_user_created_idx, capture_jobs_user_created_idx (the activity union),
// product_events_created_idx, gate_events_created_idx (the retention prune), in
// ADMIN_V2_STATEMENTS. Renumbered 187 → 191 on Nov 6 2026 when merging main at 189: a
// database stamped 189 would never run a 187. NOT 190: the unpushed chat-loading-updates-pane
// worktree claims it. Rescanned every remote ref and worktree on Nov 6 2026: 190 was the
// highest claimed anywhere. Both sides' DDL and alters are kept; only the version is new.
//
// 192 = gmail_connections.calendar_sync_enabled + contacts_sync_enabled: the Google page's
// per-feature switches, replacing the Meetings switch's pause of the whole connection (paused
// rows are converted to both-off and re-armed). Rescanned every remote ref and worktree on
// Nov 6 2026: 191 (main) was the highest claimed anywhere.
//
// 194 = outlook_connections.calendar_sync_enabled + contacts_sync_enabled: the same per-feature
// switches for the Microsoft page (paused rows converted the same way). Rescanned every remote
// ref on Nov 6 2026: 193 is claimed by claude/chat-loading-updates-pane (unmerged), so 194.
//
// 195 = embedding_model on contact_embeddings and memory_chunks (AI audit P0-3): which model made
// each stored vector, so a vector another model made is recognised and re-embedded instead of
// being compared. Additive and nullable, no backfill. (Built as 171, then 182; renumbered when
// merging main at 194. usage_events.web_searches, which this branch also added, is main's and
// was dropped here.) Rescanned origin/main on Nov 7 2026: 194 was the highest claimed anywhere.
//
// 196 (built as 190, then 193) = chat_messages.follow_ups: the rule-derived next questions an
// answer offered, stored with it so the chips survive a reload and a regenerate instead of living
// only on the stream's `done` event. Renumbered 193 → 196 on Nov 6 2026 when merging main at 194:
// a database stamped 194 would never run a 193. NOT 195: claude/gallant-ramanujan-hh5j0s claims it (it reached main
// first, on Nov 7 2026, and keeps 195 above).
//
// 197 = main's security fixes (#529, the 2026-11 audit findings); bumped without an entry here.
//
// 199 (built as 184, then 197) = capture_jobs.event_id: the Event a capture debriefs ("log who
// you met"), so the save can mark those people as met on the event. Renumbered 197 → 199 on
// Nov 7 2026 when main took 197: a database stamped 197 would never run this branch's DDL. NOT
// 198: claude/duplicates-view-merge-training-7c9a92 claims it. Rescanned every remote ref and
// worktree on Nov 7 2026: 198 was the highest claimed anywhere.
//
// 200 = public_work_history: a confident work history found by a public web search, shared
// across accounts by LinkedIn slug like linkedin_avatars (v159), so a second account with the
// same connection pays no search. NOT 198/199: claude/duplicates-view-merge-training-7c9a92
// holds 198 and main 199; 201-206 are claimed by other branches. Rescanned every ref Nov 8 2026.
//
// 205 = rate_limit_buckets_window_started_idx: the bucket prune deletes by window age, which was a
// sequential scan of a table that gains a row per (scope, key); the per-user AI buckets and daily
// caps (audit M-07, L-22) grow it faster. Ported from the audit branch (built as 176). NOT 201:
// #551; 202: leads-p2-teams-port; 203: #554; 204: leads-p3-pipeline-port. Rescanned every remote
// ref on Nov 8 2026: 204 was the highest claimed anywhere.
//
// 206 = imports.claim_token + imports.lease_until: the import runner's lease, so the stall
// backstop or an admin retry can never run a second runner beside a live one (security audit
// H-04, ported from #474 where it was 171). Built as 201; renumbered to 206 on Nov 8 2026 when
// #557 reached main first at 205 — a database stamped 205 would never run a 201. The Phase 2
// and 3.6 ports renumber above this one as they land.
//
// 207 = the Phase 2 integrity fixes of the security audit (ported from #474, where they were 172
// and 173): contacts_user_closeness_nl_idx (closeness sort NULLS LAST, M-12),
// outbound_webhook_deliveries.claimed_by / claimed_until (the drain's claim, M-03) and
// interest_list_signups.referral_tier_mailed (the highest referral tier a referrer has been
// mailed, claimed with a conditional update so a tier two concurrent joins cross is mailed once,
// L-20), and chat_threads.stopped_turn_id + chat_messages.client_turn_id (a dropped chat
// connection keeps the person's question; only an explicit Stop discards it, L-25). Built as 203;
// renumbered to 207 on Nov 8 2026 to land above #557 (205) and the Phase 1 port (206) — #557
// reached main first, and a database stamped above 203 would never run a 203.
//
// 208 = FIX_PLAN 3.5 / 3.6 of the security audit (built as 206; ported from #474, where it was
// 177): account_audit_log (new table, L-23); user_settings.credit_email_unsub_token_hash (L-05)
// and clerk_user_updated_at (L-07); interest_list_signups.unsubscribe_token_hash / _encrypted
// and share_token_hash / _encrypted, with unsubscribe_token made nullable (L-05). Renumbered
// 206 → 208 on Nov 8 2026 to land above #551 (206) and #554 (207): a database stamped above the
// old 206 would never run this DDL, and the Phase 2 half of this branch now lands as #554.
// 209 = outreach_campaigns.background_job (asynchronous campaign execution & scout runner)
// 210 = recruiter_contact_unlocks (credit-based recruiter contact unlocks) + user_recruiter_links.role_interviewing_for
// 214 = chat_threads.pending_steer (messages sent to steer the answer being written; the
// running turn reads them between lookup rounds).
// 215 = chat_threads.pinned_at (a conversation pinned to the top of the history list).
// 216 = chat_messages.attachments (the names and read text of files attached to a question).
// 217 = chat_memories (new table: things the person asked Orbit to remember across chats).
// 218 = Radar flagship redesign (built as 209; renumbered above main's 217): active projects
// extraction (user_projects table), daily 5am local-time runner toggle
// (user_settings.radar_daily_enabled, radar_auto_projects, radar_discovery_enabled),
// prospective people discovery (recommendations.discovered_person), and 1-click calendar invites
// (recommendations.suggested_calendar_invite).
//
// 219 = the feedback rework, in one bump (built as 209 + 210, renumbered to 213 on Nov 9 2026
// and to 219 on Nov 10 when main reached 217 — radar_flagship_redesign took 218 — since a
// preview database stamped above a branch's number skips its DDL):
// feedback.triage (jsonb) — the AI triage pass's summary, severity and duplicate-of, see
// src/lib/feedback-triage.ts; and the feedback conversation — feedback_messages (new table)
// plus feedback.thanks_credits / user_read_at / operator_read_at, see src/lib/feedback-thread.ts;
// and the thank-you gift — feedback_messages.credits (on the reply that carried it) and
// feedback.thanks_seen_at (null while still wrapped); and feedback.subject (the subject line a
// new message to the operator starts with); and feedback.user_typing_at / operator_typing_at
// (each side's last keystroke, for the typing dots — a serverless deploy has no shared memory
// to hold them in); and feedback_screenshots.message_id (a screenshot sent later in the
// conversation belongs to that message, not the opening report).
//
// 220 = Jev on Orbit's key for work-history searches (docs/superpowers/specs/
// 2026-11-10-jev-work-history-design.md): contacts.work_history_jev_skipped_at — set when Jev
// skipped a re-check or vetoed a verify search, so the next run is never gated again. Scanned
// every remote ref and local worktree on Nov 11 2026: 219 was the highest claimed anywhere.
// 221 = opt-in Orbit Voice settings and account-scoped, bounded voice sessions.
// 222 = runtime voice provider configuration, health and session usage metadata.
//
// 224 = Radar revision foundations (Radar PR 2, docs/superpowers/specs/2026-11-10-radar-analyst-design.md):
// radar_opportunities (the Opportunities lane: events, people to meet, openings, programs, with
// no contact row until saved), push_subscriptions (web push, one per browser), and
// user_settings.radar_web_next_at / radar_moment_last_day (the web lane's schedule and the
// same-day email's claim). Built as 221; moved to 224 on Nov 11 2026 because uncommitted Radar
// activation work (worktree radar-activation-animation-3caf1e) also holds 221 and the
// contact-sharing branch holds 223.
// 225 = Radar off by default: user_settings.radar_enabled_at — null until the person presses
// "Turn on Radar". Radar runs only when it is set and radar_paused = 0 (src/lib/radar/run.ts).
// Built as 221; moved to 225 on Nov 11 2026 to stack on the Radar revision (224); contact
// sharing holds 223. Scanned every remote ref and local worktree: 224 was the highest claimed.
// 228 = Radar's "new suggestions" pulse: user_settings.radar_opened_at — when the person last
// opened /radar; pending cards created after it make the nav icon pulse. Scanned every remote
// ref and local worktree on Nov 11 2026: contact sharing holds 226 and 227.
// 231 = Radar run progress: radar_runs.stage / progress / detail, written as a run moves through
// its stages so "Refresh now" can show how much is done. Scanned every remote ref on Nov 12 2026:
// custom constellations holds 229 and the Orbit Card / planet PR (#635) holds 230.
// 234 = Radar same-day email switch: user_settings.radar_moment_email_enabled (1 = on), the
// person's own off switch for the email Radar sends when a Today item won't keep (PR 9b).
// Scanned remote refs on Nov 12 2026: custom constellations (youthful-herschel) holds 232 and
// the Orbit Card / planet PR (#635) will need 233, so this takes 234.
// 235 = user_settings.bright_data_api_key_encrypted + bright_data_zone
// 237 = reminder priority and goal progress (cut from #609, which also proposed a Smart
// Opportunities table that Radar's Connect lane replaced): reminders and suggested_reminders get
// priority / category / timing_rationale / importance_reason (+ a (user_id, priority, status)
// index each), and user_goals gets progress / category / updated_at. Built as 209/210 on #609;
// renumbered on Nov 12 2026 above main's 235 and claude/email-avatar-cache's 236.
// 238 = the email photo pool (admin refresh plan, PR 2): email_avatars (global, keyed by sha256 of
// the lowercased trimmed address; public Gravatar lookups only) and contacts_email_lower_idx.
// Built as 236; renumbered to 238 on Nov 12 2026 when main reached 237 (reminder priority).
// 242 = Cosmo instant changes (Cosmo PR 9): orbit_voice_sessions.cosmo / tainted_by /
// auto_applied. Scanned every remote ref on Nov 12 2026: main 238, radar-pr12b-drop 239, four
// contact branches 240, recruiter-board-v2 241, so this takes 242.
// 243 = field sources (contact-info accuracy plan, PR 1): contacts.field_sources (where each
// sourced field's value came from, `@/lib/contact-fields`) and contact_changes ("Changed by
// Orbit" + field suggestions; the names plan's PR3 adds its kinds to the same table). Scanned
// every remote ref and local worktree on Nov 12 2026: claude/radar-pr12b-drop holds 239. Built as
// 240; renumbered to 243 on Nov 13 2026 when main reached 242 (Cosmo).
// 244 = writing style profile (message-format plan, PR 2): user_settings.writing_style_profile /
// writing_style_profile_updated_at, learned from sent mail (`@/lib/writing-style-profile`).
// Scanned every remote ref on Nov 13 2026: main and eight branches hold 243, so this takes 244.
// 245 = sequence threading (message-format plan, PR 3): outreach_messages.rfc_message_id /
// provider_thread_id, so a follow-up replies in step 1's thread. Stacked on 244 (PR 2).
// 246 = Radar PR 12b: drops what Radar's revision retired. external_sources, external_items and
// external_item_companies (the global news sweep, cut in Radar PR 1), recommendations.
// discovered_person and user_settings.radar_discovery_enabled (the arXiv/GitHub discovery, cut
// in PR 0). Nothing reads them since PR 12a, so a deploy still serving during this migration
// never selects them. Irreversible: the news cache and any discovery metadata are gone.
// Built as 239 (Nov 12 2026); renumbered to 246 on Nov 14 2026 when main and production reached
// 245 (a database stamped above 239 would never run a 239). Scanned every remote ref: none above 245.
// 247 = LinkedIn deep read PR 2 (reader upgrade): relationship_digests.origin and .relationship
// (jsonb, nullable), the quoted "how you met" and relationship kind. Scanned every remote ref on
// Nov 16 2026: main and five branches hold 246, none higher.
// 248 = learned edits (draft-edit learning, PR 2 of the channel/edits plan): draft_edits (AI draft
// vs what was sent, newest 30 per user), user_settings.writing_edit_lessons(+_updated_at) and
// outreach_messages.ai_body. Scanned every remote ref on Nov 18 2026: main and all branches <= 247.
// 249 = contacts.sort_key ignores parenthesised text, so "Briana (Simmons) Medley" sorts under M
// (UX walkthrough Task 19). Scanned every remote ref on Nov 18 2026: main (merged draft_edits, 248)
// is the highest, so this takes 249.
// 250 = the Recruiting board: recruiting_overrides (a company hidden as "Not a job", or a stage set
// by hand), keyed by user and company. Built as 241; renumbered to 250 on Nov 23 2026 when main
// reached 249. Scanned every remote ref that day: none above 249.
// 255 = closeness_cohorts.dirty_seq, recalc_claim and recalc_lease_until: a recalibration clears
// dirty_at only if no write marked the cohort dirty while it ran (dirty_seq), and a lease keeps
// two background recalibrations of one user from running at once. Scanned every remote ref on
// Dec 9 2026: main holds 250, the highest branch 254.
// 256 = Radar v2 opportunity engine: user_settings.radar_steering, recommendations.secondary_contact_id /
// play_type / play_state / pinned_until, and radar_opportunities unified scoring/impression/draft/outcome columns.
// 257 = Radar v3: user_settings.radar_dirty_at / radar_dirty_contact_ids, relationship_digests.needs / offers,
// and recommendations.dossier_hash.
// 258 = contacts.name_pronunciation (jsonb, nullable): Orbit's guess at how Cosmo should say the
// name (Cosmo name pronunciation). Built as 253; renumbered to 258 on Dec 19 2026 when main
// reached 257. Scanned every remote ref that day: none above 257.
// 261 = constellation_versions and its row triggers on contacts, contact_tags, tags,
// contact_touch_counts, user_goals and user_settings: a per-user counter the constellation's
// focus refetch compares instead of re-reading the network. Built as 259; renumbered to 261 on
// Dec 20 2026 before merging. Scanned every remote ref that day: main holds 258, open branches
// hold 259 (claude/privacy-cancel-billing-on-delete) and 260 (claude/privacy-deletion-tombstones).
// 262 = avatar refresh cadence & exponential miss backoff: contacts.profile_image_due_at /
// profile_image_misses, linkedin_avatars / email_avatars next_check_at / check_misses, plus
// partial due indexes.
// 263 = chat_threads.archived_at (a chat archived out of the history list) and
// chat_threads.temporary_until (a temporary chat, never listed and deleted when left or once
// this passes). Built as 252 on Dec 6, renumbered to 263 on Dec 21 2026 when main reached 262.
// Scanned every remote ref that day: main holds 262, open branches hold 259 and 260.
// 265 = own words (voice engine plan, Task 2): draft_fingerprints (hashes of messages that were not
// in the person's own words), interactions.own_words, email_sends.own_words,
// user_settings.own_words_since and user_settings.writing_style_profile_auto. Scanned every remote
// ref on Dec 24 2026: main holds 263 and codex/orbit-network-strategy 264, so this takes 265.
// 266 = include strategy history and preserve transferred profile history alongside own words.
export const SCHEMA_VERSION = 266;
// outbound_webhook_deliveries.claimed_by / claimed_until (the drain's claim, M-03) and
// interest_list_signups.referral_tier_mailed (the highest referral tier a referrer has been
// mailed, claimed with a conditional update so a tier two concurrent joins cross is mailed once,
// L-20), and chat_threads.stopped_turn_id + chat_messages.client_turn_id (a dropped chat
// connection keeps the person's question; only an explicit Stop discards it, L-25). Built as 203;
// renumbered to 207 on Nov 8 2026 to land above #557 (205) and the Phase 1 port (206) — #557
// reached main first, and a database stamped above 203 would never run a 203.

/**
 * The generated expression behind `contacts.linkedin_slug`, byte-for-byte the one in the
 * SCALE_DDL ADD below (whitespace aside). `applyScaleSchema` compares the stored expression
 * against it; `scripts/smoke-linkedin-slug-guard.ts` asserts the two cannot drift.
 */
export const LINKEDIN_SLUG_EXPRESSION =
  "lower(nullif(split_part(split_part(split_part(split_part(coalesce(linkedin_url, \'\'), \'/in/\', 2), \'?\', 1), \'#\', 1), \'/\', 1), \'\'))";

/** The rewrite SCALE_DDL performs when that expression changes. Matched by exact text. */
export const DROP_LINKEDIN_SLUG_STATEMENT = "ALTER TABLE contacts DROP COLUMN IF EXISTS linkedin_slug";

/** Postgres re-renders stored expressions (casts, upper-case keywords, parentheses). */
export function normalizeGeneratedExpression(expr: string): string {
  return expr.toLowerCase().replace(/::text/g, "").replace(/[\s()]/g, "");
}

/** Whether the stored linkedin_slug expression differs from LINKEDIN_SLUG_EXPRESSION. */
export function linkedinSlugNeedsRewrite(stored: string | null): boolean {
  if (stored === null) return false; // no column yet: the ADD creates it
  return normalizeGeneratedExpression(stored) !== normalizeGeneratedExpression(LINKEDIN_SLUG_EXPRESSION);
}

/** `contacts.sort_key` strips "(maiden)" text before taking the last word; the DROP below runs only until it does. */
export const DROP_SORT_KEY_STATEMENT = "ALTER TABLE contacts DROP COLUMN IF EXISTS sort_key";

/** The stored expression, null when there is no such column, undefined when unreadable. */
async function storedLinkedinSlugExpression(run: StatementRunner, column = "linkedin_slug"): Promise<string | null | undefined> {
  try {
    const result = await run(
      `SELECT pg_get_expr(d.adbin, d.adrelid) AS expr
         FROM pg_attribute a
         JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = to_regclass(\'public.contacts\')
          AND a.attname = \'${column}\'
          AND NOT a.attisdropped`
    );
    return rowsOf<{ expr: string | null }>(result)[0]?.expr ?? null;
  } catch {
    return undefined;
  }
}


/**
 * Everything the contacts surface needs to stay constant-time as a network grows past a
 * few thousand people. Kept apart from `DDL` because these are all `ALTER`/`CREATE INDEX`
 * statements: `CREATE TABLE IF NOT EXISTS` never adds a column to a table that already
 * exists, so putting them in the table body above would silently skip every existing
 * database. One list, run by both drivers, so Neon and PGlite cannot drift.
 *
 * Ordering matters: generated columns before the indexes that read them.
 */
/**
 * IMMUTABLE wrappers for the related-contacts SQL (`src/actions/contacts.ts`), so it can be
 * indexed. `orbit_related_corpus` is exactly the corpus `listRelatedContacts` lowers and
 * LIKEs — pieces joined with a space, lowered with `RELATED_SQL_LOWER`, U+0130 expanded —
 * and is built from that constant so the two cannot drift. `orbit_unusual_json_array` is
 * `unusualJsonArraySql`. Immutable is true of both: no table, setting or time is read.
 *
 * The nested call is schema-qualified because index builds evaluate expressions with a
 * restricted `search_path` (Postgres 17+): unqualified, `CREATE INDEX` fails with
 * "function orbit_json_text(jsonb) does not exist".
 */
const RELATED_CORPUS_FUNCTIONS = [
  `CREATE OR REPLACE FUNCTION orbit_json_text(j jsonb) RETURNS text
     LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
     SELECT CASE WHEN jsonb_typeof(j) = 'array'
       THEN coalesce((SELECT string_agg(t.e, ' ') FROM jsonb_array_elements_text(j) AS t(e)), '')
       ELSE '' END $f$`,
  `CREATE OR REPLACE FUNCTION orbit_related_corpus(a text, n text, kf jsonb, si jsonb) RETURNS text
     LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
     SELECT replace(translate(
       coalesce(a, '') || ' ' || coalesce(n, '') || ' ' || public.orbit_json_text(kf) || ' ' || public.orbit_json_text(si),
       '${RELATED_SQL_LOWER.from}', '${RELATED_SQL_LOWER.to}'), chr(304), chr(105) || chr(775)) $f$`,
  `CREATE OR REPLACE FUNCTION orbit_unusual_json_array(j jsonb) RETURNS boolean
     LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
     SELECT CASE WHEN j IS NULL THEN false
       WHEN jsonb_typeof(j) = 'null' THEN false
       WHEN jsonb_typeof(j) <> 'array' THEN true
       ELSE EXISTS (SELECT 1 FROM jsonb_array_elements(j) AS u(v) WHERE jsonb_typeof(u.v) NOT IN ('string', 'null'))
     END $f$`,
];

/**
 * `contact_touch_counts`: each contact's constellation-eligibility tallies
 * (`constellationSignalAggregates`), kept current by statement-level triggers on
 * `interactions` so the dashboard reads them instead of aggregating every interaction in the
 * account on each load (~350 ms of its chart statement at 100k contacts on Postgres 16).
 *
 * Triggers rather than refreshing at scoring time: several writers change interactions
 * without rescoring anyone (an interaction's type edited, a note batch undone, an import
 * until it finalises), and eligibility has always been read live. A trigger is exact for
 * every writer, present and future. Statement-level with transition tables, so a bulk
 * import pays one grouped upsert per INSERT statement, not one per row; an UPDATE that
 * changes no tally (a reorder, a note edited) writes nothing.
 *
 * The kinds come from `src/lib/touch-kinds.ts`, the same lists the SQL aggregates use.
 * `scripts/smoke-touch-counts.ts` holds the table to a live recount after every kind of write.
 */
const TOUCH_IS = `(source IS NULL OR source <> '${AI_DERIVED_SOURCE}')`;
const TOUCH_COLUMNS = [
  ["note_interactions", `interaction_type IN ${sqlList(NOTE_TOUCH_TYPES)}`],
  ["meeting_interactions", `interaction_type IN ${sqlList(MEETING_TOUCH_TYPES)}`],
  ["message_inbound", `interaction_type IN ${sqlList(EXCHANGE_TOUCH_TYPES)} AND direction = 'in'`],
  ["message_outbound", `interaction_type IN ${sqlList(EXCHANGE_TOUCH_TYPES)} AND direction = 'out'`],
  ["message_undirected", `interaction_type IN ${sqlList(EXCHANGE_TOUCH_TYPES)} AND direction IS NULL`],
  ["total", "true"],
] as const;
const TOUCH_NAMES = TOUCH_COLUMNS.map(([c]) => c).join(", ");
/** Per-column `sum(case …)` of `weight` over rows that count as a touch. */
const touchSums = (weight: string) =>
  TOUCH_COLUMNS.map(([c, when]) => `sum(CASE WHEN ${when} THEN ${weight} ELSE 0 END)::int AS ${c}`).join(",\n       ");
const touchAdd = (target: string, delta: string) =>
  TOUCH_COLUMNS.map(([c]) => `${c} = ${target}.${c} + ${delta}.${c}`).join(", ");
const touchChanged = TOUCH_COLUMNS.map(([c]) => `${c} <> 0`).join(" OR ");

/** The one-time recount, run with writes to `interactions` blocked (see TOUCH_COUNT_DDL). */
const TOUCH_RECOUNT = `INSERT INTO contact_touch_counts (contact_id, user_id, ${TOUCH_NAMES})
     SELECT contact_id, min(user_id),
       ${touchSums("1")}
       FROM interactions WHERE ${TOUCH_IS}
      GROUP BY contact_id
     ON CONFLICT (contact_id) DO NOTHING`;

const TOUCH_COUNT_DDL = [
  `CREATE TABLE IF NOT EXISTS contact_touch_counts (
     contact_id uuid PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
     user_id text NOT NULL,
     note_interactions integer NOT NULL DEFAULT 0,
     meeting_interactions integer NOT NULL DEFAULT 0,
     message_inbound integer NOT NULL DEFAULT 0,
     message_outbound integer NOT NULL DEFAULT 0,
     message_undirected integer NOT NULL DEFAULT 0,
     total integer NOT NULL DEFAULT 0
   )`,
  // The dashboard reads one user's rows whole: an index-only scan.
  `CREATE INDEX IF NOT EXISTS contact_touch_counts_user_idx
     ON contact_touch_counts(user_id, contact_id) INCLUDE (${TOUCH_NAMES})`,
  `CREATE OR REPLACE FUNCTION orbit_touch_counts_insert() RETURNS trigger LANGUAGE plpgsql AS $f$
   BEGIN
     INSERT INTO contact_touch_counts AS c (contact_id, user_id, ${TOUCH_NAMES})
     SELECT contact_id, min(user_id),
       ${touchSums("1")}
       FROM changed WHERE ${TOUCH_IS}
      GROUP BY contact_id
     ON CONFLICT (contact_id) DO UPDATE SET ${touchAdd("c", "EXCLUDED")};
     RETURN NULL;
   END $f$`,
  // Only ever an UPDATE: when the contact itself is being deleted its row goes by cascade, and
  // inserting one back would fail the foreign key.
  `CREATE OR REPLACE FUNCTION orbit_touch_counts_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
   BEGIN
     UPDATE contact_touch_counts c SET ${touchAdd("c", "d")}
       FROM (SELECT contact_id,
               ${touchSums("-1")}
               FROM changed WHERE ${TOUCH_IS}
              GROUP BY contact_id) d
      WHERE c.contact_id = d.contact_id;
     RETURN NULL;
   END $f$`,
  // An interaction re-typed, re-directed, re-sourced, or moved to another contact (a merge):
  // the new rows counted in, the old ones out, and only contacts whose tallies moved written.
  `CREATE OR REPLACE FUNCTION orbit_touch_counts_update() RETURNS trigger LANGUAGE plpgsql AS $f$
   BEGIN
     INSERT INTO contact_touch_counts AS c (contact_id, user_id, ${TOUCH_NAMES})
     SELECT contact_id, user_id, ${TOUCH_NAMES} FROM (
       SELECT contact_id, min(user_id) AS user_id,
         ${touchSums("w")}
         FROM (SELECT contact_id, user_id, interaction_type, direction, 1 AS w FROM after_rows WHERE ${TOUCH_IS}
               UNION ALL
               SELECT contact_id, user_id, interaction_type, direction, -1 FROM before_rows WHERE ${TOUCH_IS}) moved
        GROUP BY contact_id) delta
      WHERE ${touchChanged}
     ON CONFLICT (contact_id) DO UPDATE SET ${touchAdd("c", "EXCLUDED")};
     RETURN NULL;
   END $f$`,
  // The triggers and the recount in one transaction, with writes to interactions blocked, so
  // no row can land between them: counted twice or not at all. The recount runs only while
  // the table is empty (the first boot of this version, or a database with no history).
  `DO $do$ BEGIN
     LOCK TABLE interactions IN SHARE ROW EXCLUSIVE MODE;
     CREATE OR REPLACE TRIGGER interactions_touch_counts_insert AFTER INSERT ON interactions
       REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION orbit_touch_counts_insert();
     CREATE OR REPLACE TRIGGER interactions_touch_counts_delete AFTER DELETE ON interactions
       REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION orbit_touch_counts_delete();
     CREATE OR REPLACE TRIGGER interactions_touch_counts_update AFTER UPDATE ON interactions
       REFERENCING OLD TABLE AS before_rows NEW TABLE AS after_rows
       FOR EACH STATEMENT EXECUTE FUNCTION orbit_touch_counts_update();
     IF NOT EXISTS (SELECT 1 FROM contact_touch_counts) THEN
       ${TOUCH_RECOUNT};
     END IF;
   END $do$`,
  // "Has notes", answered without reading every contact's notes (TOAST) to find out: the
  // dashboard's eligibility predicate joins to this instead of testing contactHasNotesSql
  // per row, which was ~380 ms of its chart statement at 100k. Same predicate exactly.
  `CREATE INDEX IF NOT EXISTS contacts_with_notes_idx ON contacts(user_id, id)
     WHERE notes IS NOT NULL AND btrim(notes) <> ''`,
];

/**
 * Every `contacts` column the constellation payload is built from (`loadGraphData` and the SQL
 * it shares in `constellation-sql.ts` and `contact-avatar-sql.ts`). An UPDATE that changes none
 * of them leaves the chart as it was, so it does not move the version. `linkedin_slug` is not
 * listed: it is generated from `linkedin_url`, which is. `smoke-constellation-version` fails if
 * the graph starts reading a column missing here.
 */
export const CONSTELLATION_CONTACT_COLUMNS = [
  // First: a closeness recalibration writes only rows whose breakdown changed, so the WHEN
  // clause below is decided by its first comparison for every row of that bulk update.
  "closeness_breakdown",
  "full_name",
  "preferred_name",
  "company",
  "school",
  "industry",
  "title",
  "relationship_score",
  "last_interaction_at",
  "next_follow_up_at",
  "constellation_pin",
  "stated_closeness",
  "priority_level",
  "ai_summary",
  "key_facts",
  "email",
  "linkedin_url",
  "profile_image_source",
  // Compared through what the chart can see, not byte for byte: an inline image is up to 120 KB
  // and the chart only ever shows its owner-only route, and notes only as "has notes".
  "profile_image_url",
  "notes",
] as const;

const constellationAvatarKey = (row: string) =>
  `(CASE WHEN substr(${row}.profile_image_url, 1, 11) = 'data:image/' THEN 'data:image/' ELSE ${row}.profile_image_url END)`;
const constellationHasNotes = (row: string) => `(${row}.notes IS NOT NULL AND btrim(${row}.notes) <> '')`;
const CONSTELLATION_CONTACT_UPDATE_OF = CONSTELLATION_CONTACT_COLUMNS.join(", ");
const CONSTELLATION_CONTACT_CHANGED = [
  ...CONSTELLATION_CONTACT_COLUMNS.filter((c) => c !== "profile_image_url" && c !== "notes").map(
    (c) => `OLD.${c} IS DISTINCT FROM NEW.${c}`
  ),
  `${constellationAvatarKey("OLD")} IS DISTINCT FROM ${constellationAvatarKey("NEW")}`,
  `${constellationHasNotes("OLD")} IS DISTINCT FROM ${constellationHasNotes("NEW")}`,
].join(" OR ");

/**
 * `constellation_versions`: a per-user counter that moves whenever anything the constellation
 * draws changes, so a refetch can ask "has it changed?" for the price of one row
 * (`refreshGraphData`) instead of re-reading the network.
 *
 * Kept by the database rather than by the app's writers: the graph is built from contacts, tags,
 * interaction tallies, goals and settings, written from dozens of places, and a counter any one
 * of them forgot would leave a chart silently stale. Its own counter rather than
 * `closeness_cohorts.dirty_seq`, because marking the cohort dirty also schedules a closeness
 * recalibration, which an edit to a follow-up date has no business causing.
 *
 * Row triggers with `UPDATE OF` and `WHEN`, so an update that touches nothing the chart reads
 * (an embedding, an avatar probe) never fires. `orbit_constellation_bump` moves a user's
 * counter at most once per transaction (a transaction-local setting remembers it), so a bulk
 * write of 500 contacts or a whole recalibration is one upsert, not 500.
 */
const CONSTELLATION_VERSION_DDL = [
  // Two columns the triggers below name that the base DDL template does not create (the `alters`
  // list and `ensureColumn` add them, and both run before this list in every real migration).
  // Restated here, exactly as there, so this list stands on the template alone, the way
  // `smoke-scale-schema` applies it.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS stated_closeness integer`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS social_links jsonb DEFAULT '{}'`,
  `CREATE TABLE IF NOT EXISTS constellation_versions (
     user_id text PRIMARY KEY,
     seq bigint NOT NULL DEFAULT 0,
     changed_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE OR REPLACE FUNCTION orbit_constellation_bump(uid text) RETURNS void LANGUAGE plpgsql AS $f$
   BEGIN
     IF uid IS NULL OR current_setting('orbit.constellation_bumped', true) = uid THEN
       RETURN;
     END IF;
     INSERT INTO constellation_versions AS v (user_id, seq, changed_at) VALUES (uid, 1, now())
     ON CONFLICT (user_id) DO UPDATE SET seq = v.seq + 1, changed_at = now();
     PERFORM set_config('orbit.constellation_bumped', uid, true);
   END $f$`,
  `CREATE OR REPLACE FUNCTION orbit_constellation_user_row() RETURNS trigger LANGUAGE plpgsql AS $f$
   BEGIN
     IF TG_OP = 'DELETE' THEN
       PERFORM orbit_constellation_bump(OLD.user_id);
     ELSE
       PERFORM orbit_constellation_bump(NEW.user_id);
     END IF;
     RETURN NULL;
   END $f$`,
  // contact_tags has no user_id of its own. A link deleted with its contact finds no contact
  // here and moves nothing; the contact's own delete already did.
  `CREATE OR REPLACE FUNCTION orbit_constellation_contact_tag() RETURNS trigger LANGUAGE plpgsql AS $f$
   BEGIN
     PERFORM orbit_constellation_bump((SELECT user_id FROM contacts WHERE id =
       CASE WHEN TG_OP = 'DELETE' THEN OLD.contact_id ELSE NEW.contact_id END));
     RETURN NULL;
   END $f$`,
  `CREATE OR REPLACE TRIGGER contacts_constellation_write AFTER INSERT OR DELETE ON contacts
     FOR EACH ROW EXECUTE FUNCTION orbit_constellation_user_row()`,
  `CREATE OR REPLACE TRIGGER contacts_constellation_update
     AFTER UPDATE OF ${CONSTELLATION_CONTACT_UPDATE_OF} ON contacts
     FOR EACH ROW WHEN (${CONSTELLATION_CONTACT_CHANGED})
     EXECUTE FUNCTION orbit_constellation_user_row()`,
  `CREATE OR REPLACE TRIGGER contact_tags_constellation AFTER INSERT OR DELETE ON contact_tags
     FOR EACH ROW EXECUTE FUNCTION orbit_constellation_contact_tag()`,
  `CREATE OR REPLACE TRIGGER tags_constellation_rename AFTER UPDATE OF name ON tags
     FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
     EXECUTE FUNCTION orbit_constellation_user_row()`,
  // Itself trigger-kept from interactions, so a logged, synced or deleted interaction counts.
  `CREATE OR REPLACE TRIGGER contact_touch_counts_constellation
     AFTER INSERT OR UPDATE OR DELETE ON contact_touch_counts
     FOR EACH ROW EXECUTE FUNCTION orbit_constellation_user_row()`,
  `CREATE OR REPLACE TRIGGER user_goals_constellation AFTER INSERT OR UPDATE OR DELETE ON user_goals
     FOR EACH ROW EXECUTE FUNCTION orbit_constellation_user_row()`,
  `CREATE OR REPLACE TRIGGER user_settings_constellation AFTER UPDATE OF social_links ON user_settings
     FOR EACH ROW WHEN (OLD.social_links IS DISTINCT FROM NEW.social_links)
     EXECUTE FUNCTION orbit_constellation_user_row()`,
];

// Keep observation and effective dates separate. Only selected fields are
// retained. In particular no raw message, chat or note is copied here.
const KNOWLEDGE_DDL = [
  `ALTER TABLE knowledge_history ADD COLUMN IF NOT EXISTS evidence_revision text`,
  `ALTER TABLE knowledge_history ADD COLUMN IF NOT EXISTS extractor_version integer NOT NULL DEFAULT 1`,
  // Same input convention as memorySourceHashSql, so an edit invalidates both.
  `CREATE OR REPLACE FUNCTION orbit_link_evidence() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      SELECT md5(coalesce(floor(extract(epoch from i.interaction_date))::bigint::text, '')
        || '|' || coalesce(i.interaction_type, '') || '|' || coalesce(i.contact_id::text, '')
        || '|' || coalesce(nullif(i.raw_notes, ''), i.ai_summary, ''))
        INTO NEW.evidence_revision FROM interactions i WHERE i.id=NEW.evidence_id
          AND i.user_id=NEW.user_id AND i.contact_id=NEW.contact_id;
      IF NEW.evidence_revision IS NULL THEN RETURN NULL; END IF;
      RETURN NEW;
    END $f$`,
  `CREATE OR REPLACE TRIGGER orbit_link_evidence BEFORE INSERT ON knowledge_history
    FOR EACH ROW WHEN (NEW.evidence_id IS NOT NULL) EXECUTE FUNCTION orbit_link_evidence()`,
  `CREATE OR REPLACE FUNCTION orbit_history_fields(kind text, row_data jsonb)
    RETURNS jsonb LANGUAGE sql IMMUTABLE AS $f$
      SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
      FROM jsonb_each(row_data)
      WHERE key = ANY(CASE kind
        WHEN 'contacts' THEN ARRAY['title','company','location','school','shared_interests','relationship_score']
        WHEN 'contact_opportunities' THEN ARRAY['kind','label','status','direction','due_date','closed_at']
        WHEN 'contact_experiences' THEN ARRAY['kind','organization','title','start_year','start_month','end_year','end_month','is_current','source']
        WHEN 'contact_career_moves' THEN ARRAY['kind','from_org','from_title','to_org','to_title','started_year','started_month','source']
        WHEN 'relationship_digests' THEN ARRAY['needs','offers','working_on','topics']
        WHEN 'user_goals' THEN ARRAY['text','active','progress','category']
        WHEN 'user_projects' THEN ARRAY['title','topics','status']
        WHEN 'strategy_decisions' THEN ARRAY['decision','detail']
        ELSE ARRAY[]::text[] END)
    $f$`,
  `CREATE OR REPLACE FUNCTION orbit_career_date(item jsonb) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $f$
    SELECT CASE WHEN y BETWEEN 1000 AND 9999 THEN make_timestamptz(y,greatest(1,least(12,coalesce(m,1))),1,0,0,0,'UTC') END
    FROM (SELECT coalesce(item->>'started_year',item->>'start_year')::int AS y,
      coalesce(item->>'started_month',item->>'start_month')::int AS m) parts
    $f$`,
  `CREATE OR REPLACE FUNCTION orbit_snapshot(kind text, item jsonb) RETURNS integer LANGUAGE plpgsql AS $f$
    DECLARE
      owner_id text := item->>'user_id';
      k text := coalesce(item->>'subject',item->>'id',item->>'contact_id');
      person uuid := (CASE WHEN kind='contacts' THEN k ELSE item->>'contact_id' END)::uuid;
      evidence uuid := coalesce(item->>'source_interaction_id',item->>'watermark_interaction_id')::uuid;
      stamp timestamptz := clock_timestamp();
    BEGIN
      IF EXISTS (SELECT FROM knowledge_history WHERE user_id=owner_id AND source_kind=kind AND source_key=k)
        OR (person IS NOT NULL AND NOT EXISTS (SELECT FROM contacts WHERE user_id=owner_id AND id=person))
        OR (evidence IS NOT NULL AND NOT EXISTS (SELECT FROM interactions WHERE user_id=owner_id AND id=evidence AND contact_id=person))
        OR (kind='contact_opportunities' AND item->>'created_by'='ai' AND evidence IS NULL)
        THEN RETURN 0; END IF;
      INSERT INTO knowledge_history(user_id,contact_id,source_kind,source_key,evidence_id,effective_at,observed_at,origin,facts)
        VALUES(owner_id,person,kind,k,evidence,coalesce(orbit_career_date(item),(item->>'detected_at')::timestamptz,
          (item->>'watermark_at')::timestamptz,(item->>'closed_at')::timestamptz,
          (item->>'updated_at')::timestamptz,(item->>'created_at')::timestamptz,stamp),stamp,'snapshot',orbit_history_fields(kind,item));
      RETURN 1;
    END $f$`,
  `CREATE OR REPLACE FUNCTION orbit_record_history() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE
      item jsonb;
      prior jsonb;
      subject_key text;
      owner_id text;
      person uuid;
      evidence uuid;
      event_at timestamptz;
      origin_kind text;
      changes jsonb;
      stamp timestamptz := clock_timestamp();
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        prior := to_jsonb(OLD);
        subject_key := coalesce(prior->>'subject',prior->>'id',prior->>'contact_id');
        IF TG_OP='DELETE' OR OLD.user_id IS DISTINCT FROM NEW.user_id THEN
          IF TG_TABLE_NAME='user_projects' THEN
            DELETE FROM strategy_decisions WHERE user_id=OLD.user_id AND subject=subject_key;
          END IF;
          DELETE FROM knowledge_history WHERE user_id=OLD.user_id
            AND source_kind=TG_TABLE_NAME AND source_key=subject_key
            -- Merged profile snapshots already belong to the survivor. Its eventual
            -- erasure removes them via knowledge_history.contact_id ON DELETE CASCADE.
            AND (TG_TABLE_NAME <> 'contacts' OR contact_id IS NULL OR contact_id::text=subject_key);
          IF TG_OP='DELETE' THEN RETURN OLD; END IF;
        END IF;
      END IF;
      item := to_jsonb(NEW);
      owner_id := NEW.user_id;
      subject_key := coalesce(item->>'subject',item->>'id',item->>'contact_id');
      person := (CASE WHEN TG_TABLE_NAME='contacts' THEN item->>'id' ELSE item->>'contact_id' END)::uuid;
      evidence := coalesce(item->>'source_interaction_id',item->>'watermark_interaction_id')::uuid;
      changes := orbit_history_fields(TG_TABLE_NAME,item);
      IF TG_OP='UPDATE' AND NEW.user_id=OLD.user_id THEN
        IF prior->>'contact_id' IS DISTINCT FROM item->>'contact_id' THEN
          UPDATE knowledge_history SET contact_id=person
            WHERE user_id=owner_id AND source_kind=TG_TABLE_NAME AND source_key=subject_key;
        END IF;
        IF changes=orbit_history_fields(TG_TABLE_NAME,prior) AND
          (prior->>'source_interaction_id') IS NOT DISTINCT FROM (item->>'source_interaction_id') AND
          (prior->>'watermark_interaction_id') IS NOT DISTINCT FROM (item->>'watermark_interaction_id') THEN
          RETURN NEW;
        END IF;
        PERFORM orbit_snapshot(TG_TABLE_NAME,prior);
      END IF;
      IF person IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM contacts WHERE id=person AND user_id=owner_id
      ) THEN RETURN NEW; END IF;
      IF evidence IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM interactions WHERE id=evidence AND user_id=owner_id AND contact_id=person
      ) THEN RETURN NEW; END IF;
      IF TG_TABLE_NAME='contact_opportunities' AND (prior->>'source_interaction_id' IS NOT NULL OR item->>'created_by'='ai')
        AND evidence IS NULL THEN RETURN NEW; END IF;
      origin_kind := CASE
        WHEN TG_TABLE_NAME='relationship_digests' THEN 'inferred'
        WHEN TG_TABLE_NAME='strategy_decisions' THEN 'user'
        WHEN TG_TABLE_NAME='user_projects' AND item->>'detected_from'<>'manual' THEN 'inferred'
        WHEN TG_TABLE_NAME='contact_opportunities' THEN coalesce(item->>'created_by','record')
        ELSE 'record' END;
      event_at := CASE
        WHEN TG_TABLE_NAME='relationship_digests' THEN (item->>'watermark_at')::timestamptz
        WHEN TG_TABLE_NAME='contact_opportunities' AND TG_OP='INSERT' AND evidence IS NOT NULL AND item->>'closed_at' IS NULL THEN
          (SELECT interaction_date FROM interactions WHERE id=evidence AND user_id=owner_id)
        WHEN TG_TABLE_NAME='contact_opportunities' AND item->>'closed_at' IS NOT NULL THEN (item->>'closed_at')::timestamptz
        WHEN TG_TABLE_NAME IN ('contact_experiences','contact_career_moves') AND TG_OP='INSERT' THEN
          coalesce(orbit_career_date(item),(item->>'detected_at')::timestamptz,(item->>'created_at')::timestamptz)
        WHEN TG_OP='INSERT' THEN (item->>'created_at')::timestamptz
        ELSE NULL END;
      INSERT INTO knowledge_history(user_id,contact_id,source_kind,source_key,evidence_id,effective_at,observed_at,origin,facts)
        VALUES(owner_id,person,TG_TABLE_NAME,subject_key,evidence,coalesce(event_at,stamp),stamp,origin_kind,changes);
      RETURN NEW;
    END $f$`,
  `DO $f$ DECLARE t text;
    BEGIN
      FOREACH t IN ARRAY ARRAY['contacts','contact_opportunities','contact_experiences','contact_career_moves',
        'relationship_digests','user_goals','user_projects','strategy_decisions'] LOOP
        IF to_regclass(t) IS NOT NULL THEN
          EXECUTE format('CREATE OR REPLACE TRIGGER orbit_knowledge_changed AFTER INSERT OR DELETE OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orbit_record_history()',t);
        END IF;
      END LOOP;
    END $f$`,
];

export const SCALE_DDL: string[] = [
  ...KNOWLEDGE_DDL,
  `ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS orbit_voice_enabled boolean DEFAULT false`,
  `ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS orbit_voice_changed_at timestamptz`,
  `CREATE TABLE IF NOT EXISTS orbit_voice_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    thread_id uuid NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    ended_at timestamptz,
    tool_calls integer NOT NULL DEFAULT 0,
    scope jsonb NOT NULL DEFAULT '{}'::jsonb,
    time_zone text NOT NULL DEFAULT 'UTC'
  )`,
  `ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS orbit_voice_config jsonb`,
  `ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS orbit_voice_health jsonb`,
  // Existing enabled ElevenLabs configurations retain their provider on upgrade.
  `UPDATE site_settings SET orbit_voice_config = '{"provider":"elevenlabs","fallback":"none","deepgram":{"listenModel":"nova-3","thinkModel":"gpt-4o-mini","voice":"aura-2-asteria-en"},"elevenlabs":{"voiceId":"","ttsModel":"eleven_flash_v2_5"}}'::jsonb
     WHERE orbit_voice_enabled = true AND orbit_voice_config IS NULL`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'elevenlabs'`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS fallback boolean NOT NULL DEFAULT false`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS connected_at timestamptz`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS last_seen_at timestamptz`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT 'starting'`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS cosmo boolean NOT NULL DEFAULT false`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS tainted_by text`,
  `ALTER TABLE orbit_voice_sessions ADD COLUMN IF NOT EXISTS auto_applied integer NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS orbit_voice_sessions_user_idx ON orbit_voice_sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS orbit_voice_sessions_thread_idx ON orbit_voice_sessions(thread_id)`,
  // --- v62: meeting-notes workflow ---------------------------------------------------
  //
  // A cadence the notes actually stated ("check in monthly"). Days, because every consumer
  // already works in days. Only the NEXT occurrence is ever scheduled off it — see the
  // column comment in schema.ts for why this is not an RRULE and not a recurring series.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS cadence_days integer`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS cadence_phrase text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS cadence_source text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS cadence_set_at timestamptz`,
  // Whether the notes SAID a reminder or Orbit inferred it. Existing rows default to
  // 'explicit', which is correct: implied items did not exist before this column did.
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'explicit'`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS confidence_score integer`,
  // The brief's single "what to do next" clause.
  `ALTER TABLE contact_briefs ADD COLUMN IF NOT EXISTS next_step text`,
  // Schema v144: how the person bears on the user's active goals ({ judged, items }, see
  // contactBriefs.goalFit). Null = never judged; no backfill.
  `ALTER TABLE contact_briefs ADD COLUMN IF NOT EXISTS goal_fit jsonb`,
  // Multi-file capture: one file = one meeting = one job, grouped by batch_group_id.
  `ALTER TABLE capture_jobs ADD COLUMN IF NOT EXISTS batch_group_id uuid`,
  `ALTER TABLE capture_jobs ADD COLUMN IF NOT EXISTS source_label text`,
  `ALTER TABLE capture_jobs ADD COLUMN IF NOT EXISTS mention_picks jsonb NOT NULL DEFAULT '[]'`,
  `CREATE INDEX IF NOT EXISTS capture_jobs_user_batch_idx ON capture_jobs(user_id, batch_group_id)`,
  // v132: what each capture was read from, by content hash, so a file dropped a second time
  // is recognised (`findCapturedFiles`). GIN because the one question asked of it is an
  // `&&` overlap against a handful of hashes, across every job the user has.
  `ALTER TABLE capture_jobs ADD COLUMN IF NOT EXISTS source_file_hashes text[] NOT NULL DEFAULT '{}'`,
  `CREATE INDEX IF NOT EXISTS capture_jobs_source_file_hashes_idx ON capture_jobs USING gin (source_file_hashes)`,

  // --- Generated columns -----------------------------------------------------------
  //
  // An attendee's employer, normalised. MUST stay byte-identical to `normalizeCompanyKey`
  // in `src/lib/company-name.ts`: the company panel groups a roster by this column and then
  // compares the result against keys computed in JavaScript, so a disagreement does not
  // throw — it silently splits "Stripe" and "Stripe, Inc." into two companies on one page.
  //
  // Generated rather than written, because it derives from a column five different
  // acquisition paths write, and one of them would eventually forget.
  `ALTER TABLE event_attendees ADD COLUMN IF NOT EXISTS company_key text
     GENERATED ALWAYS AS (
       nullif(trim(regexp_replace(regexp_replace(lower(company), '[^a-z0-9\\s]', ' ', 'g'), '\\s+', ' ', 'g')), '')
     ) STORED`,
  `CREATE INDEX IF NOT EXISTS event_attendees_company_key_idx
     ON event_attendees(user_id, company_key) WHERE company_key IS NOT NULL`,
  //
  // Last-name sort key. This is the keyset-pagination ordering column, and it must agree
  // exactly with what the UI would have computed — `lastNameSortKey` in
  // `src/actions/contacts.ts` and `lastNameOf` in `contacts-list.tsx` both derived this in
  // JavaScript, and a page boundary that disagrees with the sort silently drops or repeats
  // contacts. Both of those are deleted in favour of this column.
  // Text in parentheses is dropped first: "Briana (Simmons) Medley" files under M, not "(simmons)".
  // A drop-and-add (the old expression is baked into the column), run only while the stored
  // expression lacks the strip — see `applyScaleSchema`. The index below is rebuilt after it.
  DROP_SORT_KEY_STATEMENT,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS sort_key text
     GENERATED ALWAYS AS (
       lower(coalesce(
         nullif(trim(last_name), ''),
         nullif(split_part(trim(regexp_replace(full_name, '\\([^)]*\\)', '', 'g')), ' ', -1), ''),
         split_part(trim(full_name), ' ', -1)
       ))
     ) STORED`,

  // Normalized LinkedIn slug — the identity two accounts are matched on, so mutual-contact
  // lookup can use an index instead of a leading-wildcard ILIKE across every user's contacts.
  //
  // Dropped first because a generated column's expression cannot be altered in place, and an
  // earlier revision of this stopped at the first `/` only. That left the query string on the
  // slug, so the same person saved as `/in/ada` by one account and `/in/ada?trk=...` by
  // another would not match. Cheap to redo — the column is derived, so Postgres refills it,
  // and this only runs when `SCHEMA_VERSION` changes.
  //
  // Must stay in step with `extractLinkedinSlug` in `src/actions/contacts.ts`, whose regex
  // this reproduces: everything after `/in/` up to a `/`, `?` or `#`.
  `ALTER TABLE contacts DROP COLUMN IF EXISTS linkedin_slug`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS linkedin_slug text
     GENERATED ALWAYS AS (
       lower(nullif(
         split_part(split_part(split_part(split_part(coalesce(linkedin_url, ''), '/in/', 2), '?', 1), '#', 1), '/', 1),
         ''
       ))
     ) STORED`,

  // Weighted search vector. The weight classes mirror FIELD_WEIGHTS in
  // `src/lib/keyword-search.ts`: name is an A, employer/school/role a B, the contact
  // details a C, and free text a D. 'simple' rather than 'english' on purpose — names and
  // companies are not English words and stemming them ("Manning" -> "Man") loses matches.
  //
  // Tags are not here: they live in their own table and a generated column may only read
  // its own row. Tag matches are an EXISTS subquery in the search predicate instead.
  //
  // `opportunities` IS here, at weight C, and that is the point of the drop below. It is the
  // denormalised mirror of `contact_opportunities` ("Referral — could forward my resume"), and
  // without it the one search people specifically come back to Orbit to run — "who can refer
  // me?" — matched only through the semantic arm, which is a ranking, not a guarantee. C
  // rather than D because an opportunity is a deliberate classification of what a
  // relationship can produce, not incidental prose.
  //
  // `::text` renders the jsonb array including its brackets and quotes; the 'simple'
  // tokenizer discards those and keeps the words, which is all this needs. A subquery over
  // `jsonb_array_elements_text` would read better and is not allowed in a generated column.
  //
  // Dropped first because a generated column's expression cannot be altered in place —
  // `ADD COLUMN IF NOT EXISTS` against an existing column is a silent no-op, so a database
  // that already has `search_tsv` would never pick the new expression up. Same reasoning as
  // `linkedin_slug` above. Cheap to redo: the column is derived, Postgres refills it, the
  // dependent GIN index is dropped with it and recreated by `contacts_search_gin` further
  // down this list, and this only runs when `SCHEMA_VERSION` changes.
  `ALTER TABLE contacts DROP COLUMN IF EXISTS search_tsv`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS search_tsv tsvector
     GENERATED ALWAYS AS (
       setweight(to_tsvector('simple', coalesce(full_name, '') || ' ' || coalesce(preferred_name, '')), 'A') ||
       setweight(to_tsvector('simple', coalesce(company, '') || ' ' || coalesce(school, '') || ' ' || coalesce(title, '')), 'B') ||
       setweight(to_tsvector('simple', coalesce(email, '') || ' ' || coalesce(location, '') || ' ' || coalesce(how_met, '') || ' ' || coalesce(met_context, '') || ' ' || coalesce(industry, '') || ' ' || coalesce(opportunities::text, '')), 'C') ||
       setweight(to_tsvector('simple', coalesce(ai_summary, '') || ' ' || coalesce(notes, '')), 'D')
     ) STORED`,

  // --- Materialized closeness ------------------------------------------------------
  //
  // Closeness is cohort-relative: a contact's ring is its position in the distribution
  // formed by the whole network, which is why every surface used to scan every contact to
  // render any of them. These columns hold the already-applied result so a page of 50 can
  // be served without the other 4,950. See `src/lib/closeness-materialize.ts`.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS closeness_raw real`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS closeness integer`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS closeness_tier text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS orbit_score integer`,
  // Evidence and prior are what `selectTriageCandidates` ranks on; it read them off the
  // in-memory breakdown, so they have to survive the move to storage.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS closeness_evidence real`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS closeness_prior real`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS closeness_computed_at timestamptz`,
  // The full `ClosenessBreakdown`, including the component scores (strength, recency,
  // cadence, goal relevance) that the contact-detail explanation renders. The scalar
  // columns above are what the list page reads and sorts on; this is what the surfaces
  // that want the whole picture read, so neither has to recompute the cohort.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS closeness_breakdown jsonb`,

  // The per-user distribution the scores above were applied against. `snapshot` holds a
  // fixed-size quantile sketch rather than the raw sorted array, so this row stays the
  // same size whether the user has 50 contacts or 50,000. `dirty_at` is set by writes and
  // drained by recalibration.
  `CREATE TABLE IF NOT EXISTS closeness_cohorts (
     user_id text PRIMARY KEY,
     snapshot jsonb NOT NULL DEFAULT '{}',
     contact_count integer NOT NULL DEFAULT 0,
     computed_at timestamptz NOT NULL DEFAULT now(),
     dirty_at timestamptz
   )`,
  // `dirty_seq` counts dirty marks, so a recalibration can clear `dirty_at` only when no write
  // landed while it ran (`dirty_at` alone cannot say: markCohortDirty coalesces it). The claim
  // and lease stop two background recalibrations of one user from overlapping.
  `ALTER TABLE closeness_cohorts ADD COLUMN IF NOT EXISTS dirty_seq bigint NOT NULL DEFAULT 0`,
  `ALTER TABLE closeness_cohorts ADD COLUMN IF NOT EXISTS recalc_claim text`,
  `ALTER TABLE closeness_cohorts ADD COLUMN IF NOT EXISTS recalc_lease_until timestamptz`,

  ...TOUCH_COUNT_DDL,
  ...CONSTELLATION_VERSION_DDL,

  // --- Indexes ---------------------------------------------------------------------
  //
  // Serves the default keyset page. The trailing full_name and id break ties so the cursor
  // is total-ordered — without them two people sorting equal can straddle a page boundary.
  `CREATE INDEX IF NOT EXISTS contacts_user_sort_idx ON contacts(user_id, sort_key, full_name, id)`,
  `CREATE INDEX IF NOT EXISTS contacts_user_updated_idx ON contacts(user_id, updated_at DESC)`,
  // Column directions match `orderFor` in `src/actions/contacts.ts` exactly, including the
  // descending id. The cursor is a row-value comparison, which needs every element ordered
  // the same way, so the index has to be declared that way to serve it.
  `CREATE INDEX IF NOT EXISTS contacts_user_closeness_idx ON contacts(user_id, closeness DESC, id DESC)`,
  // v205: the rate-limit prune's range scan (FIX_PLAN 3.3). See `pruneRateLimitBuckets`.
  `CREATE INDEX IF NOT EXISTS rate_limit_buckets_window_started_idx ON rate_limit_buckets(window_started_at)`,
  // v207: the contacts list's closeness sort is NULLS LAST (audit M-12), which the index
  // above (DESC = NULLS FIRST) cannot serve. Kept alongside it: other readers order that way.
  `CREATE INDEX IF NOT EXISTS contacts_user_closeness_nl_idx ON contacts(user_id, closeness DESC NULLS LAST, id DESC)`,
  // v207: the outbound webhook drain's claim (audit M-03). See `claimDueDeliveries`.
  `ALTER TABLE outbound_webhook_deliveries ADD COLUMN IF NOT EXISTS claimed_by text`,
  `ALTER TABLE outbound_webhook_deliveries ADD COLUMN IF NOT EXISTS claimed_until timestamptz`,
  // v207: the referral tier notice's claim (audit L-20). See `notifyIfTierUnlocked`.
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS referral_tier_mailed integer NOT NULL DEFAULT 0`,
  // v207: Stop versus a dropped connection (audit L-25). See `markTurnStopped`.
  `ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS stopped_turn_id text`,
  // v214: steering a running answer. See `addTurnSteer`.
  `ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS pending_steer jsonb`,
  // v215: pinned conversations. See `pinThread`.
  `ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS pinned_at timestamptz`,
  // v263: archived and temporary chats. See `archiveThread` and `TEMPORARY_CHAT_MS`.
  `ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS archived_at timestamptz`,
  `ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS temporary_until timestamptz`,
  // v216: files attached to a chat question. See `@/lib/chat-attachments`.
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachments jsonb`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS client_turn_id text`,
  `CREATE INDEX IF NOT EXISTS contacts_user_recent_idx ON contacts(user_id, updated_at DESC, id DESC)`,
  // Backs BOTH the "Last spoken" sort on /contacts and the composer's pickers, which open
  // on "who have I actually spoken to lately" rather than whoever is alphabetically first
  // (`updated_at` is the wrong column for that — editing a contact is not talking to them).
  //
  // Main grew `contacts_user_last_interaction_idx` with the same leading columns while this
  // branch grew this one; they are not kept side by side because this is a strict superset —
  // the `id DESC` tiebreak the keyset cursor in `listContactsPage` needs, on top of a prefix
  // that answers the picker's query identically. Two indexes over the same columns cost
  // every write twice and buy one query nothing.
  //
  // NULLS LAST must be spelled out here and in `orderFor` together: an index whose null
  // ordering disagrees with the query's is simply not used, and the sort silently becomes a
  // full scan as the network grows.
  `CREATE INDEX IF NOT EXISTS contacts_user_last_touch_idx ON contacts(user_id, last_interaction_at DESC NULLS LAST, id DESC)`,
  `CREATE INDEX IF NOT EXISTS contacts_search_gin ON contacts USING gin(search_tsv)`,
  `CREATE INDEX IF NOT EXISTS contacts_slug_idx ON contacts(linkedin_slug) WHERE linkedin_slug IS NOT NULL`,
  // Schema v238: contacts by address across accounts (the email photo pool, the admin People list).
  `CREATE INDEX IF NOT EXISTS contacts_email_lower_idx ON contacts(lower(email)) WHERE email IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS contacts_user_email_idx ON contacts(user_id, email) WHERE email IS NOT NULL`,
  // Both of these back a foreign key that had no index: deleting a company or a tag was a
  // full scan of the referencing table.
  `CREATE INDEX IF NOT EXISTS contacts_company_id_idx ON contacts(company_id)`,
  `CREATE INDEX IF NOT EXISTS contact_tags_tag_idx ON contact_tags(tag_id)`,
  // `(user_id, contact_id, ...)` cannot serve a plain user+date ordering, so the knowledge
  // base and outreach refresh had no usable index for their scans.
  `CREATE INDEX IF NOT EXISTS interactions_user_date_idx ON interactions(user_id, interaction_date DESC)`,
  `CREATE INDEX IF NOT EXISTS embeddings_user_src_idx ON contact_embeddings(user_id, source_type, contact_id)`,
  // Reminders had `(user_id, status)`, `(user_id, due_date)` and `(user_id, list_id)` but
  // nothing on contact_id, while eight hot paths filter by it — the contact detail page,
  // every reminder write, calendar sync, and the import engine's per-chunk `inArray` dedupe.
  // Each of those was a per-user index scan plus a filter instead of a point lookup.
  `CREATE INDEX IF NOT EXISTS reminders_user_contact_idx ON reminders(user_id, contact_id)`,
  // Company/school concentration in `src/lib/closeness-materialize.ts` counts with
  // `lower(trim(company)) = $1`. A b-tree on the bare column cannot serve that — Postgres
  // could only use the user_id prefix and then filter every one of that user's entries —
  // so these are expression indexes matching the predicate exactly. `lower` and `btrim`
  // are both immutable, which is what makes them indexable. This runs on every contact
  // create, update and logInteraction, so it is not a cold path.
  `CREATE INDEX IF NOT EXISTS contacts_user_company_norm_idx ON contacts(user_id, lower(trim(company)))`,
  `CREATE INDEX IF NOT EXISTS contacts_user_school_norm_idx ON contacts(user_id, lower(trim(school)))`,
  // Lets upsertContactEmbedding and rebuildContactEmbeddingsBatch skip the embedding API
  // call entirely when a row's source content hasn't changed since it was last embedded.
  `ALTER TABLE contact_embeddings ADD COLUMN IF NOT EXISTS content_hash text`,

  // --- Passage retrieval over the user's own writing (v79) -------------------------------
  //
  // `interactions` — the real note, meeting and call rows — has never had a full-text index.
  // Only `contacts` did, which is why the only way to find a note was to already know whose
  // it was: "what did I discuss about fundraising in March" had no query plan at all.
  //
  // 'simple', matching `contacts.search_tsv`, so one `websearch_to_tsquery('simple', …)`
  // string serves both and the stopword handling cannot diverge between them. A generated
  // column is legal here because every source column lives on the same row — unlike the tags
  // that could not join `contacts.search_tsv`.
  `ALTER TABLE interactions ADD COLUMN IF NOT EXISTS search_tsv tsvector
     GENERATED ALWAYS AS (
       setweight(to_tsvector('simple', coalesce(ai_summary, '')), 'B') ||
       setweight(to_tsvector('simple', coalesce(topics::text, '') || ' ' || coalesce(action_items::text, '')), 'C') ||
       setweight(to_tsvector('simple', coalesce(raw_notes, '')), 'D')
     ) STORED`,
  `CREATE INDEX IF NOT EXISTS interactions_search_gin ON interactions USING gin(search_tsv)`,
  // Reminders are the other thing the user wrote that chat could not find by its words.
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS search_tsv tsvector
     GENERATED ALWAYS AS (
       to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(description, ''))
     ) STORED`,
  `CREATE INDEX IF NOT EXISTS reminders_search_gin ON reminders USING gin(search_tsv)`,

  `ALTER TABLE memory_chunks ADD COLUMN IF NOT EXISTS search_tsv tsvector
     GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED`,
  `CREATE INDEX IF NOT EXISTS memory_chunks_search_gin ON memory_chunks USING gin(search_tsv)`,
  // The identity of a chunk: one row per (source, position). `syncMemoryChunks` writes
  // against it, so re-chunking an edited note replaces rather than accumulates.
  `CREATE UNIQUE INDEX IF NOT EXISTS memory_chunks_source_uidx
     ON memory_chunks(user_id, source_kind, source_id, chunk_index)`,
  // Date-scoped recall — "in March" — is a plain range predicate on this.
  `CREATE INDEX IF NOT EXISTS memory_chunks_user_date_idx ON memory_chunks(user_id, occurred_at DESC)`,
  // Anyone named in the passage, not just its subject: this is what makes a note about a
  // dinner findable from any of the four people at it.
  `CREATE INDEX IF NOT EXISTS memory_chunks_contacts_gin ON memory_chunks USING gin(contact_ids)`,
  // The backfill's claim. Partial, so it stays the size of the work outstanding rather than
  // the size of the table — the same shape as `contacts.embedding_stale_at`'s index.
  `CREATE INDEX IF NOT EXISTS memory_chunks_pending_idx ON memory_chunks(user_id)
     WHERE embedded_hash IS DISTINCT FROM content_hash`,

  // --- YC-mode admin console --------------------------------------------------------
  //
  // Every one of these tables shipped with `CREATE TABLE IF NOT EXISTS` above and no
  // index beyond its primary key. Small at launch, but each row is a hand-entered log
  // entry an operator adds over the life of the company, and every YC-mode page load
  // filters or sorts on exactly the column indexed here — see the matching Drizzle
  // `index()` call on each table in `schema.ts` for which query it serves.
  `CREATE INDEX IF NOT EXISTS startup_expenses_incurred_idx ON startup_expenses(incurred_at)`,
  `CREATE INDEX IF NOT EXISTS cash_snapshots_as_of_idx ON cash_snapshots(as_of)`,
  `CREATE INDEX IF NOT EXISTS acquisition_spend_created_idx ON acquisition_spend(created_at)`,
  `CREATE INDEX IF NOT EXISTS fundraising_rounds_created_idx ON fundraising_rounds(created_at)`,
  `CREATE INDEX IF NOT EXISTS fundraising_investors_round_idx ON fundraising_investors(round_id)`,
  `CREATE INDEX IF NOT EXISTS fundraising_investors_committed_idx ON fundraising_investors(committed_at)`,
  `CREATE INDEX IF NOT EXISTS non_dilutive_funding_awarded_idx ON non_dilutive_funding(awarded_at)`,

  // The one admin_audit_log query that leads with admin_user_id (`recordAccountView`'s
  // throttle check) had no supporting index — its three existing indexes lead with
  // created_at, target_user_id, and action respectively.
  `CREATE INDEX IF NOT EXISTS admin_audit_log_admin_target_idx ON admin_audit_log(admin_user_id, target_user_id, created_at)`,

  // Legacy action items → rows. Idempotent through the unique (user_id, item_hash) index —
  // which is why this lives here rather than in `ADMIN_V2_STATEMENTS`: this runs via
  // `applyScaleSchema`, AFTER `applySchema` has created every index, so the ON CONFLICT
  // target the INSERT depends on is guaranteed to exist. `ADMIN_V2_STATEMENTS` is spread
  // into the `alters` pass, which runs BEFORE indexes — an insert placed there would fail
  // on any database (fresh or upgrading) that does not already have this index.
  // The hash formula MUST equal actionItemHash() in src/lib/action-items.ts.
  `INSERT INTO action_items (user_id, contact_id, interaction_id, text, position, item_hash)
   SELECT i.user_id, i.contact_id, i.id, a.value, a.ordinality - 1,
          encode(sha256(convert_to(i.id::text || '|' || lower(btrim(a.value)), 'UTF8')), 'hex')
   FROM interactions i, jsonb_array_elements_text(COALESCE(i.action_items, '[]'::jsonb)) WITH ORDINALITY a
   WHERE jsonb_typeof(i.action_items) = 'array' AND btrim(a.value) <> ''
   ON CONFLICT (user_id, item_hash) DO NOTHING`,

  // --- LinkedIn profiles -----------------------------------------------------------
  //
  // The unique index is what makes a profile row per contact an invariant rather than a
  // convention: `saveContactProfile` upserts on it.
  `CREATE UNIQUE INDEX IF NOT EXISTS contact_profiles_contact_uidx
     ON contact_profiles(user_id, contact_id)`,
  `CREATE INDEX IF NOT EXISTS contact_experiences_contact_idx
     ON contact_experiences(user_id, contact_id, sort_index)`,
  // "Who has ever worked at X". Read by wordsArm in src/lib/search-words-arm.ts -- but
  // for its LEADING COLUMN ONLY: EXPLAIN over 60k rows across 120 tenants shows a bitmap
  // index scan whose Index Cond is user_id alone, scoping the scan to one tenant, after
  // which the organization patterns are applied as a post-index filter. They start with a
  // wildcard, and that is what stops the second column from being used.
  //
  // It is NOT read by experienceExists in filterCondition, despite an earlier comment here
  // saying so: Postgres hashes that correlated subquery into a SubPlan and seq-scans
  // contact_experiences across every tenant (60000 rows removed by filter), losing even
  // the user_id scoping. Worth revisiting if the filter path ever gets hot.
  //
  // Keep prose in this array free of backticks: the schema-ddl guard's fingerprint treats
  // every backtick pair between these brackets as a DDL statement.
  `CREATE INDEX IF NOT EXISTS contact_experiences_org_idx
     ON contact_experiences(user_id, organization_normalized)`,
  // The job-movement log. The unique key makes re-detecting the same move a no-op.
  `CREATE UNIQUE INDEX IF NOT EXISTS contact_career_moves_dedupe_uidx
     ON contact_career_moves(user_id, contact_id, dedupe_key)`,
  `CREATE INDEX IF NOT EXISTS contact_career_moves_contact_idx
     ON contact_career_moves(user_id, contact_id, detected_at)`,

  // --- Duplicate prevention --------------------------------------------------------
  //
  // This unique index is the feature. Every other piece of duplicate handling is advisory;
  // this is the only thing that can stop two concurrent writers both creating a contact
  // for the same person, because it is the only check that is not a check-then-insert.
  //
  // It is safe to create unconditionally, which is worth spelling out because the obvious
  // reading says otherwise. An existing account can absolutely have two contacts sharing an
  // email, so a unique index over a table backfilled from contacts would fail -- the trap
  // contact_tags_pair_uidx hit, which had to delete rows before it could claim its
  // constraint. It does not apply here because contact_identities starts EMPTY on every
  // database, new or upgrading. The backfill runs afterwards, in TypeScript, and claims
  // identities oldest-contact-first with ON CONFLICT DO NOTHING; the contacts that lose a
  // claim are precisely the pre-existing duplicates, and they are surfaced for review
  // rather than deleted to make an index creatable. See backfillContactIdentities in
  // src/lib/contact-identity.ts.
  `CREATE UNIQUE INDEX IF NOT EXISTS contact_identities_user_kind_value_uidx
     ON contact_identities(user_id, kind, value)`,
  // The anti-join the backfill pages through, and the FK index that stops a contact
  // delete from scanning this table (the omission contacts_company_id_idx was added for).
  `CREATE INDEX IF NOT EXISTS contact_identities_contact_idx
     ON contact_identities(contact_id)`,

  // Alias lookup: a stale contact id in, the surviving contact id out. Unique because a
  // contact can only be merged away once -- attempting it twice is a bug, not a no-op.
  `CREATE UNIQUE INDEX IF NOT EXISTS contact_merges_loser_uidx
     ON contact_merges(loser_contact_id)`,
  // The undo list, newest first.
  `CREATE INDEX IF NOT EXISTS contact_merges_user_idx
     ON contact_merges(user_id, merged_at DESC)`,
  // Path compression rewrites winner_contact_id on every subsequent merge in a chain.
  `CREATE INDEX IF NOT EXISTS contact_merges_winner_idx
     ON contact_merges(user_id, winner_contact_id)`,

  `CREATE UNIQUE INDEX IF NOT EXISTS duplicate_suggestions_pair_uidx
     ON duplicate_suggestions(user_id, contact_a_id, contact_b_id)`,
  // Partial: the review page only ever reads pending pairs, and dismissed ones accumulate
  // forever by design (a dismissal has to outlive the suggestion or the page re-proposes
  // a pair the user already rejected).
  `CREATE INDEX IF NOT EXISTS duplicate_suggestions_pending_idx
     ON duplicate_suggestions(user_id, confidence DESC)
     WHERE status = 'pending'`,

  // --- Capture history ---------------------------------------------------------------
  //
  // How a capture's notes arrived (typed, voice, photos...), for the history list's icons.
  // Here rather than only in the CREATE TABLE above, which never adds a column to a
  // note_batches table that already exists.
  `ALTER TABLE note_batches ADD COLUMN IF NOT EXISTS input_sources jsonb NOT NULL DEFAULT '[]'`,

  // --- v118: foreign-key and sweep indexes -------------------------------------------
  //
  // Postgres enforces ON DELETE CASCADE / SET NULL by running "WHERE fk_col = $1" against
  // the child table once per parent row deleted, and it never adds user_id to that probe.
  // Every child below had only indexes LEADING with user_id, which that probe cannot use,
  // so deleting one contact (a delete, a merge, an import undo, an account purge) or one
  // interaction seq-scanned each of these tables across every tenant. Partial where the
  // column is nullable and mostly null: the probe's equality implies NOT NULL, so the
  // planner still uses the smaller index.
  //
  // Contact children.
  `CREATE INDEX IF NOT EXISTS reminders_contact_idx
     ON reminders(contact_id) WHERE contact_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS memory_chunks_contact_idx
     ON memory_chunks(contact_id) WHERE contact_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS interaction_mentions_contact_idx
     ON interaction_mentions(contact_id)`,
  `CREATE INDEX IF NOT EXISTS action_items_contact_idx ON action_items(contact_id)`,
  `CREATE INDEX IF NOT EXISTS contact_opportunities_contact_idx
     ON contact_opportunities(contact_id)`,
  // Also the contact page's job-match list, which filters on (user_id, contact_id) and
  // could only use the user_id prefix of the (user_id, posting_id, contact_id) key.
  `CREATE INDEX IF NOT EXISTS job_posting_matches_contact_idx
     ON job_posting_matches(contact_id)`,
  // v133: Radar's contact children. Recommendations are rewritten nightly and feedback
  // is kept for suppression, so both see contact deletes and merges.
  `CREATE INDEX IF NOT EXISTS recommendations_contact_idx ON recommendations(contact_id)`,
  `CREATE INDEX IF NOT EXISTS recommendations_secondary_contact_idx ON recommendations(secondary_contact_id) WHERE secondary_contact_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS radar_opportunities_user_status_score_idx ON radar_opportunities(user_id, status, score DESC)`,
  `CREATE INDEX IF NOT EXISTS recommendation_feedback_contact_idx
     ON recommendation_feedback(contact_id)`,
  // v135: Radar's outside-world signals, same reasoning: contact deletes and merges.
  `CREATE INDEX IF NOT EXISTS contact_signals_contact_idx ON contact_signals(contact_id)`,
  // Merge relies on this cascade on purpose, and dismissed pairs are kept forever.
  `CREATE INDEX IF NOT EXISTS duplicate_suggestions_contact_a_idx
     ON duplicate_suggestions(contact_a_id)`,
  `CREATE INDEX IF NOT EXISTS duplicate_suggestions_contact_b_idx
     ON duplicate_suggestions(contact_b_id)`,
  `CREATE INDEX IF NOT EXISTS suggested_reminders_contact_idx
     ON suggested_reminders(contact_id) WHERE contact_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS outreach_prospects_contact_idx
     ON outreach_prospects(contact_id) WHERE contact_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS contact_experiences_contact_fk_idx
     ON contact_experiences(contact_id)`,
  `CREATE INDEX IF NOT EXISTS contact_profiles_contact_fk_idx
     ON contact_profiles(contact_id)`,
  `CREATE INDEX IF NOT EXISTS user_recruiter_links_contact_idx
     ON user_recruiter_links(contact_id) WHERE contact_id IS NOT NULL`,
  // Interaction children. action_items also serves syncActionItems and the note-save
  // reads, which filter on interaction_id and order by position.
  `CREATE INDEX IF NOT EXISTS reminders_source_interaction_idx
     ON reminders(source_interaction_id) WHERE source_interaction_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS action_items_interaction_idx
     ON action_items(interaction_id, position)`,
  `CREATE INDEX IF NOT EXISTS contact_opportunities_source_interaction_idx
     ON contact_opportunities(source_interaction_id) WHERE source_interaction_id IS NOT NULL`,
  // Reminder children. action_items also serves completeReminder, which looks up the open
  // items behind the reminder being completed.
  `CREATE INDEX IF NOT EXISTS action_items_reminder_idx
     ON action_items(reminder_id) WHERE reminder_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS suggested_reminders_reminder_idx
     ON suggested_reminders(reminder_id) WHERE reminder_id IS NOT NULL`,
  // Deleting a reminder list nulls list_id on its reminders.
  `CREATE INDEX IF NOT EXISTS reminders_list_id_idx
     ON reminders(list_id) WHERE list_id IS NOT NULL`,
  // Company children, fired once per company by an account purge.
  `CREATE INDEX IF NOT EXISTS event_companies_company_idx ON event_companies(company_id)`,
  `CREATE INDEX IF NOT EXISTS target_companies_company_idx ON target_companies(company_id)`,

  // Chat sends are a sliver of interactions, but opening a thread (its sent claims) and
  // the daily send cap both filter on source = 'chat_send', which no interactions index
  // carries: each walked every interaction the account has, imports included.
  `CREATE INDEX IF NOT EXISTS interactions_user_chat_send_idx
     ON interactions(user_id, interaction_date) WHERE source = 'chat_send'`,

  // Sweeps that ran a full scan on every tick to find nothing once they had caught up:
  // the person-key backfill (every sync pass), the unattached capture-photo purge and the
  // idempotency-key purge (every drain). The partial ones are near-empty in steady state.
  `CREATE INDEX IF NOT EXISTS event_attendees_person_key_pending_idx
     ON event_attendees(id) WHERE person_key_kind IS NULL`,
  `CREATE INDEX IF NOT EXISTS capture_photos_unattached_created_idx
     ON capture_photos(created_at) WHERE note_batch_id IS NULL`,
  `CREATE INDEX IF NOT EXISTS api_idempotency_created_idx
     ON api_idempotency_keys(created_at)`,

  // Admin reads. The growth charts window every table by created_at across all accounts,
  // which the (user_id, created_at) indexes cannot serve; with user_id second these are
  // index-only scans of just the window. created_at never changes after insert, so they
  // cost an insert-time write and leave HOT updates alone. The chat-feedback page reads
  // only rated messages, newest first. page_views had no user_id index at all, which the
  // admin account-traffic panel, the data export and the account purge all filter on.
  `CREATE INDEX IF NOT EXISTS contacts_created_user_idx ON contacts(created_at, user_id)`,
  `CREATE INDEX IF NOT EXISTS interactions_created_user_idx
     ON interactions(created_at, user_id)`,
  `CREATE INDEX IF NOT EXISTS chat_messages_created_user_idx
     ON chat_messages(created_at, user_id)`,
  `CREATE INDEX IF NOT EXISTS chat_messages_feedback_created_idx
     ON chat_messages(created_at DESC) WHERE feedback IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS page_views_user_created_idx
     ON page_views(user_id, created_at) WHERE user_id IS NOT NULL`,

  // v171, the performance pass (PERFORMANCE_AUDIT.md). Measured on Postgres 16 at 100k
  // contacts / 300k interactions.
  //
  // Same-name duplicate detection (`findNameCollisions`, behind the badge on every /contacts
  // render) joins contacts to themselves on `lower(btrim(full_name))`. With nothing indexing
  // that expression the planner nested-looped over the primary key: 82 s at 10k contacts,
  // cancelled at 240 s at 100k. With this index: 49 ms and 458 ms. `trim(x)` is how Postgres
  // spells `btrim(x)`, so this matches the query's predicate exactly. Rewriting the query
  // instead does not hold: Postgres 16 inlined a GROUP BY rewrite back into the same loop.
  `CREATE INDEX IF NOT EXISTS contacts_user_name_norm_idx
     ON contacts(user_id, lower(trim(full_name)))`,
  // Every closeness-cohort read counts the user's unscored contacts first. Near-empty in
  // steady state; without it the count scanned the whole network (73 ms at 100k).
  `CREATE INDEX IF NOT EXISTS contacts_unscored_idx
     ON contacts(user_id) WHERE closeness_computed_at IS NULL`,
  // Per-contact reads over a user's history: the cohort's touch counts (GROUP BY contact_id
  // with type/direction/source filters), last touch per contact (DISTINCT ON contact_id
  // ORDER BY interaction_date DESC, id DESC) and newest-first timelines. The INCLUDEd
  // columns make the first two index-only: 1,169 -> 186 ms and 298 -> 74 ms at 100k.
  // `interactions_contact_idx` stays: it is the FK index for the contacts cascade.
  `CREATE INDEX IF NOT EXISTS interactions_user_contact_date_idx
     ON interactions(user_id, contact_id, interaction_date DESC, id DESC)
     INCLUDE (interaction_type, direction, source)`,
  // The contacts cascade into contact_career_moves had only (user_id, contact_id, ...) to
  // use, which the per-parent `WHERE contact_id = $1` cannot (see docs/performance.md).
  `CREATE INDEX IF NOT EXISTS contact_career_moves_contact_fk_idx
     ON contact_career_moves(contact_id)`,
  // The email arm of contact search (`contactSearchIdsCondition`): a prefix LIKE on the
  // lowered address. `text_pattern_ops` is what lets a b-tree answer LIKE 'x%' under a
  // non-C collation. Postgres 16, 100k contacts: 68 ms seq scan -> 0.06 ms.
  `CREATE INDEX IF NOT EXISTS contacts_user_email_prefix_idx
     ON contacts(user_id, lower(coalesce(email, '')) text_pattern_ops)`,
  // Related contacts (`listRelatedContacts`) prefilter every contact's text for a mention of
  // the source with a superset LIKE (see `mentionLikePatterns`). Written inline, that is a
  // full scan that detoasts every note and summary on every profile view and hover prefetch:
  // 11 s at 100k contacts on Postgres 16. These are the same expressions as IMMUTABLE
  // functions, so they can be indexed (`contacts_related_corpus_trgm` in applyScaleSchema,
  // and the partial index below), and the query's arms become index scans: 167 ms.
  ...RELATED_CORPUS_FUNCTIONS,
  `CREATE INDEX IF NOT EXISTS contacts_unusual_json_idx ON contacts(user_id)
     WHERE orbit_unusual_json_array(key_facts) OR orbit_unusual_json_array(shared_interests)`,
  // The dashboard's goal-aligned card (`getGoalAlignedContactIds`): the top few contacts by
  // stored goal relevance, in exactly the query's order, so it reads them instead of
  // sorting every scored contact. Partial, so contacts with no relevance cost nothing.
  // Postgres 16, 100k contacts: 60 ms -> 0.15 ms.
  `CREATE INDEX IF NOT EXISTS contacts_goal_relevance_idx
     ON contacts(user_id, ((closeness_breakdown->>'goalRelevance')::float8) DESC, updated_at DESC, id DESC)
     WHERE (closeness_breakdown->>'goalRelevance')::float8 > 0`,
];

/** Runs one SQL statement on whichever driver is active. */
export type StatementRunner = (statement: string) => Promise<unknown>;

/**
 * Runs a list of idempotent DDL statements, tolerating the "it was already there" failures
 * that `IF NOT EXISTS` cannot express (adding a constraint, mostly) while still surfacing
 * anything genuinely wrong instead of swallowing it.
 */
/** "It was already there" — the only failures an idempotent sweep may ignore. */
const BENIGN_DDL_FAILURE = /already exists|duplicate key|duplicate object/i;

export type SchemaFailure = { statement: string; message: string };

/**
 * Runs a list of idempotent DDL statements. With a `failed` collector every real failure
 * is recorded for the caller to act on (the build-time migration refuses to deploy on any);
 * without one it is logged, which is all a runtime cold start can do.
 */
/** A Postgres error carries a five-character SQLSTATE; transport and quota failures do not. */
export function isSqlError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code);
}

async function runStatements(
  run: StatementRunner,
  statements: string[],
  label: string,
  failed?: SchemaFailure[]
) {
  for (const statement of statements) {
    try {
      await run(statement);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (BENIGN_DDL_FAILURE.test(message)) continue;
      // No SQLSTATE means the database itself is unreachable (a Neon 402 quota, a fetch
      // failure), so no later statement can succeed either. Stop instead of pushing hundreds of
      // statements at a refusing DB on every cold start; the caller retries the whole pass.
      if (!isSqlError(err)) throw err;
      const head = statement.trim().split("\n")[0].slice(0, 140);
      if (failed) failed.push({ statement: head, message });
      else console.error(`[db] ${label} failed: ${head}\n`, message);
    }
  }
}

/**
 * The scale schema, applied identically to Neon and PGlite.
 *
 * The two pieces that cannot just live in `SCALE_DDL` are here: `pg_trgm` has to exist
 * before an index can use `gin_trgm_ops`, and the `contact_tags` uniqueness can only be
 * added once the duplicate pairs already in the table are gone.
 */
export async function applyScaleSchema(run: StatementRunner, failed?: SchemaFailure[]) {
  // The linkedin_slug DROP rewrites every contacts row under an exclusive lock, so it runs
  // only when the stored expression is not the declared one (or cannot be read — then the
  // old unconditional behaviour is the safe default).
  const stored = await storedLinkedinSlugExpression(run);
  const rewriteSlug = stored === undefined || linkedinSlugNeedsRewrite(stored);
  const storedSort = await storedLinkedinSlugExpression(run, "sort_key");
  const rewriteSort = storedSort === undefined || (storedSort !== null && !storedSort.includes("regexp_replace"));
  const statements = SCALE_DDL.filter(
    (s) => (rewriteSlug || s !== DROP_LINKEDIN_SLUG_STATEMENT) && (rewriteSort || s !== DROP_SORT_KEY_STATEMENT)
  );
  await runStatements(run, statements, "scale DDL", failed);

  // Fuzzy name matching. Available on Neon as an extension and bundled with PGlite (see
  // `ensureReady`), so local search finally behaves like production — unlike pgvector,
  // whose PGlite build ships only in a separate package pinned to a newer PGlite than
  // this project uses (see `migratePgvector`). If it is unavailable the index is skipped
  // and search still works through `search_tsv`; only typo tolerance is lost.
  try {
    await run(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
    // The predicates in searchCondition and the hybrid search arms compare
    // lower(column), so the index must be on the identical expression or the
    // planner ignores it. The old contacts_name_trgm on the raw columns was
    // never usable; drop it on the way through.
    await run(`DROP INDEX IF EXISTS contacts_name_trgm`);
    await run(
      `CREATE INDEX IF NOT EXISTS contacts_name_trgm
       ON contacts USING gin(lower(full_name) gin_trgm_ops, lower(coalesce(company, '')) gin_trgm_ops)`
    );
    globalForDb.orbitTrigram = true;
  } catch {
    globalForDb.orbitTrigram = false;
  }

  // The related-contacts mention prefilter (see RELATED_CORPUS_FUNCTIONS): LIKE '%name%' is
  // only index-backed through trigrams. Its own guard, so a failure here cannot switch off
  // trigram matching elsewhere; without it the query is still correct, just a full scan.
  if (globalForDb.orbitTrigram) {
    try {
      await run(
        `CREATE INDEX IF NOT EXISTS contacts_related_corpus_trgm ON contacts
         USING gin(orbit_related_corpus(ai_summary, notes, key_facts, shared_interests) gin_trgm_ops)`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (failed) failed.push({ statement: "CREATE INDEX contacts_related_corpus_trgm", message });
      else console.error("[db] contacts_related_corpus_trgm failed\n", message);
    }
  }

  // `contact_tags` has a surrogate primary key and no natural uniqueness, so a double write
  // could leave two rows for the same pair — `syncTags` deletes-then-inserts specifically to
  // work around that. Drop the existing duplicates before claiming the constraint, or the
  // CREATE fails and the workaround has to stay forever.
  try {
    await run(
      `DELETE FROM contact_tags a
       USING contact_tags b
       WHERE a.ctid > b.ctid
         AND a.contact_id = b.contact_id
         AND a.tag_id = b.tag_id`
    );
    await run(
      `CREATE UNIQUE INDEX IF NOT EXISTS contact_tags_pair_uidx
       ON contact_tags(contact_id, tag_id)`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/already exists/i.test(message)) {
      console.error("[db] contact_tags dedupe failed\n", message);
    }
  }
}

/**
 * Whether the recorded schema version already covers this build.
 *
 * One SELECT standing in for the whole DDL sweep. AT OR ABOVE counts as current: above is a
 * rollback — a newer deployment migrated the database and this older one is serving — and
 * re-running the older sweep inside a user request would only cost time and then (before
 * `recordSchemaVersion` learned GREATEST) write the lower number back. Anything unexpected
 * (no table yet, a fresh database, a permissions problem) answers "no" and the caller does
 * the full pass — being wrong here costs a slow boot, never a wrong schema.
 */
export async function schemaIsCurrent(run: StatementRunner): Promise<boolean> {
  try {
    await run(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         id integer PRIMARY KEY DEFAULT 1,
         version integer NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now(),
         fingerprint text,
         CONSTRAINT schema_migrations_single_row CHECK (id = 1)
       )`
    );
    const result = await run(`SELECT version, fingerprint FROM schema_migrations WHERE id = 1`);
    const row = rowsOf<{ version: number | string; fingerprint: string | null }>(result)[0];
    return isSchemaCurrent(row ? { version: Number(row.version), fingerprint: row.fingerprint ?? null } : null);
  } catch {
    return false;
  }
}

/**
 * A hash of every statement in `DDL`, `SCALE_DDL` and `alters` (which spreads
 * `ADMIN_V2_STATEMENTS`), whitespace-collapsed. Recorded beside SCHEMA_VERSION: two
 * branches that both shipped the same number with different statements disagree here, so
 * the second one's statements run instead of being skipped by a matching integer.
 *
 * DDL embedded in code (`migratePgvector`, `ensureColumn` calls) is not hashed; changing
 * that still needs a version bump, as today.
 */
let fingerprintMemo: string | undefined;
export function schemaFingerprint(): string {
  if (!fingerprintMemo) {
    const statements = [DDL, ...SCALE_DDL, ...alters]
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    fingerprintMemo = sha256Hex(statements.join("\n"));
  }
  return fingerprintMemo;
}

/** The decision `schemaIsCurrent` makes from the recorded row. Pure. */
export function isSchemaCurrent(recorded: { version: number; fingerprint: string | null } | null): boolean {
  if (!recorded || !Number.isFinite(recorded.version)) return false;
  // A newer build migrated this database and an older one is serving (a rollback): never
  // re-sweep with older DDL — the never-downgrade rule.
  if (recorded.version > SCHEMA_VERSION) return true;
  if (recorded.version < SCHEMA_VERSION) return false;
  return recorded.fingerprint === schemaFingerprint();
}

/**
 * `schemaIsCurrent` + `detectExtensions` in a single statement, for the path every cold
 * start takes. On neon-http each statement is its own HTTPS request, and the slow way is
 * three in sequence (CREATE TABLE IF NOT EXISTS, the version read, the extension read)
 * ahead of the first query a visitor is waiting on.
 *
 * Only ever answers "yes, current — and here are the extensions". Anything else (the
 * table is missing, no row, a version behind, a read error) returns false and the caller
 * falls through to the original slow path, which is what creates the table and migrates.
 * So a wrong answer here can cost a round trip, never a skipped migration.
 */
async function schemaIsCurrentFast(run: StatementRunner): Promise<boolean> {
  try {
    const result = await run(
      `SELECT m.version,
              m.fingerprint,
              EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS has_vector,
              EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') AS has_trigram
         FROM schema_migrations m
        WHERE m.id = 1`
    );
    const row = rowsOf<{
      version: number | string;
      fingerprint: string | null;
      has_vector: boolean;
      has_trigram: boolean;
    }>(result)[0];
    if (!row) return false;
    if (!isSchemaCurrent({ version: Number(row.version), fingerprint: row.fingerprint ?? null })) {
      return false;
    }
    globalForDb.orbitPgvector = Boolean(row.has_vector);
    globalForDb.orbitTrigram = Boolean(row.has_trigram);
    return true;
  } catch {
    return false;
  }
}

/**
 * Establishes which optional extensions this database actually has.
 *
 * `isPgvectorAvailable()` reads module state that the migration path normally sets as a
 * side effect. A boot that skips the migration still has to know, or every search silently
 * takes the in-JS cosine fallback.
 */
async function detectExtensions(run: StatementRunner) {
  try {
    const result = await run(
      `SELECT extname FROM pg_extension WHERE extname IN ('vector', 'pg_trgm')`
    );
    const names = new Set(
      rowsOf<{ extname: string }>(result).map((r) => r.extname)
    );
    globalForDb.orbitPgvector = names.has("vector");
    globalForDb.orbitTrigram = names.has("pg_trgm");
  } catch {
    globalForDb.orbitPgvector = false;
    globalForDb.orbitTrigram = false;
  }
}

export async function recordSchemaVersion(run: StatementRunner) {
  try {
    // Databases stamped before the fingerprint existed lack the column. Idempotent.
    await run(`ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS fingerprint text`);
    // Never downgrades: a rollback that sweeps must not overwrite a newer build's stamp.
    // The fingerprint is hex, so inlining it is safe.
    await run(
      `INSERT INTO schema_migrations (id, version, applied_at, fingerprint)
       VALUES (1, ${SCHEMA_VERSION}, now(), '${schemaFingerprint()}')
       ON CONFLICT (id) DO UPDATE
         SET version = EXCLUDED.version,
             applied_at = EXCLUDED.applied_at,
             fingerprint = EXCLUDED.fingerprint
         WHERE schema_migrations.version <= EXCLUDED.version`
    );
  } catch (err) {
    // A boot that cannot record its version just re-runs the idempotent sweep next time.
    console.error("[db] could not record schema version\n", err);
  }
}

async function columnExists(client: PGlite, table: string, column: string) {
  const result = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = $1
         AND column_name = $2
     ) AS exists`,
    [table, column]
  );
  return Boolean(result.rows[0]?.exists);
}

async function ensureColumn(
  client: PGlite,
  table: string,
  column: string,
  definition: string
) {
  if (await columnExists(client, table, column)) return;
  await client.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
}

async function migratePglite(client: PGlite): Promise<SchemaFailure[]> {
  const failed: SchemaFailure[] = [];
  await applySchema((statement) => client.query(statement), failed);

  // Older local DBs used an OpenAI key column name
  if (await columnExists(client, "user_settings", "openai_api_key_encrypted")) {
    if (!(await columnExists(client, "user_settings", "gemini_api_key_encrypted"))) {
      await client.exec(
        `ALTER TABLE user_settings RENAME COLUMN openai_api_key_encrypted TO gemini_api_key_encrypted`
      );
    }
  }

  // Columns added after the first local DB was created
  await ensureColumn(client, "user_settings", "onboarding_completed_at", "timestamptz");
  await ensureColumn(client, "user_settings", "onboarding_step", "text");
  await ensureColumn(client, "user_settings", "ai_provider", "text DEFAULT 'gemini'");
  await ensureColumn(client, "user_settings", "openai_api_key_encrypted", "text");
  await ensureColumn(client, "user_settings", "anthropic_api_key_encrypted", "text");
  // v48 (event platform). Both also appear in `alters` above; `smoke-schema-ddl` requires them in BOTH places,
  // because a local database created before either existed only ever sees this list.
  await ensureColumn(client, "user_settings", "schools", "jsonb DEFAULT '[]'::jsonb");
  await ensureColumn(client, "events", "kind", "text");
  await ensureColumn(client, "contacts", "preferred_name", "text");
  await ensureColumn(client, "contacts", "website", "text");
  await ensureColumn(client, "interactions", "external_id", "text");
  await ensureColumn(client, "interactions", "direction", "text");
  await ensureColumn(client, "contacts", "constellation_pin", "text");
  await ensureColumn(client, "user_settings", "sender_bio", "text");
  await ensureColumn(client, "user_settings", "career_profile", "jsonb");
  await ensureColumn(client, "reminders", "calendar_event_key", "text");
  await ensureColumn(client, "meeting_sessions", "calendar_event_key", "text");
  await ensureColumn(client, "meeting_sessions", "calendar_series_id", "text");
  await ensureColumn(client, "calendar_events", "agenda", "text");
  await ensureColumn(client, "user_settings", "signup_attribution_source", "text");
  await ensureColumn(client, "user_settings", "signup_session_id", "text");
  await ensureColumn(client, "user_settings", "account_kind", "text");
  await ensureColumn(client, "user_settings", "ai_key_added_at", "timestamptz");
  await ensureColumn(client, "user_settings", "invite_id", "uuid");
  await ensureColumn(client, "user_settings", "interest_signup_id", "uuid");
  await ensureColumn(client, "reminders", "completed_at", "timestamptz");
  await ensureColumn(client, "extension_usage", "first_seen_at", "timestamptz");
  await ensureColumn(client, "extension_usage", "version", "text");
  await ensureColumn(client, "interest_list_signups", "join_session_id", "text");
  await ensureColumn(client, "interest_list_signups", "user_id", "text");
  await ensureColumn(client, "interest_list_signups", "converted_at", "timestamptz");
  await ensureColumn(client, "chat_messages", "answer_outcome", "text");
  await ensureColumn(client, "chat_messages", "follow_ups", "jsonb DEFAULT '[]'");
  await ensureColumn(client, "user_settings", "chat_auto_apply", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "user_settings", "email_activity_sync", "integer NOT NULL DEFAULT 0");
  await ensureColumn(
    client,
    "interactions",
    "same_day_order",
    "integer NOT NULL DEFAULT 0"
  );
  await ensureColumn(
    client,
    "user_settings",
    "onboarding_completed_at",
    "timestamptz"
  );
  await ensureColumn(client, "contacts", "met_context", "text");
  await ensureColumn(client, "contacts", "date_met", "timestamptz");
  await ensureColumn(
    client,
    "contacts",
    "company_id",
    "uuid REFERENCES companies(id) ON DELETE SET NULL"
  );
  await ensureColumn(client, "imports", "error_message", "text");
  await ensureColumn(client, "imports", "stats", "jsonb DEFAULT '{}'");
  await ensureColumn(
    client,
    "imports",
    "updated_at",
    "timestamptz NOT NULL DEFAULT now()"
  );
  await ensureColumn(client, "imports", "total_rows", "integer");
  await ensureColumn(client, "user_settings", "apollo_api_key_encrypted", "text");
  await ensureColumn(client, "user_settings", "bright_data_api_key_encrypted", "text");
  await ensureColumn(client, "user_settings", "bright_data_zone", "text");
  await ensureColumn(client, "user_settings", "resend_api_key_encrypted", "text");
  await ensureColumn(client, "user_settings", "twilio_account_sid_encrypted", "text");
  await ensureColumn(client, "user_settings", "twilio_auth_token_encrypted", "text");
  await ensureColumn(client, "user_settings", "twilio_from_number", "text");
  await ensureColumn(client, "user_settings", "theme", "text");
  await ensureColumn(client, "user_settings", "yc_mode_enabled", "boolean DEFAULT false");
  await ensureColumn(client, "user_settings", "estimated_monthly_churn_pct", "real");
  // Deliberately not backfilled from `committed_at` — see the column's comment in schema.ts.
  await ensureColumn(client, "fundraising_investors", "received_at", "timestamptz");
  await ensureColumn(
    client,
    "user_settings",
    "desktop_notified_ids",
    "jsonb DEFAULT '[]'"
  );
  await ensureColumn(client, "user_settings", "desktop_notifications_enabled", "boolean");
  await ensureColumn(client, "contacts", "school", "text");
  await ensureColumn(client, "contacts", "profile_image_url", "text");
  await ensureColumn(client, "contacts", "profile_image_checked_at", "timestamp");
  await ensureColumn(client, "contacts", "profile_image_source", "text");
  await ensureColumn(
    client,
    "user_settings",
    "social_links",
    "jsonb DEFAULT '{}'"
  );
  await ensureColumn(
    client,
    "reminders",
    "list_id",
    "uuid REFERENCES reminder_lists(id) ON DELETE SET NULL"
  );
  await ensureColumn(
    client,
    "reminders",
    "action_kind",
    "text NOT NULL DEFAULT 'task'"
  );
  await ensureColumn(client, "outreach_campaigns", "reply_cta", "text");
  await ensureColumn(
    client,
    "outreach_campaigns",
    "sequence_steps",
    "jsonb DEFAULT '[]'"
  );
  await ensureColumn(client, "outreach_campaigns", "last_search_source", "text");
  await ensureColumn(client, "outreach_campaigns", "background_job", "jsonb");
  await ensureColumn(
    client,
    "outreach_messages",
    "step_index",
    "integer NOT NULL DEFAULT 0"
  );
  await ensureColumn(client, "outreach_messages", "parent_message_id", "uuid");
  await ensureColumn(client, "outreach_messages", "scheduled_for", "timestamptz");
  await ensureColumn(client, "outreach_messages", "outcome", "text");
  await ensureColumn(client, "outreach_messages", "outcome_notes", "text");
  await ensureColumn(client, "outreach_messages", "replied_at", "timestamptz");
  await ensureColumn(client, "user_settings", "wizard_offered_at", "timestamptz");
  await ensureColumn(client, "user_settings", "wizard_step", "text");
  await ensureColumn(client, "user_settings", "wizard_completed_at", "timestamptz");
  await ensureColumn(client, "user_settings", "onboarding_path", "text");
  await ensureColumn(client, "user_settings", "tour_started_at", "timestamptz");
  await ensureColumn(client, "user_settings", "tour_stop", "text");
  await ensureColumn(client, "user_settings", "tour_exited_at", "timestamptz");
  await ensureColumn(client, "user_settings", "tour_completed_at", "timestamptz");
  await ensureColumn(client, "user_settings", "linkedin_export_requested_at", "timestamptz");
  await ensureColumn(client, "user_settings", "linkedin_reminder_shown_at", "timestamptz");
  await ensureColumn(client, "user_settings", "credits_intro_shown_at", "timestamptz");
  await ensureColumn(client, "user_settings", "cloud_notes_auto_extract", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "user_settings", "email", "text");
  await ensureColumn(client, "user_settings", "calendar_feed_token", "text");
  await ensureColumn(client, "user_settings", "inbound_log_token", "text");
  await ensureColumn(client, "user_settings", "inbound_log_token_created_at", "timestamptz");
  await ensureColumn(client, "user_settings", "inbound_log_last_received_at", "timestamptz");
  await ensureColumn(client, "user_settings", "stealth_cleared_at", "timestamptz");
  await ensureColumn(
    client,
    "user_settings",
    "calendar_feed_token_created_at",
    "timestamptz"
  );
  await ensureColumn(
    client,
    "user_settings",
    "calendar_feed_last_fetched_at",
    "timestamptz"
  );
  await ensureColumn(client, "contacts", "stated_closeness", "integer");
  await ensureColumn(
    client,
    "user_settings",
    "recruiter_sharing",
    "integer NOT NULL DEFAULT 0"
  );
  await ensureColumn(client, "user_settings", "terms_accepted_at", "timestamptz");
  await ensureColumn(client, "user_settings", "terms_version", "text");
  await ensureColumn(client, "user_settings", "timeline_backfill_enabled", "integer NOT NULL DEFAULT 1");
  await ensureColumn(client, "user_settings", "timeline_backfill_forced_on", "integer NOT NULL DEFAULT 1");
  await ensureColumn(
    client,
    "user_recruiter_links",
    "shared_to_pool",
    "integer NOT NULL DEFAULT 1"
  );
  await ensureColumn(client, "user_recruiter_links", "ai_summary", "text");
  await ensureColumn(
    client,
    "user_recruiter_links",
    "companies_mentioned",
    "jsonb DEFAULT '[]'"
  );
  await ensureColumn(
    client,
    "user_recruiter_links",
    "roles_discussed",
    "jsonb DEFAULT '[]'"
  );
  await ensureColumn(client, "user_recruiter_links", "first_email_at", "timestamptz");
  await ensureColumn(client, "user_recruiter_links", "last_email_at", "timestamptz");
  await ensureColumn(
    client,
    "user_recruiter_links",
    "email_count",
    "integer NOT NULL DEFAULT 0"
  );
  await ensureColumn(client, "user_recruiter_links", "gmail_thread_id", "text");

  try {
    await client.exec(
      `CREATE INDEX IF NOT EXISTS reminders_list_idx ON reminders(user_id, list_id)`
    );
  } catch {
    // Index may already exist
  }

  try {
    await client.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS user_settings_calendar_feed_token_uidx
       ON user_settings(calendar_feed_token)
       WHERE calendar_feed_token IS NOT NULL`
    );
  } catch {
    // Index may already exist
  }

  try {
    await client.exec(
      `CREATE INDEX IF NOT EXISTS outreach_messages_outcome_idx ON outreach_messages(outcome)`
    );
    await client.exec(
      `CREATE INDEX IF NOT EXISTS outreach_messages_scheduled_idx ON outreach_messages(scheduled_for)`
    );
  } catch {
    // Index may already exist
  }

  try {
    await client.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS interactions_user_external_uidx
       ON interactions(user_id, external_id)
       WHERE external_id IS NOT NULL`
    );
  } catch {
    // Existing duplicate external_ids — app-level dedupe still applies
  }

  try {
    await client.exec(
      `CREATE INDEX IF NOT EXISTS interactions_user_type_idx
       ON interactions(user_id, interaction_type)`
    );
    await client.exec(
      `CREATE INDEX IF NOT EXISTS interactions_user_contact_type_date_idx
       ON interactions(user_id, contact_id, interaction_type, interaction_date)`
    );
  } catch {
    // Index may already exist
  }

  // Billing columns. The paywall shipped these in the CREATE TABLE above and in a one-off
  // script, but `CREATE TABLE IF NOT EXISTS` never adds a column to a database that already
  // has the table — so a local .data/pglite predating the paywall stays broken until these
  // run. Cheap and idempotent; keep them rather than relying on the script being remembered.
  await ensureColumn(client, "user_settings", "comped_plan", "text");
  await ensureColumn(client, "user_settings", "lifetime_purchased_at", "timestamptz");
  await ensureColumn(client, "user_settings", "stripe_customer_id", "text");
  await ensureColumn(client, "user_settings", "subscription_plan", "text");
  await ensureColumn(client, "user_settings", "subscription_status", "text");
  await ensureColumn(client, "user_settings", "subscription_period_end", "timestamptz");
  await ensureColumn(client, "user_settings", "subscription_monthly_cents", "integer");
  await ensureColumn(client, "user_settings", "subscription_interval", "text");
  await ensureColumn(client, "user_settings", "comped_note", "text");
  await ensureColumn(client, "user_settings", "comped_at", "timestamptz");
  await ensureColumn(client, "user_settings", "comped_by", "text");
  await ensureColumn(client, "user_settings", "last_active_at", "timestamptz");
  // v61: the pending Lifetime checkout the AI gate verifies with Stripe before refusing.
  await ensureColumn(client, "user_settings", "lifetime_checkout_session_id", "text");
  await ensureColumn(client, "user_settings", "lifetime_checkout_started_at", "timestamptz");

  // Clerk identity mirror. Columns rather than a new table, so they ride along on every
  // query that already reads `user_settings` — the admin roster gets a display name and an
  // avatar for zero extra round trips.
  await ensureColumn(client, "user_settings", "first_name", "text");
  await ensureColumn(client, "user_settings", "last_name", "text");
  await ensureColumn(client, "user_settings", "profile_image_url", "text");

  // Acquisition attribution. Columns rather than a table for the same reason as the
  // identity mirror: they ride along on every query that already reads `user_settings`.
  await ensureColumn(client, "user_settings", "signup_referrer", "text");
  await ensureColumn(client, "user_settings", "signup_utm_source", "text");
  await ensureColumn(client, "user_settings", "signup_utm_medium", "text");
  await ensureColumn(client, "user_settings", "signup_utm_campaign", "text");
  await ensureColumn(client, "user_settings", "signup_landing_path", "text");
  await ensureColumn(client, "user_settings", "signup_attributed_at", "timestamptz");

  // Embedding staleness: imports flag contacts here instead of embedding inline, and a
  // separate backfill drains them. The dedupe is safe to re-run — it only ever deletes rows
  // that lose the (user_id, contact_id, source_type, source_id) tiebreak, and once the
  // unique index exists no more duplicates can be created for it to find.
  //
  // The key includes `source_id` because that is the real uniqueness contract:
  // `upsertContactEmbedding` (src/lib/search.ts) keys its existence check on all four
  // columns, and calendar-sync writes one `"meeting"` row per meeting with a distinct
  // `source_id`. A three-column key would both delete every meeting embedding but the
  // newest and make every subsequent meeting write raise a unique violation that
  // `upsertContactEmbedding`'s catch swallows. `source_id` is nullable and Postgres
  // indexes NULLs as distinct by default, so rows with a null `source_id` are simply
  // unconstrained — which matches the writer, since `upsertContactEmbedding` skips its
  // existence check entirely when no `source_id` is supplied.
  await ensureColumn(client, "contacts", "embedding_stale_at", "timestamptz");
  await ensureColumn(client, "contacts", "work_history_due_at", "timestamptz");
  await ensureColumn(client, "contacts", "work_history_misses", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "contacts", "work_history_miss_slug", "text");
  await ensureColumn(client, "contacts", "work_history_jev_skipped_at", "timestamptz");
  await ensureColumn(client, "usage_events", "web_searches", "integer");
  await ensureColumn(client, "user_settings", "work_history_auto_enabled", "integer NOT NULL DEFAULT 1");
  await ensureColumn(client, "user_settings", "email_intel_enabled", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "user_settings", "email_intel_cursor_at", "timestamptz");
  await ensureColumn(client, "user_settings", "email_intel_next_at", "timestamptz");
  await ensureColumn(client, "user_settings", "linkedin_refresh_interval_days", "integer");
  await ensureColumn(client, "user_settings", "relationship_engine_enabled", "integer NOT NULL DEFAULT 1");
  await ensureColumn(client, "user_settings", "chat_self_names", "jsonb NOT NULL DEFAULT '[]'");
  await ensureColumn(client, "action_items", "owed_by", "text");

  try {
    await client.exec(
      `CREATE INDEX IF NOT EXISTS contacts_embedding_stale_idx
       ON contacts(user_id) WHERE embedding_stale_at IS NOT NULL`
    );
  } catch {
    // Index may already exist
  }

  try {
    await client.exec(`
      DELETE FROM contact_embeddings a
      USING contact_embeddings b
      WHERE a.user_id = b.user_id
        AND a.contact_id = b.contact_id
        AND a.source_type = b.source_type
        AND a.source_id = b.source_id
        AND (a.created_at < b.created_at OR (a.created_at = b.created_at AND a.id < b.id))
    `);
  } catch {
    // Nothing to dedupe
  }

  // An earlier revision of this migration created the same-named index on only three
  // columns. Drop it by name before creating the correct one, or a database that already
  // migrated keeps the over-strict key forever. Both statements are no-ops once the
  // four-column index is in place.
  try {
    await client.exec(`DROP INDEX IF EXISTS embeddings_user_contact_source_uidx`);
  } catch {
    // Index may not exist
  }

  try {
    await client.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS embeddings_user_contact_source_id_uidx
       ON contact_embeddings(user_id, contact_id, source_type, source_id)`
    );
  } catch {
    // Index may already exist
  }

  // `query` rather than `exec`: it returns `{ rows }`, which `rowsOf` understands, so the
  // schema-version SELECT reads the same on both drivers. Every statement here is a single
  // command, which is what `query` requires.
  await applyScaleSchema((statement) => client.query(statement), failed);

  // Admin console v2: operator suspension, plus the indexes the cross-user roster/trend
  // queries need. Same reasoning as the block above — the DDL template only helps a
  // database that does not have `user_settings` yet.
  await ensureColumn(client, "user_settings", "suspended_at", "timestamptz");
  await ensureColumn(client, "user_settings", "suspended_reason", "text");
  await ensureColumn(client, "user_settings", "suspended_by", "text");

  // Same reasoning: a local database built by the version that first added
  // `interest_list_signups` has the table but neither of these columns.
  await ensureColumn(client, "interest_list_signups", "welcome_planet", "text");
  await ensureColumn(client, "interest_list_signups", "follow_up_sent_at", "timestamptz");

  // And the same for the feedback triage columns: a local database built before the
  // feedback console existed has the table but none of them.
  await ensureColumn(client, "feedback", "area", "text");
  await ensureColumn(client, "feedback", "category", "text");
  await ensureColumn(client, "feedback", "status", "text NOT NULL DEFAULT 'new'");
  await ensureColumn(client, "feedback", "status_changed_at", "timestamptz");
  await ensureColumn(client, "feedback", "status_changed_by", "text");
  await ensureColumn(client, "feedback", "resolution_note", "text");
  await ensureColumn(client, "feedback", "triage", "jsonb");
  await ensureColumn(client, "feedback", "thanks_credits", "integer");
  await ensureColumn(client, "feedback", "user_read_at", "timestamptz");
  await ensureColumn(client, "feedback", "operator_read_at", "timestamptz");
  await ensureColumn(client, "feedback", "thanks_seen_at", "timestamptz");
  await ensureColumn(client, "feedback", "user_typing_at", "timestamptz");
  await ensureColumn(client, "feedback_screenshots", "message_id", "uuid");
  await ensureColumn(client, "feedback", "operator_typing_at", "timestamptz");
  await ensureColumn(client, "feedback", "subject", "text");
  await ensureColumn(client, "feedback_messages", "credits", "integer");
  // v51: the phone scan handoff appends to a capture job; the job keeps its photos' ids.
  await ensureColumn(client, "capture_handoffs", "capture_job_id", "uuid");
  await ensureColumn(client, "capture_jobs", "photo_ids", "jsonb NOT NULL DEFAULT '[]'::jsonb");
  // v76: the outbox claim is an identity with its own lease, not an overloaded schedule.
  await ensureColumn(client, "connector_outbox", "claimed_by", "uuid");
  await ensureColumn(client, "connector_outbox", "claimed_until", "timestamptz");

  // v89: Deepgram diarization label on a local database built before it existed.
  await ensureColumn(client, "meeting_transcript_segments", "speaker", "text");

  // v95: the audio a meeting did NOT spend on Deepgram, and the opaque identifier that
  // replaced the raw user id in a dictation's Deepgram usage tag. Same reasoning as every
  // block above — the DDL template only helps a database that does not have these tables yet.
  await ensureColumn(client, "meeting_sessions", "off_deepgram_ms", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "user_settings", "speech_tag_id", "text");

  // v133: Radar's per-account schedule. Same reasoning as every block above.
  await ensureColumn(client, "user_settings", "radar_next_at", "timestamptz");
  await ensureColumn(client, "user_settings", "radar_lease_until", "timestamptz");
  await ensureColumn(client, "user_settings", "radar_last_run_at", "timestamptz");
  await ensureColumn(client, "user_settings", "radar_paused", "integer NOT NULL DEFAULT 0");

  // v135: the Radar flagship. Recommendations and contacts gain columns on databases the
  // v133 template already built, and the account gains its model, autopilot and digest state.
  await ensureColumn(client, "user_settings", "radar_model", "jsonb");
  await ensureColumn(client, "user_settings", "radar_autopilot", "jsonb NOT NULL DEFAULT '{}'");
  await ensureColumn(client, "user_settings", "radar_capture_linkedin_activity", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "user_settings", "radar_digest_enabled", "integer NOT NULL DEFAULT 1");
  await ensureColumn(client, "user_settings", "radar_digest_tz", "text");
  await ensureColumn(client, "user_settings", "radar_digest_last_week", "text");
  await ensureColumn(client, "user_settings", "radar_digest_unsub_token_hash", "text");
  await ensureColumn(client, "contacts", "bluesky_handle", "text");
  await ensureColumn(client, "contacts", "mastodon_acct", "text");
  await ensureColumn(client, "contacts", "name_guess", "jsonb");
  await ensureColumn(client, "contacts", "name_pronunciation", "jsonb");
  await ensureColumn(client, "contacts", "field_sources", "jsonb");
  await ensureColumn(client, "meeting_sessions", "user_notes", "text");
  // v187: standard tracking — web vitals, last-touch attribution, Resend engagement.
  await ensureColumn(client, "page_views", "lcp_ms", "integer");
  await ensureColumn(client, "page_views", "inp_ms", "integer");
  await ensureColumn(client, "page_views", "cls_milli", "integer");
  await ensureColumn(client, "user_settings", "last_touch_source", "text");
  await ensureColumn(client, "user_settings", "last_touch_medium", "text");
  await ensureColumn(client, "user_settings", "last_touch_campaign", "text");
  await ensureColumn(client, "user_settings", "last_touch_landing_path", "text");
  await ensureColumn(client, "user_settings", "last_touch_at", "timestamptz");
  await ensureColumn(client, "outreach_messages", "delivered_at", "timestamptz");
  await ensureColumn(client, "outreach_messages", "opened_at", "timestamptz");
  await ensureColumn(client, "outreach_messages", "clicked_at", "timestamptz");
  // v245: a sequence's follow-ups reply in the first email's thread.
  await ensureColumn(client, "outreach_messages", "rfc_message_id", "text");
  await ensureColumn(client, "outreach_messages", "provider_thread_id", "text");
  // v248: learning the edits a user keeps making (draft_edits is in the DDL above).
  await ensureColumn(client, "outreach_messages", "ai_body", "text");
  await ensureColumn(client, "user_settings", "writing_edit_lessons", "text");
  await ensureColumn(client, "user_settings", "writing_edit_lessons_updated_at", "timestamptz");
  // v265: telling the person's own words from Orbit's drafts (draft_fingerprints is in the DDL above).
  await ensureColumn(client, "interactions", "own_words", "boolean");
  await ensureColumn(client, "email_sends", "own_words", "boolean");
  await ensureColumn(client, "user_settings", "own_words_since", "timestamptz");
  await ensureColumn(client, "user_settings", "writing_style_profile_auto", "boolean NOT NULL DEFAULT false");
  await ensureColumn(client, "recommendations", "base_score", "integer");
  await ensureColumn(client, "recommendations", "ai_delta", "integer");
  await ensureColumn(client, "recommendations", "ai_angle", "text");
  await ensureColumn(client, "recommendations", "draft", "jsonb");
  await ensureColumn(client, "recommendations", "first_seen_at", "timestamptz");
  await ensureColumn(client, "recommendations", "last_seen_at", "timestamptz");
  await ensureColumn(client, "recommendations", "seen_count", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "recommendations", "acted_at", "timestamptz");
  await ensureColumn(client, "recommendations", "outcome_at", "timestamptz");
  // v136: what autopilot scheduled for a card.
  await ensureColumn(client, "recommendations", "autopilot", "jsonb");
  // v146 (first claimed 140): direct email — signature and default sending mailbox. Same reasoning as every block above.
  await ensureColumn(client, "user_settings", "email_signature_text", "text");
  await ensureColumn(client, "user_settings", "email_signature_html", "text");
  await ensureColumn(client, "user_settings", "default_send_provider", "text");
  // v244: the writing style profile learned from sent mail.
  await ensureColumn(client, "user_settings", "writing_style_profile", "text");
  await ensureColumn(client, "user_settings", "writing_style_profile_updated_at", "timestamptz");
  // v182: which model made a stored vector.
  await ensureColumn(client, "contact_embeddings", "embedding_model", "text");
  await ensureColumn(client, "memory_chunks", "embedding_model", "text");
  // v251: Radar v2 opportunity engine.
  await ensureColumn(client, "user_settings", "radar_steering", "jsonb NOT NULL DEFAULT '{}'::jsonb");
  await ensureColumn(client, "recommendations", "secondary_contact_id", "uuid");
  await ensureColumn(client, "recommendations", "play_type", "text");
  await ensureColumn(client, "recommendations", "play_state", "jsonb");
  await ensureColumn(client, "recommendations", "pinned_until", "timestamptz");
  await ensureColumn(client, "radar_opportunities", "base_score", "integer");
  await ensureColumn(client, "radar_opportunities", "ai_delta", "integer");
  await ensureColumn(client, "radar_opportunities", "bucket", "text");
  await ensureColumn(client, "radar_opportunities", "play_type", "text");
  await ensureColumn(client, "radar_opportunities", "ai_note", "jsonb");
  await ensureColumn(client, "radar_opportunities", "draft", "jsonb");
  await ensureColumn(client, "radar_opportunities", "inputs_hash", "text");
  await ensureColumn(client, "radar_opportunities", "first_seen_at", "timestamptz");
  await ensureColumn(client, "radar_opportunities", "last_seen_at", "timestamptz");
  await ensureColumn(client, "radar_opportunities", "seen_count", "integer NOT NULL DEFAULT 0");
  await ensureColumn(client, "radar_opportunities", "acted_at", "timestamptz");
  await ensureColumn(client, "radar_opportunities", "outcome_at", "timestamptz");
  // v257: Radar v3 dirty triggers, relationship digest needs/offers, and async analyst dossier hash.
  await ensureColumn(client, "user_settings", "radar_dirty_at", "timestamptz");
  await ensureColumn(client, "user_settings", "radar_dirty_contact_ids", "jsonb NOT NULL DEFAULT '[]'::jsonb");
  await ensureColumn(client, "relationship_digests", "needs", "jsonb NOT NULL DEFAULT '[]'::jsonb");
  await ensureColumn(client, "relationship_digests", "offers", "jsonb NOT NULL DEFAULT '[]'::jsonb");
  await ensureColumn(client, "recommendations", "dossier_hash", "text");

  // Schema v17 note-processing provenance columns (interactions/reminders note_batch_id
  // and friends), and admin console v2's own indexes, are covered by the shared `alters`
  // list above via `applySchema` — not here. `ADMIN_V2_STATEMENTS` is spread into that
  // list, so running it again here would just repeat it.
  return failed;
}

/**
 * Shared by both engines so the two migration paths cannot drift.
 *
 * `imports` had no `user_id` index at all, which made the admin roster fan-out a sequential
 * scan; the rest are `(user_id, created_at)` composites for the time-bucketed trend queries.
 * The `usage_events` one is partial — failures are a small fraction of the table, and the
 * error-triage screen only ever reads that slice.
 */
const ADMIN_V2_STATEMENTS = [
  `CREATE INDEX IF NOT EXISTS admin_audit_log_action_idx ON admin_audit_log(action, created_at)`,
  `CREATE INDEX IF NOT EXISTS imports_user_created_idx ON imports(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS imports_status_updated_idx ON imports(status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS contacts_user_created_idx ON contacts(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS interactions_user_created_idx ON interactions(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS chat_messages_user_created_idx ON chat_messages(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS user_settings_created_idx ON user_settings(created_at)`,
  `CREATE INDEX IF NOT EXISTS user_settings_email_idx ON user_settings(email)`,
  `CREATE INDEX IF NOT EXISTS user_settings_last_active_idx ON user_settings(last_active_at)`,
  `CREATE INDEX IF NOT EXISTS usage_events_failures_idx ON usage_events(user_id, created_at) WHERE success = 0`,
  `CREATE INDEX IF NOT EXISTS plan_upgrade_events_claim_idx ON plan_upgrade_events(user_id, claimed_at, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS plan_upgrade_events_pending_uidx ON plan_upgrade_events(user_id, plan) WHERE claimed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS admin_provider_snapshots_expires_idx ON admin_provider_snapshots(expires_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS reminders_user_item_hash_uidx ON reminders(user_id, item_hash)`,
  `CREATE INDEX IF NOT EXISTS reminders_note_batch_idx ON reminders(note_batch_id)`,
  `CREATE INDEX IF NOT EXISTS interactions_note_batch_idx ON interactions(note_batch_id)`,
  // v187: the rest of the activity union's `(user_id, created_at)` scans
  // (`intentionalActionsSince`; interactions and chat_messages have theirs above), and the
  // `created_at` the retention prune deletes by (`analytics-retention.ts`).
  `CREATE INDEX IF NOT EXISTS reminders_user_created_idx ON reminders(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS capture_jobs_user_created_idx ON capture_jobs(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS product_events_created_idx ON product_events(created_at)`,
  `CREATE INDEX IF NOT EXISTS gate_events_created_idx ON gate_events(created_at)`,
];

/**
 * Normalizes a `db.execute()` result into a plain array.
 *
 * `drizzle-orm/neon-http` returns the rows directly; `drizzle-orm/pglite` wraps them in
 * `{ rows }`. Every raw-SQL caller has to handle both, so this is the one place that does.
 */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] } | null)?.rows ?? []);
}

/** Postgres unique_violation, as either driver (PGlite, Neon) surfaces it, cause included. */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export function isPgvectorAvailable() {
  return Boolean(globalForDb.orbitPgvector);
}

export function isTrigramAvailable() {
  return Boolean(globalForDb.orbitTrigram);
}

/**
 * The raw Neon client, or null on the PGlite path.
 *
 * Only for callers that genuinely need to bypass Drizzle — the pgvector backfill writes a
 * `::vector` literal, which has no Drizzle column to write through because
 * `embedding_vector` is created at runtime and is not in `schema.ts`.
 */
export function neonClient() {
  return globalForDb.orbitNeonSql ?? null;
}

/**
 * Copies JSONB embeddings into the pgvector column for rows written before it existed.
 *
 * Deliberately NOT on the boot path any more. Normally one round trip per run (a single
 * batched `UPDATE ... FROM (VALUES ...)`) rather than one per row, so it can be called more
 * aggressively than before if needed — but the daily cron cadence is left alone here. If the
 * batched statement fails (e.g. one malformed/wrong-dimension embedding in the window), this
 * falls back to per-row updates so a single bad row can't wedge the whole window: the SELECT
 * has no cursor, so a permanently-failing batch would otherwise re-select and re-fail the
 * same rows on every future cron run. Bad rows are logged and skipped; everything else in the
 * window still drains. Returns the number of rows actually copied. Until a row is copied,
 * search just falls back for that row.
 */
export async function backfillEmbeddingVectors(
  sql: Pick<ReturnType<typeof neon>, "query">,
  limit = 500,
  /** Spliced in as an identifier, so a closed union: the two tables that have the column. */
  table: "contact_embeddings" | "memory_chunks" = "contact_embeddings"
) {
  const result = await sql.query(
    `SELECT id, embedding
     FROM ${table}
     WHERE embedding_vector IS NULL
       AND embedding IS NOT NULL
     LIMIT ${Number(limit) || 500}`
  );
  const rows = (Array.isArray(result) ? result : []) as Array<{
    id: string;
    embedding: number[];
  }>;

  const valid = rows.filter(
    (row) => Array.isArray(row.embedding) && row.embedding.length > 0
  );
  if (valid.length === 0) return 0;

  const params: unknown[] = [];
  const tuples = valid
    .map((row, i) => {
      params.push(row.id, formatVectorLiteral(row.embedding));
      return `($${i * 2 + 1}::uuid, $${i * 2 + 2}::vector)`;
    })
    .join(", ");
  try {
    await sql.query(
      `UPDATE ${table} AS ce
       SET embedding_vector = v.vec
       FROM (VALUES ${tuples}) AS v(id, vec)
       WHERE ce.id = v.id`,
      params
    );
    return valid.length;
  } catch (err) {
    console.error(
      `[backfillEmbeddingVectors] batched update failed for ${valid.length} rows, falling back to per-row:`,
      err
    );
  }

  let copied = 0;
  for (const row of valid) {
    try {
      const literal = formatVectorLiteral(row.embedding);
      await sql.query(
        `UPDATE ${table}
         SET embedding_vector = $1::vector
         WHERE id = $2`,
        [literal, row.id]
      );
      copied += 1;
    } catch (err) {
      console.error(`[backfillEmbeddingVectors] failed to copy row ${row.id}:`, err);
    }
  }
  return copied;
}

/**
 * pgvector installs on Neon. The pinned `@electric-sql/pglite` (0.5.x, `^0.5.4`) has no
 * `vector` extension export — that moved to a separate `@electric-sql/pglite-pgvector`
 * package pinned to PGlite `0.5.8` — so this is only ever called on the Neon path. Local
 * dev intentionally degrades to the bounded in-memory cosine fallback (see
 * `src/lib/search.ts`). Revisit if PGlite is upgraded to >=0.5.8 alongside
 * `@electric-sql/pglite-pgvector`.
 */
async function migratePgvector(run: StatementRunner) {
  try {
    await run(`CREATE EXTENSION IF NOT EXISTS vector`);
    await run(
      `ALTER TABLE contact_embeddings ADD COLUMN IF NOT EXISTS embedding_vector vector(1536)`
    );
    await run(
      `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw_idx
       ON contact_embeddings USING hnsw (embedding_vector vector_cosine_ops)`
    );
    // The passage index (v79). Its own column and its own HNSW, for the same reason
    // `memory_chunks` is its own table: sharing `contact_embeddings`' index would have put
    // many rows per contact into an overscan that assumes roughly one.
    await run(
      `ALTER TABLE memory_chunks ADD COLUMN IF NOT EXISTS embedding_vector vector(1536)`
    );
    await run(
      `CREATE INDEX IF NOT EXISTS memory_chunks_vector_hnsw_idx
       ON memory_chunks USING hnsw (embedding_vector vector_cosine_ops)`
    );
    globalForDb.orbitPgvector = true;
  } catch {
    globalForDb.orbitPgvector = false;
  }
}

/**
 * Incremental columns and indexes for databases created before they existed. Applied by
 * BOTH drivers (PGlite is Postgres), in list order, AFTER the template's CREATE TABLEs and
 * BEFORE its indexes — see `applySchema`.
 */
const alters = [
  // memory_chunks predates this column (v79), so every existing row has NULL here and is
  // claimed by the sweep exactly once, re-chunked, and then matches. Nothing is re-embedded
  // by that pass: syncMemoryChunks carries vectors across by content_hash, which unchanged
  // text does not move.
  `ALTER TABLE memory_chunks ADD COLUMN IF NOT EXISTS source_hash text`,
  // Schema v182: which embedding model made each stored vector. Vectors from two models cannot
  // be compared, and until now nothing recorded which one a row held (a key change cleared
  // contact_embeddings but not memory_chunks).
  `ALTER TABLE contact_embeddings ADD COLUMN IF NOT EXISTS embedding_model text`,
  `ALTER TABLE memory_chunks ADD COLUMN IF NOT EXISTS embedding_model text`,
  // Deliberately not backfilled from `committed_at` — see the column's comment in schema.ts.
  `ALTER TABLE fundraising_investors ADD COLUMN IF NOT EXISTS received_at timestamptz`,
  // The events feature landed whole at v32, so these are its first incremental columns.
  // CREATE TABLE IF NOT EXISTS above is a no-op on a database that already has the table,
  // which is why every new column has to appear in both places.
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS organizer_name text`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS organizer_url text`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS attendance_mode text`,
  // v48 (event platform), discovery. `discovered_via` is separate from `source` because enrichment
  // overwrites `source` with 'page' the moment it reads the event's own link — so `source`
  // cannot answer "where did this event come from", which is exactly what the card's badge
  // and the re-add rules need.
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS discovered_via text`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS rsvp_status text`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS role_source text`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS dismissed_at timestamptz`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS enrich_due_at timestamptz`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS enrich_attempts integer NOT NULL DEFAULT 0`,
  // v48 (event platform), cross-event identity. `identity_key` cannot answer "same person at another event":
  // it keys on the string it was given, so two spellings of one LinkedIn URL are two keys.
  // Changing it would break the unique index every stored roster row depends on.
  // v48 (event platform), companies at events. `kind` is what makes a career fair rank recruiters above
  // founders — the same person is a different opportunity at a different kind of event.
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS kind text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS schools jsonb DEFAULT '[]'::jsonb`,
  // One line each, deliberately: PGlite runs every entry in this array through the extended
  // query protocol, which rejects a statement it reads as more than one command — and a
  // multi-line CREATE TABLE here trips that, while the identical text in the template above
  // is fine because that path splits on ';' first.
  `CREATE TABLE IF NOT EXISTS event_companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE, role text NOT NULL, source text NOT NULL, evidence text, dismissed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS target_companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE, priority integer NOT NULL DEFAULT 2, note text, created_at timestamptz NOT NULL DEFAULT now())`,
  // v48 (event platform) as well: the cached one-line "why" and opener, keyed by a hash of what produced it.
  // v51: the phone scan handoff appends its pages to a capture job instead of holding a transcript.
  `ALTER TABLE capture_handoffs ADD COLUMN IF NOT EXISTS capture_job_id uuid`,
  `ALTER TABLE capture_jobs ADD COLUMN IF NOT EXISTS photo_ids jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE event_attendees ADD COLUMN IF NOT EXISTS ai_note jsonb`,
  `ALTER TABLE event_attendees ADD COLUMN IF NOT EXISTS person_key_kind text`,
  `ALTER TABLE event_attendees ADD COLUMN IF NOT EXISTS person_key_value text`,
  `CREATE TABLE IF NOT EXISTS event_aliases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, kind text NOT NULL, value text NOT NULL, event_id uuid REFERENCES events(id) ON DELETE SET NULL, source text NOT NULL, evidence jsonb NOT NULL DEFAULT '{}'::jsonb, first_seen_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now())`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS onboarding_step text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS ai_provider text DEFAULT 'gemini'`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS openai_api_key_encrypted text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS anthropic_api_key_encrypted text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS typesafe_api_key_encrypted text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS preferred_name text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS website text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS met_context text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS date_met timestamptz`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS company_id uuid`,
  `ALTER TABLE interactions ADD COLUMN IF NOT EXISTS external_id text`,
  `ALTER TABLE interactions ADD COLUMN IF NOT EXISTS same_day_order integer NOT NULL DEFAULT 0`,
  `ALTER TABLE interactions ADD COLUMN IF NOT EXISTS direction text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS constellation_pin text`,
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS error_message text`,
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS stats jsonb DEFAULT '{}'`,
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now()`,
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS total_rows integer`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS apollo_api_key_encrypted text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS bright_data_api_key_encrypted text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS bright_data_zone text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS resend_api_key_encrypted text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS twilio_account_sid_encrypted text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS twilio_auth_token_encrypted text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS twilio_from_number text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS theme text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS desktop_notified_ids jsonb DEFAULT '[]'`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS desktop_notifications_enabled boolean`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS social_links jsonb DEFAULT '{}'`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS comped_plan text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS lifetime_purchased_at timestamptz`,
  // v61: the pending Lifetime checkout the AI gate verifies with Stripe before refusing.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS lifetime_checkout_session_id text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS lifetime_checkout_started_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS yc_mode_enabled boolean DEFAULT false`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS estimated_monthly_churn_pct real`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS stripe_customer_id text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS subscription_plan text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS subscription_status text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS subscription_period_end timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS subscription_monthly_cents integer`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS subscription_interval text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS comped_note text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS comped_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS comped_by text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS last_active_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS first_name text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS last_name text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS profile_image_url text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_referrer text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_utm_source text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_utm_medium text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_utm_campaign text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_landing_path text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_attributed_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS usage_events_user_created_idx ON usage_events(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS usage_events_created_idx ON usage_events(created_at)`,
  `CREATE INDEX IF NOT EXISTS usage_events_model_idx ON usage_events(provider, model)`,
  `CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log(created_at)`,
  `CREATE INDEX IF NOT EXISTS admin_audit_log_target_idx ON admin_audit_log(target_user_id)`,
  // Instrumentation tables. The CREATE TABLEs in DDL above land on a fresh database;
  // these repair an existing one, which is why the indexes appear in both places.
  `CREATE INDEX IF NOT EXISTS cron_runs_job_started_idx ON cron_runs(job, started_at)`,
  `CREATE INDEX IF NOT EXISTS cron_runs_started_idx ON cron_runs(started_at)`,
  `CREATE INDEX IF NOT EXISTS webhook_deliveries_created_idx ON webhook_deliveries(created_at)`,
  `CREATE INDEX IF NOT EXISTS webhook_deliveries_event_idx ON webhook_deliveries(event_id)`,
  `CREATE INDEX IF NOT EXISTS webhook_deliveries_target_idx ON webhook_deliveries(target_user_id)`,
  `CREATE INDEX IF NOT EXISTS webhook_deliveries_type_created_idx ON webhook_deliveries(event_type, created_at)`,
  `CREATE INDEX IF NOT EXISTS error_events_created_idx ON error_events(created_at)`,
  `CREATE INDEX IF NOT EXISTS error_events_source_created_idx ON error_events(source, created_at)`,
  `CREATE INDEX IF NOT EXISTS error_events_user_created_idx ON error_events(user_id, created_at)`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS school text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS profile_image_url text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS profile_image_checked_at timestamp`,
  // Schema v159: where a contact's photo came from (google|outlook|gravatar|apollo|public|
  // extension|upload), and the cross-user LinkedIn photo cache keyed by profile slug. Null
  // source = unknown (older rows); no backfill.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS profile_image_source text`,
  `CREATE TABLE IF NOT EXISTS linkedin_avatars (slug text PRIMARY KEY, image_url text, source text NOT NULL, resolved_at timestamptz NOT NULL DEFAULT now(), blocked_at timestamptz, blocked_by text)`,
  `CREATE INDEX IF NOT EXISTS linkedin_avatars_resolved_at_idx ON linkedin_avatars(resolved_at)`,
  // Schema v200: confident public web-search work histories, shared across accounts by LinkedIn
  // profile slug, the same way linkedin_avatars shares photos (src/lib/public-work-history.ts).
  `CREATE TABLE IF NOT EXISTS public_work_history (slug text PRIMARY KEY, answer jsonb, resolved_at timestamptz NOT NULL DEFAULT now(), blocked_at timestamptz, blocked_by text)`,
  // Schema v164: cloud notes. One row per watched drive (its own change cursor — never
  // gmail_connections.sync_cursor, which calendar sync owns) and one per doc found or extracted,
  // which is the dedupe, the panel row and the review dialog. Plus the auto-extract switch.
  `CREATE TABLE IF NOT EXISTS cloud_note_sources (user_id text NOT NULL, provider text NOT NULL, cursor text, backfilled_at timestamptz, next_scan_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, last_scan_at timestamptz, last_error text, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, provider))`,
  `CREATE INDEX IF NOT EXISTS cloud_note_sources_due_idx ON cloud_note_sources(next_scan_at)`,
  `CREATE TABLE IF NOT EXISTS cloud_note_files (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, provider text NOT NULL, file_id text NOT NULL, name text NOT NULL, web_url text, modified_at timestamptz, status text NOT NULL DEFAULT 'found', reason text, detected_by text NOT NULL DEFAULT 'rules', from_backfill integer NOT NULL DEFAULT 0, capture_job_id uuid, notified_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cloud_note_files_user_file_uidx ON cloud_note_files(user_id, provider, file_id)`,
  `CREATE INDEX IF NOT EXISTS cloud_note_files_user_status_idx ON cloud_note_files(user_id, status)`,
  // Schema v165: the raw files of a LinkedIn export (import_files), hung off its imports row.
  `CREATE TABLE IF NOT EXISTS import_files (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, import_id uuid NOT NULL REFERENCES imports(id) ON DELETE CASCADE, path text NOT NULL, byte_size integer NOT NULL, role text NOT NULL, gz text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS import_files_user_idx ON import_files(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS import_files_import_path_uidx ON import_files(import_id, path)`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS x_handle text`,
  `CREATE INDEX IF NOT EXISTS contacts_user_linkedin_idx ON contacts(user_id, linkedin_url)`,
  `CREATE INDEX IF NOT EXISTS contacts_user_x_idx ON contacts(user_id, x_handle)`,
  `CREATE INDEX IF NOT EXISTS companies_user_idx ON companies(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS companies_user_name_uidx ON companies(user_id, name_normalized)`,
  `CREATE INDEX IF NOT EXISTS user_goals_user_idx ON user_goals(user_id)`,
  `CREATE INDEX IF NOT EXISTS contacts_company_idx ON contacts(user_id, company)`,
  `CREATE INDEX IF NOT EXISTS contacts_follow_up_idx ON contacts(user_id, next_follow_up_at)`,
  `CREATE INDEX IF NOT EXISTS tags_user_id_idx ON tags(user_id)`,
  `CREATE INDEX IF NOT EXISTS contact_tags_contact_idx ON contact_tags(contact_id)`,
  `CREATE INDEX IF NOT EXISTS interactions_contact_idx ON interactions(contact_id)`,
  `CREATE INDEX IF NOT EXISTS interactions_user_idx ON interactions(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS interactions_user_external_uidx ON interactions(user_id, external_id) WHERE external_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS reminders_user_status_idx ON reminders(user_id, status)`,
  `CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders(user_id, due_date)`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS list_id uuid REFERENCES reminder_lists(id) ON DELETE SET NULL`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS action_kind text NOT NULL DEFAULT 'task'`,
  `CREATE INDEX IF NOT EXISTS reminders_list_idx ON reminders(user_id, list_id)`,
  `ALTER TABLE outreach_campaigns ADD COLUMN IF NOT EXISTS reply_cta text`,
  `ALTER TABLE outreach_campaigns ADD COLUMN IF NOT EXISTS sequence_steps jsonb DEFAULT '[]'`,
  `ALTER TABLE outreach_campaigns ADD COLUMN IF NOT EXISTS last_search_source text`,
  `ALTER TABLE outreach_campaigns ADD COLUMN IF NOT EXISTS background_job jsonb`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS step_index integer NOT NULL DEFAULT 0`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS parent_message_id uuid`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS scheduled_for timestamptz`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS outcome text`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS outcome_notes text`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS replied_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS outreach_messages_outcome_idx ON outreach_messages(outcome)`,
  `CREATE INDEX IF NOT EXISTS outreach_messages_scheduled_idx ON outreach_messages(scheduled_for)`,
  `CREATE INDEX IF NOT EXISTS ai_suggestions_user_idx ON ai_suggestions(user_id, status)`,
  `CREATE INDEX IF NOT EXISTS embeddings_user_idx ON contact_embeddings(user_id)`,
  `CREATE INDEX IF NOT EXISTS embeddings_contact_idx ON contact_embeddings(contact_id)`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS wizard_offered_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS wizard_step text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS wizard_completed_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS email text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS calendar_feed_token text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS calendar_feed_token_created_at timestamptz`,
  // Schema v96: the BCC logging address. The token column holds a SHA-256, never the token.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS inbound_log_token text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS inbound_log_token_created_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS inbound_log_last_received_at timestamptz`,
  `CREATE UNIQUE INDEX IF NOT EXISTS user_settings_inbound_log_token_uidx ON user_settings(inbound_log_token) WHERE inbound_log_token IS NOT NULL`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS calendar_feed_last_fetched_at timestamptz`,
  // Added a version after the table itself. A preview deployment of the branch that
  // introduced `interest_list_signups` already created it without these, and
  // CREATE TABLE IF NOT EXISTS will never go back and add a column to it.
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS welcome_planet text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS follow_up_sent_at timestamptz`,
  // v54: the share link and referral tracking behind the /interest boarding pass.
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS share_token text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS referred_by_id uuid`,
  `CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_share_token_uidx ON interest_list_signups(share_token)`,
  `CREATE INDEX IF NOT EXISTS interest_list_signups_referred_by_idx ON interest_list_signups(referred_by_id)`,
  // v125: the name on the pass, collected in the waitlist join's second step.
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS first_name text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS last_name text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS referral_slug text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_referral_slug_uidx ON interest_list_signups(referral_slug)`,
  // v128: how many times someone opened their own waitlist pass, and when last.
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS pass_check_count integer NOT NULL DEFAULT 0`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS pass_last_checked_at timestamptz`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS signup_event_label text`,
  // v130: pricing v2 — founding pricing, the AI key preference, the Max nudge, the billing
  // period start the credit allowance resets on, the plan a refused gate would unlock, and
  // the admin console's managed-AI switch. The credit and meter tables are new, so the DDL
  // template alone creates them.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS subscription_period_start timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS founding_eligible boolean NOT NULL DEFAULT false`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS founding_redeemed_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS founding_window_ends_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS founding_subscription_id text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS ai_key_preference text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS max_nudge_seen_at timestamptz`,
  `ALTER TABLE gate_events ADD COLUMN IF NOT EXISTS unlock_plan text`,
  `ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS managed_ai_paused boolean`,
  // Schema v179: the admin console's web-search switch (null = never set = running).
  `ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS web_search_paused boolean`,
  // Schema v179: searches per call, and the work-history miss streak that stops auto checks.
  `ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS web_searches integer`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS work_history_misses integer NOT NULL DEFAULT 0`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS work_history_miss_slug text`,
  // Schema v220: when Jev last skipped a work-history re-check or vetoed a verify search.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS work_history_jev_skipped_at timestamptz`,
  // Schema v139: the credit emails at 80% and 100% of the monthly allowance — the switch, and
  // which cycle and level were last sent (claimed in one UPDATE before each send).
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS credit_email_enabled integer NOT NULL DEFAULT 1`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS credit_notice_period_start timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS credit_notice_level integer NOT NULL DEFAULT 0`,
  // v130 backfill: accounts created through a beta invitation BEFORE pricing v2 carry the comp
  // note the invitation wrote. They are founding-eligible (their comp itself is untouched).
  // Idempotent, and never un-sets a flag.
  `UPDATE user_settings SET founding_eligible = true WHERE comped_note = 'Invited by an admin' AND founding_eligible = false`,

  // Feedback triage. The table shipped long before anything wrote to it, so every existing
  // database has it without these columns — and `CREATE TABLE IF NOT EXISTS` will never go
  // back and add one. Same reason the two `interest_list_signups` lines above exist.
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS area text`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS category text`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'new'`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS status_changed_at timestamptz`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS status_changed_by text`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS resolution_note text`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS triage jsonb`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS thanks_credits integer`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS user_read_at timestamptz`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS operator_read_at timestamptz`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS thanks_seen_at timestamptz`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS user_typing_at timestamptz`,
  `ALTER TABLE feedback_screenshots ADD COLUMN IF NOT EXISTS message_id uuid`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS operator_typing_at timestamptz`,
  `ALTER TABLE feedback ADD COLUMN IF NOT EXISTS subject text`,
  `ALTER TABLE feedback_messages ADD COLUMN IF NOT EXISTS credits integer`,
  `CREATE UNIQUE INDEX IF NOT EXISTS user_settings_calendar_feed_token_uidx ON user_settings(calendar_feed_token) WHERE calendar_feed_token IS NOT NULL`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS stated_closeness integer`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS sender_bio text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS career_profile jsonb`,
  // Schema v199: the Event a capture debriefs. Bare uuid like meeting_session_id; the save
  // re-reads the event, so a deleted one only means nobody gets marked as met.
  `ALTER TABLE capture_jobs ADD COLUMN IF NOT EXISTS event_id uuid`,
  // Schema v161: the calendar event a reminder or a recording belongs to — the provider's
  // per-instance id, not a calendar_events FK, because that table only holds a two-week window.
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS calendar_event_key text`,
  `ALTER TABLE meeting_sessions ADD COLUMN IF NOT EXISTS calendar_event_key text`,
  // Schema v162: the invite’s agenda (for the meeting summarizer) and the recurring series a
  // recording belongs to (for "last time" in the next one).
  `ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS agenda text`,
  // Schema v181: measurement. Account kind and attribution/identity links on user_settings, the
  // moment a reminder was completed, extension first-seen/version, and the waitlist-to-account
  // link. The two new tables (site_invites, product_events) are in the DDL template.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_attribution_source text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS signup_session_id text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS account_kind text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS ai_key_added_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS invite_id uuid`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS interest_signup_id uuid`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS completed_at timestamptz`,
  `ALTER TABLE extension_usage ADD COLUMN IF NOT EXISTS first_seen_at timestamptz`,
  `ALTER TABLE extension_usage ADD COLUMN IF NOT EXISTS version text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS join_session_id text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS user_id text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS converted_at timestamptz`,
  `ALTER TABLE meeting_sessions ADD COLUMN IF NOT EXISTS calendar_series_id text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS email_activity_sync integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS recruiter_sharing integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS terms_version text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS timeline_backfill_enabled integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS shared_to_pool integer NOT NULL DEFAULT 1`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS ai_summary text`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS companies_mentioned jsonb DEFAULT '[]'`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS roles_discussed jsonb DEFAULT '[]'`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attached_contacts jsonb DEFAULT '[]'`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS activity jsonb DEFAULT '[]'`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS evidence jsonb DEFAULT '{}'`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS proposed_actions jsonb DEFAULT '[]'`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS feedback text`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS feedback_note text`,
  // Schema v182: whether a chat answer answered (`@/lib/chat-abstention`).
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS answer_outcome text`,
  // Schema v196: an answer's follow-up chips, so they survive a reload (`deriveFollowUps`).
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS follow_ups jsonb DEFAULT '[]'`,
  // Schema v183: chat may apply its small, reversible changes itself (`@/lib/chat-auto-apply`).
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS chat_auto_apply integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS writing_instructions text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS onboarding_path text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS tour_started_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS tour_stop text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS tour_exited_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS tour_completed_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS linkedin_export_requested_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS linkedin_reminder_shown_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS credits_intro_shown_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS cloud_notes_auto_extract integer NOT NULL DEFAULT 0`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS slot uuid`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1`,
  `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true`,
  `CREATE INDEX IF NOT EXISTS chat_messages_slot_idx ON chat_messages(slot)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_slot_version_role_uidx ON chat_messages(slot, version, role) WHERE slot is not null`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS first_email_at timestamptz`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS last_email_at timestamptz`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS email_count integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS gmail_thread_id text`,
  `CREATE INDEX IF NOT EXISTS recruiter_messages_user_idx ON recruiter_messages(user_id, status)`,
  `CREATE INDEX IF NOT EXISTS recruiter_messages_recruiter_idx ON recruiter_messages(recruiter_id)`,
  `CREATE INDEX IF NOT EXISTS recruiter_messages_sent_idx ON recruiter_messages(user_id, sent_at)`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS suspended_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS suspended_reason text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS suspended_by text`,
  // Schema v17: note processing provenance columns.
  `ALTER TABLE interactions ADD COLUMN IF NOT EXISTS note_batch_id uuid`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS note_batch_id uuid`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS source_interaction_id uuid REFERENCES interactions(id) ON DELETE SET NULL`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS action_item_id uuid`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS source_excerpt text`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS raw_date_phrase text`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS date_basis text`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS item_hash text`,
  // Schema v34: revertible imports.
  //
  // `import_id` is the provenance that makes an undo exact — the revert deletes the rows
  // carrying its own id and nothing else. Written only on INSERT (the engine leaves it out
  // of its ON CONFLICT set clause), so a re-import that refreshes a row someone logged by
  // hand never claims it.
  //
  // `outcome` is the column this feature was waiting on: `import_job_rows` recorded WHICH
  // contact a row produced but not whether the import created that person or merged into
  // someone already there. Both are `done` with a contact id, and deleting a merged-into
  // contact would destroy a person who predates the import entirely.
  //
  // `revert_snapshot` carries the pre-merge values of exactly the columns the merge writes,
  // so a fold-in can be rolled back rather than only counted. NULL on every pre-v34 row,
  // which `revertImport` reports as unrevertible instead of guessing.
  //
  // No backfill is possible for any of the three: nothing recorded create-vs-merge, and the
  // overwritten values are gone. Imports finished before this lands stay unrevertible, and
  // the UI says so rather than offering a button that would do the wrong thing.
  `ALTER TABLE interactions ADD COLUMN IF NOT EXISTS import_id uuid`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS import_id uuid`,
  `ALTER TABLE import_job_rows ADD COLUMN IF NOT EXISTS outcome text`,
  `ALTER TABLE import_job_rows ADD COLUMN IF NOT EXISTS revert_snapshot jsonb`,
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS reverted_at timestamptz`,
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS revert_stats jsonb`,
  // v201: the import runner's lease (audit H-04). See `imports.claimToken` in schema.ts.
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS claim_token text`,
  `ALTER TABLE imports ADD COLUMN IF NOT EXISTS lease_until timestamptz`,
  // Partial: the overwhelming majority of interactions and reminders are hand-made and
  // carry NULL here, and the only query that reads the column asks for one import's rows.
  `CREATE INDEX IF NOT EXISTS interactions_import_idx ON interactions(import_id) WHERE import_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS reminders_import_idx ON reminders(import_id) WHERE import_id IS NOT NULL`,
  ...ADMIN_V2_STATEMENTS,
  // Embedding staleness: imports flag contacts here instead of embedding inline, and a
  // separate backfill drains them. The dedupe is safe to re-run — it only ever deletes
  // rows that lose the (user_id, contact_id, source_type, source_id) tiebreak, and once
  // the unique index exists no more duplicates can be created for it to find.
  //
  // `source_id` is part of the key because that is the real uniqueness contract:
  // `upsertContactEmbedding` keys its existence check on all four columns, and
  // calendar-sync writes one `"meeting"` row per meeting with a distinct `source_id`.
  // The DROP is load-bearing: an earlier revision created this same-named index on only
  // three columns, which would delete every meeting embedding but the newest and then
  // make each subsequent meeting write raise a swallowed unique violation. NULL
  // `source_id`s index as distinct (Postgres default), so unkeyed rows stay
  // unconstrained — matching the writer, which skips its existence check without one.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS embedding_stale_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS contacts_embedding_stale_idx
   ON contacts(user_id) WHERE embedding_stale_at IS NOT NULL`,
  `DELETE FROM contact_embeddings a
   USING contact_embeddings b
   WHERE a.user_id = b.user_id
     AND a.contact_id = b.contact_id
     AND a.source_type = b.source_type
     AND a.source_id = b.source_id
     AND (a.created_at < b.created_at OR (a.created_at = b.created_at AND a.id < b.id))`,
  `DROP INDEX IF EXISTS embeddings_user_contact_source_uidx`,
  `CREATE UNIQUE INDEX IF NOT EXISTS embeddings_user_contact_source_id_uidx
   ON contact_embeddings(user_id, contact_id, source_type, source_id)`,
  // Schema v30: continuous provider sync. The same six columns on both connection tables —
  // they are byte-identical by design, and `syncStateColumns()` in schema.ts is the one
  // place their shape is written down.
  //
  // Deliberately no backfill of `next_sync_at`: NULL means "not scheduled", so nothing is
  // claimable until a connector exists to serve it. Arming existing connections is its own
  // statement, added once the Google Calendar connector lands.
  //
  // `sync_failures` is the only NOT NULL column here, and it carries a DEFAULT, so the
  // ALTER is safe on a populated table.
  //
  // Schema v99 added `apple_connections` to this list: its own CREATE TABLE already carries
  // these columns, so the ALTERs are no-ops there, but the shared list is what also gets it
  // the partial due index below without a fourth copy of that statement.
  ...["gmail_connections", "outlook_connections", "apple_connections"].flatMap((table) => [
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS sync_cursor jsonb`,
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS next_sync_at timestamptz`,
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS sync_status text`,
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS sync_started_at timestamptz`,
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS sync_error text`,
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS sync_failures integer NOT NULL DEFAULT 0`,
    // The scheduler's claim orders by next_sync_at over the due rows only; the partial
    // predicate keeps the index to the handful of armed connections rather than every row.
    `CREATE INDEX IF NOT EXISTS ${table}_due_idx ON ${table}(next_sync_at) WHERE next_sync_at IS NOT NULL`,
  ]),
  // v192: Google's per-feature sync switches. A connection the old Meetings switch paused had
  // its WHOLE sync stopped (contacts and email activity too), so it becomes both lanes off,
  // as two visible switches, and the connection is re-armed — the mailbox pass is governed by
  // its own setting. Nothing pauses a Google row any more, so this matches nothing next time.
  `ALTER TABLE gmail_connections ADD COLUMN IF NOT EXISTS calendar_sync_enabled integer NOT NULL DEFAULT 1`,
  `ALTER TABLE gmail_connections ADD COLUMN IF NOT EXISTS contacts_sync_enabled integer NOT NULL DEFAULT 1`,
  `UPDATE gmail_connections SET calendar_sync_enabled = 0, contacts_sync_enabled = 0, sync_status = 'idle', next_sync_at = now() WHERE sync_status = 'paused'`,
  // v194: the same split for Microsoft. Its Meetings switch paused the whole Outlook row too.
  `ALTER TABLE outlook_connections ADD COLUMN IF NOT EXISTS calendar_sync_enabled integer NOT NULL DEFAULT 1`,
  `ALTER TABLE outlook_connections ADD COLUMN IF NOT EXISTS contacts_sync_enabled integer NOT NULL DEFAULT 1`,
  `UPDATE outlook_connections SET calendar_sync_enabled = 0, contacts_sync_enabled = 0, sync_status = 'idle', next_sync_at = now() WHERE sync_status = 'paused'`,
  // Arm the connections that already exist.
  //
  // `sync_status IS NULL` is the load-bearing half of this predicate, not decoration.
  // `next_sync_at IS NULL` alone means BOTH "never scheduled" and "deliberately disarmed
  // after repeated failure" — so on its own this statement would resurrect every known-dead
  // connection on every deploy, and the scheduler would claim, fail and disarm them again,
  // forever. Only a row the scheduler has never touched still has a NULL `sync_status`;
  // `disarmSync` always writes 'error'.
  //
  // Scoped to Google, because Google Calendar is the only connector that exists — arming an
  // Outlook row would have the scheduler claim it every run to find nothing to do. Outlook
  // joins when its calendar/mail scopes ship.
  //
  // Not scoped to `hasCalendarScope`, deliberately: a connection made before the scope shipped
  // needs to be claimed exactly once so the scheduler can disarm it with a message telling the
  // user to reconnect. Filtering it out here would leave it silently doing nothing instead.
  `UPDATE gmail_connections SET next_sync_at = now()
    WHERE status = 'active' AND next_sync_at IS NULL AND sync_status IS NULL`,
  // Schema v31: the connector platform. The CREATE TABLEs above land on a fresh database;
  // these repair an existing one, which is why every index appears in both places.
  `CREATE TABLE IF NOT EXISTS agent_send_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL, channel text NOT NULL DEFAULT 'email', to_email text NOT NULL, subject text, body text NOT NULL, status text NOT NULL DEFAULT 'pending', client_name text, error_message text, delivery_id text, decided_at timestamptz, sent_at timestamptz, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS agent_send_requests_user_status_idx ON agent_send_requests(user_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS agent_send_requests_contact_idx ON agent_send_requests(contact_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS api_keys_hash_uidx ON api_keys(key_hash)`,
  `CREATE INDEX IF NOT EXISTS api_keys_user_idx ON api_keys(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS api_idempotency_uidx ON api_idempotency_keys(user_id, idempotency_key)`,
  `CREATE INDEX IF NOT EXISTS webhook_endpoints_user_idx ON webhook_endpoints(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS outbound_deliveries_endpoint_event_uidx ON outbound_webhook_deliveries(endpoint_id, event_id)`,
  `CREATE INDEX IF NOT EXISTS outbound_deliveries_due_idx ON outbound_webhook_deliveries(status, next_attempt_at)`,
  `CREATE INDEX IF NOT EXISTS outbound_deliveries_user_created_idx ON outbound_webhook_deliveries(user_id, created_at)`,
  // Schema v32: the events feature. Same rule as v31 above — the CREATE TABLEs repair a
  // fresh database, these repair an existing one, so every index is written in both places.
  //
  // The two unique indexes are the feature's whole idempotency story and must match their
  // `uniqueIndex()` declarations in schema.ts by name AND column list, or smoke-schema-ddl
  // fails: `events_provider_uidx` makes a provider re-sync update its event instead of
  // adding one, and `event_attendees_identity_uidx` makes re-pasting a roster a no-op.
  `CREATE INDEX IF NOT EXISTS events_user_idx ON events(user_id)`,
  `CREATE INDEX IF NOT EXISTS events_user_starts_idx ON events(user_id, starts_at, id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS events_provider_uidx ON events(user_id, provider, provider_event_id) WHERE provider_event_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS event_attendees_event_idx ON event_attendees(event_id)`,
  `CREATE INDEX IF NOT EXISTS event_attendees_user_idx ON event_attendees(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS event_attendees_identity_uidx ON event_attendees(event_id, identity_key)`,
  `CREATE INDEX IF NOT EXISTS event_attendees_contact_idx ON event_attendees(contact_id) WHERE contact_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS event_provider_connections_user_uidx ON event_provider_connections(user_id, provider)`,
  `CREATE INDEX IF NOT EXISTS event_provider_connections_due_idx ON event_provider_connections(next_sync_at) WHERE next_sync_at IS NOT NULL`,
  // Schema v42: meeting capture. Same rule as v31/v32 — every index in both places. The
  // unique index is what makes a re-uploaded chunk a no-op rather than a repeated line.
  `CREATE INDEX IF NOT EXISTS meeting_sessions_user_status_idx ON meeting_sessions(user_id, status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS meeting_segments_session_seq_uidx ON meeting_transcript_segments(session_id, seq)`,
  `CREATE INDEX IF NOT EXISTS meeting_segments_user_idx ON meeting_transcript_segments(user_id)`,
  // Schema v48 (event platform): discovery.
  //
  // `event_aliases_user_kind_value_uidx` is the whole dedup story. Three sources can report
  // the same event within one pass — a calendar invite, a Luma feed entry and a confirmation
  // email — and each knows a different key for it. One unique index gives them a single
  // winner even when they race, and a row whose `event_id` is NULL is a tombstone that says
  // "this one was dismissed or deleted", which is what stops the next sync re-adding it.
  `CREATE UNIQUE INDEX IF NOT EXISTS event_aliases_user_kind_value_uidx ON event_aliases(user_id, kind, value)`,
  `CREATE INDEX IF NOT EXISTS event_aliases_event_idx ON event_aliases(event_id) WHERE event_id IS NOT NULL`,
  // The enrichment queue's claim: a partial index, because the overwhelming majority of
  // events are not waiting to be read.
  `CREATE INDEX IF NOT EXISTS events_enrich_due_idx ON events(enrich_due_at) WHERE enrich_due_at IS NOT NULL`,
  // Schema v48 (event platform): "who do I keep running into". The aggregate groups a user's whole roster
  // history by this, so it is the one index standing between that panel and a full scan.
  `CREATE INDEX IF NOT EXISTS event_attendees_person_idx ON event_attendees(user_id, person_key_kind, person_key_value) WHERE person_key_value IS NOT NULL`,
  // Schema v48 (event platform): companies at events.
  `CREATE UNIQUE INDEX IF NOT EXISTS event_companies_event_company_role_uidx ON event_companies(event_id, company_id, role)`,
  `CREATE INDEX IF NOT EXISTS event_companies_user_company_idx ON event_companies(user_id, company_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS target_companies_user_company_uidx ON target_companies(user_id, company_id)`,
  // Launch Phase 2. Columns first, then the one-time recruiter PII backfill, whose statements
  // read the columns they fill. Each backfill statement only fills what is still null, so a
  // re-run on any later version bump changes nothing.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS subscription_event_at timestamptz`,
  `ALTER TABLE recruiters ADD COLUMN IF NOT EXISTS created_by_user_id text`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS email text`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS phone text`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS linkedin_url text`,
  // The creator is the earliest link written within 120 seconds of the canonical row (the same window as the Phase 0 runtime rule), since
  // upsertCanonicalRecruiter and ensureUserLink run back to back in one request.
  `UPDATE recruiters r SET created_by_user_id = f.user_id FROM (SELECT DISTINCT ON (l.recruiter_id) l.recruiter_id, l.user_id FROM user_recruiter_links l JOIN recruiters r2 ON r2.id = l.recruiter_id WHERE l.created_at <= r2.created_at + interval '120 seconds' ORDER BY l.recruiter_id, l.created_at) f WHERE r.id = f.recruiter_id AND r.created_by_user_id IS NULL`,
  // The creator, or the only linker, is who put the shared details there, so they go onto that link.
  // Anything else stays on the shared row only: its contributor cannot be determined.
  `UPDATE user_recruiter_links l SET email = COALESCE(l.email, r.email), phone = COALESCE(l.phone, r.phone), linkedin_url = COALESCE(l.linkedin_url, r.linkedin_url) FROM recruiters r WHERE r.id = l.recruiter_id AND (r.email IS NOT NULL OR r.phone IS NOT NULL OR r.linkedin_url IS NOT NULL) AND (l.user_id = r.created_by_user_id OR NOT EXISTS (SELECT 1 FROM user_recruiter_links o WHERE o.recruiter_id = l.recruiter_id AND o.id <> l.id))`,
  // A Gmail-scan link matched this row by the sender address first, so that address is almost
  // always the one in this user's own mailbox.
  `UPDATE user_recruiter_links l SET email = r.email FROM recruiters r WHERE r.id = l.recruiter_id AND l.source = 'gmail' AND l.email IS NULL AND r.email IS NOT NULL`,
  // Launch Phase 4: calendar feed tokens are stored as their SHA-256, hex, matching
  // hashCalendarFeedToken in src/lib/calendar-feed.ts. Idempotent: live tokens are
  // 43-character base64url, so a stored 64-hex value is already a hash and is left alone.
  // Dating the token here is what lets `findUserByFeedToken` enforce its 365-day ceiling:
  // a legacy token has no recorded mint time, so its clock starts at this migration rather
  // than never. Both halves are idempotent — the WHERE clauses match a row once.
  `UPDATE user_settings
      SET calendar_feed_token = encode(sha256(convert_to(calendar_feed_token, 'UTF8')), 'hex'),
          calendar_feed_token_created_at = COALESCE(calendar_feed_token_created_at, now())
    WHERE calendar_feed_token IS NOT NULL AND calendar_feed_token !~ '^[0-9a-f]{64}$'`,
  // A token hashed by an earlier deploy (before `calendar_feed_token_created_at` was
  // written) is already a 64-hex digest and skipped by the statement above. Date it now so
  // it is not an immortal credential; once dated it can never match this again.
  `UPDATE user_settings
      SET calendar_feed_token_created_at = now()
    WHERE calendar_feed_token IS NOT NULL AND calendar_feed_token_created_at IS NULL`,
  // Launch Phase 4: LinkedIn timeline events a model inferred are tagged ai_derived, so
  // closeness and last touch skip them (src/lib/interaction-provenance.ts). Idempotent.
  `UPDATE interactions SET source = 'ai_derived'
    WHERE external_id LIKE 'li-event:%' AND source IS DISTINCT FROM 'ai_derived'`,
  // Schema v66: `completed` was an early spelling of a done reminder. Every reader matched
  // both; after this only `done` exists, and the reminders query matches that alone.
  // Idempotent: nothing writes `completed` to reminders any more.
  `UPDATE reminders SET status = 'done' WHERE status = 'completed'`,
  // Schema v67: a reminder list's icon and colour, chosen from its right-click editor.
  // Keys into src/lib/reminder-list-style.ts; NULL means the default (Inbox tray / list glyph,
  // no tint), so existing lists need no backfill.
  `ALTER TABLE reminder_lists ADD COLUMN IF NOT EXISTS icon text`,
  `ALTER TABLE reminder_lists ADD COLUMN IF NOT EXISTS color text`,
  // v68: page-load timing on the traffic pipeline (src/lib/nav-timing.ts).
  `ALTER TABLE page_views ADD COLUMN IF NOT EXISTS load_ms integer`,
  `ALTER TABLE page_views ADD COLUMN IF NOT EXISTS nav_type text`,
  // Schema v70: chat context note.
  `ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS context_note text`,
  // Schema v71: a brief remembers what it was asked, so an unchanged regeneration is free.
  `ALTER TABLE contact_briefs ADD COLUMN IF NOT EXISTS input_hash text`,
  // Schema v73: the Gemini default moved to 3.8 Flash — newer, and half the price of 3.5
  // Flash. Accounts still carrying the OLD DEFAULT move with it and are told so once;
  // anyone who chose a model themselves is left alone. `ai_model_migrated_from IS NULL`
  // keeps this from re-migrating someone who read the notice and picked 3.5 Flash again.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS ai_model_migrated_from text`,
  `ALTER TABLE user_settings ALTER COLUMN ai_model SET DEFAULT 'gemini-3.8-flash'`,
  `UPDATE user_settings SET ai_model_migrated_from = ai_model, ai_model = 'gemini-3.8-flash'
     WHERE ai_model = 'gemini-3.5-flash' AND ai_model_migrated_from IS NULL`,
  // Schema v74: the connector platform's generic credential table. The CREATE TABLE in the
  // template above repairs a fresh database; this repairs one already stamped past v74's
  // predecessor, and both indexes are written in both places because smoke-schema-ddl
  // compares the `uniqueIndex()` declarations in schema.ts against this file by name and
  // column list.
  `CREATE TABLE IF NOT EXISTS connector_connections (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, connector_id text NOT NULL, auth_kind text NOT NULL, label text, account_ref text, api_key_encrypted text, access_token_encrypted text, refresh_token_encrypted text, token_expires_at timestamptz, scopes text, capabilities jsonb NOT NULL DEFAULT '[]'::jsonb, status text NOT NULL DEFAULT 'active', last_synced_at timestamptz, sync_cursor jsonb, next_sync_at timestamptz, sync_status text, sync_started_at timestamptz, sync_error text, sync_failures integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS connector_connections_user_uidx ON connector_connections(user_id, connector_id)`,
  `CREATE INDEX IF NOT EXISTS connector_connections_due_idx ON connector_connections(next_sync_at) WHERE next_sync_at IS NOT NULL`,
  // Schema v75: connector write-back. Same both-places rule as v74 above.
  `CREATE TABLE IF NOT EXISTS external_links (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, connector_id text NOT NULL, entity_type text NOT NULL, entity_id text NOT NULL, remote_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS external_links_entity_uidx ON external_links(user_id, connector_id, entity_type, entity_id)`,
  `CREATE TABLE IF NOT EXISTS connector_outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, connector_id text NOT NULL, action text NOT NULL, entity_type text NOT NULL, entity_id text NOT NULL, payload jsonb NOT NULL, status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz, claimed_by uuid, claimed_until timestamptz, last_error text, last_attempted_at timestamptz, delivered_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS connector_outbox_action_uidx ON connector_outbox(user_id, connector_id, action, entity_type, entity_id)`,
  `CREATE INDEX IF NOT EXISTS connector_outbox_due_idx ON connector_outbox(status, next_attempt_at)`,
  // Schema v76: outbox ownership moved off next_attempt_at/attempts onto its own two columns.
  // The CREATE TABLE above already carries them for a fresh database; these are for the
  // v75 databases that already exist.
  `ALTER TABLE connector_outbox ADD COLUMN IF NOT EXISTS claimed_by uuid`,
  `ALTER TABLE connector_outbox ADD COLUMN IF NOT EXISTS claimed_until timestamptz`,
  // Schema v89: Deepgram speech-to-text. speech_usage meters seconds against the plan caps;
  // meeting_transcript_segments.speaker holds Deepgram's diarization label. Also drops
  // user_settings.wispr_api_key_encrypted, retired with Wispr in #245 and kept until now so
  // the removal and its migration were one version, not two.
  `CREATE TABLE IF NOT EXISTS speech_usage (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, kind text NOT NULL, seconds integer NOT NULL DEFAULT 0, source text NOT NULL, session_id uuid, request_id text, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS speech_usage_user_created_idx ON speech_usage(user_id, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS speech_usage_session_uidx ON speech_usage(session_id)`,
  `ALTER TABLE meeting_transcript_segments ADD COLUMN IF NOT EXISTS speaker text`,
  `ALTER TABLE user_settings DROP COLUMN IF EXISTS wispr_api_key_encrypted`,
  // Schema v95: the two corrections to how Deepgram spend is attributed.
  // `meeting_sessions.off_deepgram_ms` records the milliseconds of a meeting that Orbit did
  // not pay Deepgram for, so a chunk that fell through to the user's own key is subtracted
  // from what the meeting meter books instead of being charged to their cap. Zero is the
  // right value for every meeting recorded before this column existed: nothing metered so
  // far claimed a fallback stretch, so there is nothing to backfill.
  // `user_settings.speech_tag_id` is the opaque per-account identifier that replaces the raw
  // Clerk user id in the `shortform:` tag Deepgram keeps in its usage records. Minted lazily
  // on first use (src/lib/speech-tag-id.ts), hence nullable and no backfill.
  `ALTER TABLE meeting_sessions ADD COLUMN IF NOT EXISTS off_deepgram_ms integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS speech_tag_id text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS user_settings_speech_tag_uidx ON user_settings(speech_tag_id) WHERE speech_tag_id IS NOT NULL`,
  // Schema v99: apple_connections (an iCloud CalDAV connection) and calendar_sources (one row
  // per calendar Orbit can read, for all three providers — the cursor moves down from the
  // connection to the calendar). The CREATE TABLEs above land on a fresh database; these
  // repair an existing one, which is why every index appears in both places.
  `CREATE TABLE IF NOT EXISTS apple_connections (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL UNIQUE, email_address text NOT NULL, app_password_encrypted text NOT NULL, principal_url text, calendar_home_url text, scopes text, status text NOT NULL DEFAULT 'active', last_synced_at timestamptz, sync_cursor jsonb, next_sync_at timestamptz, sync_status text, sync_started_at timestamptz, sync_error text, sync_failures integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS apple_connections_user_idx ON apple_connections(user_id)`,
  `CREATE TABLE IF NOT EXISTS calendar_sources (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, provider text NOT NULL, connection_id uuid NOT NULL, calendar_id text NOT NULL, display_name text, color text, read_only integer NOT NULL DEFAULT 0, enabled integer NOT NULL DEFAULT 1, sync_cursor jsonb, last_synced_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS calendar_sources_user_idx ON calendar_sources(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS calendar_sources_conn_cal_uidx ON calendar_sources(connection_id, calendar_id)`,
  // Schema v102: stealth as a runtime switch. `site_settings` is the admin console's one-row
  // table for it; `user_settings.stealth_cleared_at` records that an account was found to be
  // allowed in, so the Clerk lookup behind that answer runs once per account.
  `CREATE TABLE IF NOT EXISTS site_settings (id integer PRIMARY KEY DEFAULT 1, stealth_enabled boolean, stealth_since timestamptz, updated_at timestamptz NOT NULL DEFAULT now(), updated_by text, CONSTRAINT site_settings_single_row CHECK (id = 1))`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS stealth_cleared_at timestamptz`,
  // Schema v103: `page_views.is_internal`, Orbit's own traffic (admins, the showcase account,
  // and browsers an admin opted out). No backfill: the read side also excludes admin user ids
  // at query time, which covers every row from before this column without the migration
  // having to know ADMIN_USER_IDS. The index lives in the template (step 4 of applySchema).
  `ALTER TABLE page_views ADD COLUMN IF NOT EXISTS is_internal boolean NOT NULL DEFAULT false`,
  // Schema v104: user_settings.openrouter_api_key_encrypted — a person's own OpenRouter key,
  // the BYOK path P3 of the integrations dialog simplification turns into a one-click
  // connect. OpenRouter is never a managed provider (Orbit holds no key for it), so this
  // column only ever holds a key the account saved itself.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS openrouter_api_key_encrypted text`,
  // Schema v105: usage_events.cost_source — distinguishes a provider-reported cost
  // (OpenRouter's `usage.cost`) from Orbit's own `ai-pricing.ts` estimate, since
  // `ai-pricing.ts` has no OpenRouter slugs at all and blending the two figures in one
  // column with no source would make that gap invisible.
  `ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS cost_source text NOT NULL DEFAULT 'estimated'`,
  // Schema v108: user_settings.timeline_backfill_enabled defaults to 1 instead of 0.
  // Deriving LinkedIn timeline events used to be opt-in (audit A6, a checkbox on the import
  // card); the owner decided it should just happen, so the checkbox is gone
  // (src/components/imports/timeline-backfill-toggle.tsx deleted) and the column is now an
  // operator-only kill switch with no UI. This DOES start spending each account's own AI
  // budget (one model call per qualifying conversation, capped at
  // RATE_LIMITS.timelineBackfillDaily a day) without asking — that is the point, not a bug
  // to revert.
  //
  // `alters` runs in FULL on every sweep — every future SCHEMA_VERSION bump or fingerprint
  // change re-runs this same list — so a bare `UPDATE ... WHERE timeline_backfill_enabled =
  // 0` would silently re-flip an operator's deliberate kill switch back to 1 the next time
  // anyone bumps the schema, resuming that account's AI spend behind their back. That is
  // exactly the failure v73's `ai_model` migration above guards against with
  // `ai_model_migrated_from IS NULL`, so this follows the same marker-column shape:
  // `timeline_backfill_forced_on` records "this row has already been force-flipped once"
  // and is born DEFAULT 1 for every row created from here on, so the one-shot UPDATE below
  // can never match a fresh row either. Re-running this block is then a genuine no-op: the
  // ADD COLUMN no-ops (column exists), the UPDATE matches nothing (every row is marked),
  // and the SET DEFAULT no-ops (already 1).
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS timeline_backfill_forced_on integer NOT NULL DEFAULT 0`,
  `UPDATE user_settings SET timeline_backfill_enabled = 1, timeline_backfill_forced_on = 1 WHERE timeline_backfill_forced_on = 0`,
  `ALTER TABLE user_settings ALTER COLUMN timeline_backfill_forced_on SET DEFAULT 1`,
  `ALTER TABLE user_settings ALTER COLUMN timeline_backfill_enabled SET DEFAULT 1`,
  // Schema v109: `site_settings.waitlist_demo_enabled`. Null (never set) reads as on, so no
  // backfill: the demo stays up until an admin takes it down from the waitlist admin page.
  `ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS waitlist_demo_enabled boolean`,
  // Schema v134: the feature poll's star budgets. Null on older votes, which read as the whole
  // base budget on their `option_id` — no backfill needed.
  `ALTER TABLE waitlist_poll_votes ADD COLUMN IF NOT EXISTS stars jsonb`,
  // Schema v117: learned brand colors for companies and schools outside the curated table.
  `CREATE TABLE IF NOT EXISTS org_brand_colors (name_key text NOT NULL, kind text NOT NULL, name text NOT NULL, hex text, domain text, source text NOT NULL, resolved_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS org_brand_colors_key_uidx ON org_brand_colors(name_key, kind)`,
  // Schema v133: the staggered work-history re-check schedule and its per-account switch.
  // NULL due = never checked = due now; the sweep orders NULLs first, closest people first.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS work_history_due_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS contacts_work_history_due_idx ON contacts(user_id, work_history_due_at) WHERE linkedin_url IS NOT NULL`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS work_history_auto_enabled integer NOT NULL DEFAULT 1`,
  // Schema v145: email insights — opt-in switch, watermark, and schedule/lease per account.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS email_intel_enabled integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS email_intel_cursor_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS email_intel_next_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS linkedin_refresh_interval_days integer`,
  // Schema v133: Radar's nightly schedule, lease and pause flag for each account.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_next_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_lease_until timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_last_run_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_paused integer NOT NULL DEFAULT 0`,
  // Schema v135: the Radar flagship. A database the v133 template built has `recommendations`
  // without these columns and the v1 live index, whose predicate leaves out `auto_applied`.
  // The v1 index is dropped here, before the template's indexes run, so the v2 one replaces it.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_model jsonb`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_autopilot jsonb NOT NULL DEFAULT '{}'`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_capture_linkedin_activity integer NOT NULL DEFAULT 0`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_digest_enabled integer NOT NULL DEFAULT 1`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_digest_tz text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_digest_last_week text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_digest_unsub_token_hash text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS bluesky_handle text`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS mastodon_acct text`,
  // Schema v185: a name read from a handle, and whether it is a weak guess (`@/lib/contact-name-guess`).
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS name_guess jsonb`,
  // Schema v258: how Cosmo says the name, Orbit's guess (`@/lib/voice/say-as`).
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS name_pronunciation jsonb`,
  // Schema v240: where each sourced contact field came from (`@/lib/contact-fields`).
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS field_sources jsonb`,
  // Schema v186: what the person typed during a recorded meeting, kept with it (/meetings).
  `ALTER TABLE meeting_sessions ADD COLUMN IF NOT EXISTS user_notes text`,
  // Schema v187: web vitals on the first view, last-touch attribution, Resend engagement.
  `ALTER TABLE page_views ADD COLUMN IF NOT EXISTS lcp_ms integer`,
  `ALTER TABLE page_views ADD COLUMN IF NOT EXISTS inp_ms integer`,
  `ALTER TABLE page_views ADD COLUMN IF NOT EXISTS cls_milli integer`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS last_touch_source text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS last_touch_medium text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS last_touch_campaign text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS last_touch_landing_path text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS last_touch_at timestamptz`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS delivered_at timestamptz`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS opened_at timestamptz`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS clicked_at timestamptz`,
  // Schema v245: a sequence's follow-ups reply in the first email's thread.
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS rfc_message_id text`,
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS provider_thread_id text`,
  // Schema v248: learning the edits a user keeps making (draft_edits is in the DDL template).
  `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS ai_body text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS writing_edit_lessons text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS writing_edit_lessons_updated_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS outreach_messages_delivery_idx ON outreach_messages(delivery_id) WHERE delivery_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS metrics_daily (day date NOT NULL, metric text NOT NULL, dim text NOT NULL DEFAULT '', value bigint NOT NULL, computed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (day, metric, dim))`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS base_score integer`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS ai_delta integer`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS ai_angle text`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS draft jsonb`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS first_seen_at timestamptz`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS last_seen_at timestamptz`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS seen_count integer NOT NULL DEFAULT 0`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS acted_at timestamptz`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS outcome_at timestamptz`,
  `DROP INDEX IF EXISTS recommendations_live_uidx`,
  // Schema v170: guest "Look up" now files its briefs in ai_result_cache with Find people's
  // research, so the table v169 created holds nothing anything reads — only short-lived
  // copies of web lookups, re-runnable on demand. Dropped rather than left behind unpurged.
  `DROP TABLE IF EXISTS guest_profiles`,
  // Schema v136: what autopilot scheduled for a card, so its Undo reverses exactly that.
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS autopilot jsonb`,
  // Schema v143: user_settings.radar_apollo_cursor, the cursor for a Radar-owned Apollo
  // re-check that was never built. #371 took it out of the code first, so the deployment
  // still serving while this runs never selects it (the wispr_api_key_encrypted precedent, v89).
  `ALTER TABLE user_settings DROP COLUMN IF EXISTS radar_apollo_cursor`,
  // Schema v146 (first claimed 140): email_sends, the person-to-person outbox (direct email P1),
  // plus the signature and default sending mailbox on user_settings.
  `CREATE TABLE IF NOT EXISTS email_sends (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, provider text NOT NULL, from_email text NOT NULL, from_name text, to_emails jsonb NOT NULL, cc jsonb NOT NULL DEFAULT '[]'::jsonb, bcc jsonb NOT NULL DEFAULT '[]'::jsonb, subject text NOT NULL, body_text text NOT NULL, body_html text, contact_ids jsonb NOT NULL DEFAULT '[]'::jsonb, origin text NOT NULL, origin_ref text, idempotency_key text, status text NOT NULL DEFAULT 'queued', send_at timestamptz NOT NULL, sent_at timestamptz, attempts integer NOT NULL DEFAULT 0, claimed_by uuid, lease_until timestamptz, last_error text, failure_kind text, rfc_message_id text NOT NULL, provider_message_id text, provider_thread_id text, in_reply_to_send_id uuid, in_reply_to_rfc_id text, attachments jsonb NOT NULL DEFAULT '[]'::jsonb, dismissed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE UNIQUE INDEX IF NOT EXISTS email_sends_idempotency_uidx ON email_sends(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND (status IN ('queued','sending','sent') OR failure_kind = 'ambiguous')`,
  `CREATE INDEX IF NOT EXISTS email_sends_due_idx ON email_sends(send_at) WHERE status = 'queued'`,
  `CREATE INDEX IF NOT EXISTS email_sends_user_created_idx ON email_sends(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS email_sends_user_status_idx ON email_sends(user_id, status)`,
  `CREATE INDEX IF NOT EXISTS email_sends_contact_ids_idx ON email_sends USING gin (contact_ids)`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS email_signature_text text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS email_signature_html text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS default_send_provider text`,
  // Schema v244: the writing style profile learned from sent mail.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS writing_style_profile text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS writing_style_profile_updated_at timestamptz`,
  // Schema v265: telling the person's own words from Orbit's drafts (draft_fingerprints is in the
  // DDL template). After email_sends above, which older databases get from this list.
  `ALTER TABLE interactions ADD COLUMN IF NOT EXISTS own_words boolean`,
  `ALTER TABLE email_sends ADD COLUMN IF NOT EXISTS own_words boolean`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS own_words_since timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS writing_style_profile_auto boolean NOT NULL DEFAULT false`,
  // Schema v147: the relationship engine. Tables are in the template; these are the columns
  // it adds to tables that older databases already have.
  `ALTER TABLE action_items ADD COLUMN IF NOT EXISTS owed_by text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS relationship_engine_enabled integer NOT NULL DEFAULT 1`,
  // Schema v148: sender labels the owner picked as "me" in chat exports (WhatsApp has no "Me").
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS chat_self_names jsonb NOT NULL DEFAULT '[]'`,
  // Schema v208 (FIX_PLAN 3.5 / 3.6): hash-bound credit-email unsubscribe (audit L-05), Clerk
  // user.updated ordering (L-07), and interest-list tokens hashed at rest (L-05). The plaintext
  // token columns become nullable; `backfillInterestListTokens` moves old rows over in place.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS credit_email_unsub_token_hash text`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS clerk_user_updated_at timestamptz`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS unsubscribe_token_hash text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS unsubscribe_token_encrypted text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS share_token_hash text`,
  `ALTER TABLE interest_list_signups ADD COLUMN IF NOT EXISTS share_token_encrypted text`,
  `ALTER TABLE interest_list_signups ALTER COLUMN unsubscribe_token DROP NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_unsub_hash_uidx ON interest_list_signups(unsubscribe_token_hash)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS interest_list_signups_share_hash_uidx ON interest_list_signups(share_token_hash)`,
  `ALTER TABLE user_recruiter_links ADD COLUMN IF NOT EXISTS role_interviewing_for text`,
  `CREATE TABLE IF NOT EXISTS recruiter_contact_unlocks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    recruiter_id uuid NOT NULL REFERENCES recruiters(id) ON DELETE CASCADE,
    cost_credits integer NOT NULL DEFAULT 1,
    unlocked_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS recruiter_contact_unlocks_user_idx ON recruiter_contact_unlocks(user_id)`,
  `CREATE INDEX IF NOT EXISTS recruiter_contact_unlocks_recruiter_idx ON recruiter_contact_unlocks(recruiter_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS recruiter_contact_unlocks_user_recruiter_uidx ON recruiter_contact_unlocks(user_id, recruiter_id)`,
  // Schema v218 (renumbered from 209): Radar flagship redesign — active projects extraction (user_projects table), daily 5am local-time
  // runner toggle (user_settings.radar_daily_enabled, radar_auto_projects, radar_discovery_enabled),
  // prospective people discovery (recommendations.discovered_person), and 1-click calendar invites
  // (recommendations.suggested_calendar_invite).
  `CREATE TABLE IF NOT EXISTS user_projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, title text NOT NULL, summary text, topics jsonb NOT NULL DEFAULT '[]'::jsonb, status text NOT NULL DEFAULT 'active', detected_from text NOT NULL, source_refs jsonb NOT NULL DEFAULT '[]'::jsonb, confidence integer NOT NULL DEFAULT 80, last_activity_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS user_projects_user_status_idx ON user_projects(user_id, status)`,
  `CREATE INDEX IF NOT EXISTS user_projects_user_activity_idx ON user_projects(user_id, last_activity_at)`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_daily_enabled integer NOT NULL DEFAULT 1`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_auto_projects integer NOT NULL DEFAULT 1`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS suggested_calendar_invite jsonb`,
  // Schema v224 (built as 221): Radar revision foundations (docs/superpowers/specs/2026-11-10-radar-analyst-design.md).
  // radar_opportunities and push_subscriptions are new tables (created from the template);
  // these are the two user_settings columns for older databases.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_web_next_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_moment_last_day text`,
  // Schema v225: Radar is off until the person turns it on (null = never turned on).
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_enabled_at timestamptz`,
  // Schema v228: when the person last opened /radar (the nav pulse's "new since").
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_opened_at timestamptz`,
  // Schema v231: how far a Radar run is (Refresh now's progress bar).
  `ALTER TABLE radar_runs ADD COLUMN IF NOT EXISTS stage text`,
  `ALTER TABLE radar_runs ADD COLUMN IF NOT EXISTS progress integer NOT NULL DEFAULT 0`,
  `ALTER TABLE radar_runs ADD COLUMN IF NOT EXISTS detail text`,
  // Schema v234: the same-day Radar email's off switch.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_moment_email_enabled integer NOT NULL DEFAULT 1`,
  // Schema v239 (Radar PR 12b): what Radar's revision retired. Children first, for the FKs.
  `DROP TABLE IF EXISTS external_item_companies`,
  `DROP TABLE IF EXISTS external_items`,
  `DROP TABLE IF EXISTS external_sources`,
  `ALTER TABLE recommendations DROP COLUMN IF EXISTS discovered_person`,
  `ALTER TABLE user_settings DROP COLUMN IF EXISTS radar_discovery_enabled`,
  // Schema v237 (cut from #609): reminder priority — priority, category, timing_rationale and importance_reason
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal'`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'action_item'`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS timing_rationale text`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS importance_reason text`,
  `CREATE INDEX IF NOT EXISTS reminders_user_priority_idx ON reminders (user_id, priority, status)`,
  `ALTER TABLE suggested_reminders ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal'`,
  `ALTER TABLE suggested_reminders ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'action_item'`,
  `ALTER TABLE suggested_reminders ADD COLUMN IF NOT EXISTS timing_rationale text`,
  `ALTER TABLE suggested_reminders ADD COLUMN IF NOT EXISTS importance_reason text`,
  `CREATE INDEX IF NOT EXISTS suggested_reminders_user_priority_idx ON suggested_reminders (user_id, priority, status)`,
  // Schema v237: goal progress
  `ALTER TABLE user_goals ADD COLUMN IF NOT EXISTS progress text`,
  `ALTER TABLE user_goals ADD COLUMN IF NOT EXISTS category text`,
  `ALTER TABLE user_goals ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,
  // LinkedIn deep read PR 2 (schema 247): how you met and the kind of relationship, each quoted.
  `ALTER TABLE relationship_digests ADD COLUMN IF NOT EXISTS origin jsonb`,
  `ALTER TABLE relationship_digests ADD COLUMN IF NOT EXISTS relationship jsonb`,
  // Schema v251: Radar v2 opportunity engine.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_steering jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS secondary_contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS play_type text`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS play_state jsonb`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS pinned_until timestamptz`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS base_score integer`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS ai_delta integer`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS bucket text`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS play_type text`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS ai_note jsonb`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS draft jsonb`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS inputs_hash text`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS first_seen_at timestamptz`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS last_seen_at timestamptz`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS seen_count integer NOT NULL DEFAULT 0`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS acted_at timestamptz`,
  `ALTER TABLE radar_opportunities ADD COLUMN IF NOT EXISTS outcome_at timestamptz`,
  // Schema v257: Radar v3 dirty triggers, digest needs/offers, and async analyst dossier hash.
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_dirty_at timestamptz`,
  `ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS radar_dirty_contact_ids jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE relationship_digests ADD COLUMN IF NOT EXISTS needs jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE relationship_digests ADD COLUMN IF NOT EXISTS offers jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS dossier_hash text`,
  // Schema v262: avatar refresh cadence, exponential miss backoff, and partial due indexes.
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS profile_image_due_at timestamptz`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS profile_image_misses integer NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS contacts_avatar_due_idx ON contacts(user_id, profile_image_due_at) WHERE profile_image_source IS DISTINCT FROM 'upload'`,
  `ALTER TABLE linkedin_avatars ADD COLUMN IF NOT EXISTS next_check_at timestamptz`,
  `ALTER TABLE linkedin_avatars ADD COLUMN IF NOT EXISTS check_misses integer NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS linkedin_avatars_next_check_idx ON linkedin_avatars(next_check_at) WHERE blocked_at IS NULL`,
  `ALTER TABLE email_avatars ADD COLUMN IF NOT EXISTS next_check_at timestamptz`,
  `ALTER TABLE email_avatars ADD COLUMN IF NOT EXISTS check_misses integer NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS email_avatars_next_check_idx ON email_avatars(next_check_at) WHERE blocked_at IS NULL`,
  // One-time seed of due dates for already-checked rows (NULL remains "due immediately").
  `UPDATE contacts SET profile_image_due_at = profile_image_checked_at + interval '14 days' WHERE profile_image_due_at IS NULL AND profile_image_checked_at IS NOT NULL AND (profile_image_url IS NULL OR btrim(profile_image_url) = '' OR profile_image_url LIKE 'orbit:no-photo:%' OR profile_image_url LIKE '%static.licdn.com/aero%')`,
  `UPDATE linkedin_avatars SET next_check_at = resolved_at + CASE WHEN image_url IS NULL THEN interval '14 days' ELSE interval '180 days' END WHERE next_check_at IS NULL AND blocked_at IS NULL`,
  `UPDATE email_avatars SET next_check_at = resolved_at + CASE WHEN image_url IS NULL THEN interval '14 days' ELSE interval '180 days' END WHERE next_check_at IS NULL AND blocked_at IS NULL`,
];

/**
 * Applies the bootstrap DDL in an order that cannot fail on an older database:
 *
 *   1. the template's CREATE TABLEs        (new tables, all columns, fresh databases)
 *   2. the template's ALTER TABLEs         (rare; columns the template itself adds)
 *   3. `alters`, in list order             (columns and indexes for older databases)
 *   4. everything else in the template     (indexes, which may name altered columns)
 *
 * The template used to run top to bottom, so `CREATE INDEX contacts_user_x_idx ON
 * contacts(x_handle)` ran before `alters` added `x_handle` to a pre-existing table. The
 * statement failed, the sweep carried on, the version was recorded anyway, and the index
 * has been silently missing from production since August 2026. Now: columns first, and
 * every real failure is returned rather than only logged.
 */
/**
 * #184 (never merged; its schema 56) created a different `calendar_events` — keyed by provider
 * and `external_id` — on any database a preview of it migrated. `CREATE TABLE IF NOT EXISTS`
 * would then keep that one, every index on `source_id`/`start_at` would fail, and the build
 * would refuse to deploy. Set it aside first: renamed, not dropped — nothing reads it, but
 * deleting someone's rows is not a migration's call. Its indexes keep names ours never use.
 * Exported for `smoke-calendar-events`.
 */
export async function setAsideAbandonedCalendarEvents(run: StatementRunner, failed: SchemaFailure[]): Promise<void> {
  let legacy = false;
  try {
    legacy =
      rowsOf<unknown>(
        await run(
          `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'calendar_events' AND column_name = 'external_id'`
        )
      ).length > 0;
  } catch {
    return;
  }
  if (legacy) await runStatements(run, ["ALTER TABLE calendar_events RENAME TO calendar_events_abandoned_v56"], "DDL", failed);
}

async function applySchema(run: StatementRunner, failed: SchemaFailure[]): Promise<void> {
  await setAsideAbandonedCalendarEvents(run, failed);
  const statements = DDL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  // Classify on the statement with its leading `--` comments stripped, not on its raw text.
  // Splitting on `;` leaves any comment block that introduces a statement attached to the
  // FRONT of it, so a CREATE TABLE with an explanation above it did not look like a CREATE
  // TABLE and fell through to `rest` — which runs after `alters`. The first ALTER naming
  // such a table then failed on a fresh database with "relation does not exist", and since
  // the version is only recorded on zero failures (see `sweep`), every boot re-ran the
  // whole sweep and the app got slower on every request until it timed out. Only the
  // ORDER changes here; each statement still executes with its comments attached.
  // `scripts/smoke-schema-ddl.ts` asserts no CREATE TABLE can hide in `rest` again.
  const body = (s: string) => s.replace(/^(?:\s*--[^\n]*\n)+/, "");
  const tables = statements.filter((s) => /^CREATE TABLE/i.test(body(s)));
  const columns = statements.filter((s) => /^ALTER TABLE/i.test(body(s)));
  const rest = statements.filter((s) => !/^(CREATE TABLE|ALTER TABLE)/i.test(body(s)));
  await runStatements(run, tables, "DDL", failed);
  await runStatements(run, columns, "DDL", failed);
  await runStatements(run, alters, "alters", failed);
  await runStatements(run, rest, "DDL", failed);
}

async function migrateNeon(sql: ReturnType<typeof neon>): Promise<SchemaFailure[]> {
  const failed: SchemaFailure[] = [];
  const run: StatementRunner = (statement) => sql.query(statement);
  await applySchema(run, failed);
  await migratePgvector(run);
  await applyScaleSchema(run, failed);
  return failed;
}

/**
 * Move an unopenable local PGlite directory aside so a fresh one can be created.
 * Returns the new path, or null if it could not be moved (in which case the caller should
 * surface the original open error rather than pretend it recovered).
 */
function quarantineDataDir(dataDir: string): string | null {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const quarantined = `${dataDir}-corrupt-${stamp}`;
    fs.renameSync(dataDir, quarantined);
    return quarantined;
  } catch {
    return null;
  }
}

async function ensureReady(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();

  if (databaseUrl) {
    if (!globalForDb.orbitNeonSql) {
      globalForDb.orbitNeonSql = neon(databaseUrl);
    }
    return;
  }

  if (!globalForDb.orbitPglite) {
    // `ORBIT_PGLITE_DIR` lets the smoke harness point every script at a throwaway
    // directory: PGlite is single-writer, and a dev server on `.data/pglite` must never
    // share it with a test. Unset in normal development.
    const dataDir = process.env.ORBIT_PGLITE_DIR || path.join(process.cwd(), ".data", "pglite");
    fs.mkdirSync(dataDir, { recursive: true });
    // Absolute string path — requires serverExternalPackages for @electric-sql/pglite.
    // `pg_trgm` has to be supplied at construction: PGlite loads extension bundles when the
    // instance is built, not on demand from `CREATE EXTENSION`. This is what gives local dev
    // the same fuzzy search as production. A vector build exists upstream only as a separate
    // package (`@electric-sql/pglite-pgvector`) pinned to a newer PGlite than the one this
    // project has installed; it is not installed here, so local vector search uses the JS
    // fallback instead.
    const { PGlite: PGliteClient } = await import("@electric-sql/pglite");
    const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
    const open = () =>
      PGliteClient.create({ dataDir, extensions: { pg_trgm } });

    try {
      globalForDb.orbitPglite = await open();
    } catch (err) {
      // A local PGlite directory that will not open is not recoverable: the failure is a
      // bare WASM `Aborted()` with no diagnostics, and `pg_resetwal` is not available. It
      // happens when two processes write the directory at once (`next dev` plus a build or
      // a script) or when one exits without checkpointing, and until now it bricked local
      // development until someone deleted the directory by hand — with the real cause
      // buried under a stack trace that points at `PGlite.create`.
      //
      // So: quarantine it and start again. The directory is gitignored local fixture data,
      // it is already unreadable, and the schema is reapplied below automatically. Moved
      // rather than deleted, because it costs nothing to keep and the alternative is
      // destroying something on the user's behalf without being asked.
      const quarantined = quarantineDataDir(dataDir);
      if (!quarantined) throw err;

      console.error(
        `[orbit] Local database at ${dataDir} could not be opened and has been reset.\n` +
          `[orbit] The unreadable copy is at ${quarantined}.\n` +
          `[orbit] This is almost always two processes writing it at once — a build or a ` +
          `tsx script running while 'next dev' is up. Stop the dev server first.`
      );

      fs.mkdirSync(dataDir, { recursive: true });
      // The replacement directory is empty, so the DDL sweep has to run against it even if
      // an earlier open in this same process already marked the schema reconciled.
      schemaReconciled = undefined;
      globalForDb.orbitPglite = await open();
    }
    simulateNetworkLatency(globalForDb.orbitPglite);
  }

  globalForDb.orbitDrizzlePglite ??= (await import("drizzle-orm/pglite")).drizzle;
  await globalForDb.orbitPglite.waitReady;
}

/**
 * LOCAL MEASUREMENT ONLY: `ORBIT_SIM_DB_LATENCY_MS=20` makes every PGlite statement wait
 * that long before it runs, the way each neon-http statement in production is its own
 * HTTPS round trip. Local PGlite answers in microseconds, so without this a page that
 * awaits eight queries one after another is exactly as fast as one that runs them all at
 * once — and the difference is the whole cost of a slow page in production. With it, a
 * loader's wall time is roughly (sequential depth × latency), which is what
 * `scripts/smoke-page-depth.ts` and `scripts/dev/nav-timing.mjs` measure.
 *
 * The delay is applied before the statement is queued, so concurrent statements wait in
 * parallel just as concurrent HTTPS requests would. Never reachable in production: this is
 * the PGlite branch, which only runs without a `DATABASE_URL`.
 */
function simulateNetworkLatency(client: PGlite) {
  const ms = Number(process.env.ORBIT_SIM_DB_LATENCY_MS);
  if (!Number.isFinite(ms) || ms <= 0) return;
  const marked = client as PGlite & { orbitSimLatency?: boolean };
  if (marked.orbitSimLatency) return;
  marked.orbitSimLatency = true;
  const query = client.query.bind(client);
  const sleep = () => new Promise((resolve) => setTimeout(resolve, ms));
  client.query = (async (...args: Parameters<PGlite["query"]>) => {
    await sleep();
    return query(...args);
  }) as PGlite["query"];
}

/**
 * Flush and release the local PGlite instance.
 *
 * MUST be called before `process.exit()` by any script that writes to the local database.
 *
 * Scripts here exit with an explicit `process.exit(0)` (importing `next/server` anywhere
 * in the graph keeps the event loop alive, so draining is not an option). That terminates
 * the process without letting embedded Postgres checkpoint, which leaves `global/pg_control`
 * pointing at an older redo position than the WAL actually contains. The next open then
 * fails inside the WASM build with a bare `Aborted()` and no diagnostics, and there is no
 * `pg_resetwal` to repair it — the data directory is simply gone. That has happened once
 * already; it costs the whole local dev database.
 *
 * No-op against Neon: there is no local instance to close.
 */
export async function closeDb(): Promise<void> {
  const pglite = globalForDb.orbitPglite;
  if (!pglite) return;
  try {
    await pglite.close();
  } catch {
    // Already closed, or never finished opening. Nothing useful to do here.
  }
  globalForDb.orbitPglite = undefined;
  globalForDb.orbitDrizzle = undefined;
  globalForDb.orbitReady = undefined;
}

async function ready(): Promise<void> {
  if (!globalForDb.orbitReady) {
    globalForDb.orbitReady = ensureReady().catch((err) => {
      globalForDb.orbitReady = undefined;
      throw err;
    });
  }
  await globalForDb.orbitReady;
}

/** How long a builder may hold the migration lease before another may steal it. */
const MIGRATION_LEASE_MS = 5 * 60 * 1000;
/** How long `scripts/migrate.ts` waits for another builder's lease before sweeping anyway. */
export const BUILD_MIGRATION_LOCK_WAIT_MS = 3 * 60 * 1000;
/**
 * How long a runtime cold start (`getDb()`) waits. Pages stop at 60 s, so the build wait
 * would kill the request; on timeout the runtime path does NOT sweep — the holder is
 * migrating, and racing it is what the lease prevents.
 */
export const RUNTIME_MIGRATION_LOCK_WAIT_MS = 20 * 1000;
const MIGRATION_LOCK_POLL_MS = 2000;

/**
 * Serialises the DDL sweep across concurrent builders.
 *
 * NOT `pg_advisory_lock`. That is the obvious answer and it is wrong here: an advisory lock
 * is scoped to a *session*, and on `neon-http` every statement is its own HTTPS request with
 * no session behind it, so the lock would be released the instant the statement returned.
 * `pg_advisory_xact_lock` fails for the same reason — each statement is its own transaction.
 * What works over a sessionless driver is a lease row, which is what this is.
 *
 * Why it is needed at all: the statements are individually idempotent, but two of the
 * sequences are not safe to interleave. `migratePgvector` adds a column and then builds an
 * HNSW index over it, and the embeddings dedupe deletes duplicate rows and then builds a
 * unique index over what is left — one builder deleting while another indexes is a failed
 * build at best. Two builds racing is not hypothetical: a production deploy and a preview
 * build, or two pushes in a minute, both call this.
 *
 * Never fails the caller. If the lease is not won within `options.waitMs`, `options.onTimeout`
 * decides: the build sweeps anyway (the pre-lease behaviour — a lock that can turn a deploy
 * into a hard failure when a previous builder died holding it would be a worse trade than the
 * race it prevents), a runtime cold start serves without sweeping.
 */
async function withMigrationLock<T>(
  run: StatementRunner,
  body: () => Promise<T>,
  options: { waitMs: number; onTimeout: () => Promise<T> }
): Promise<T> {
  // The lease table has to exist before the sweep that creates every other table, so it is
  // created here rather than in the DDL. Concurrent `CREATE TABLE IF NOT EXISTS` can still
  // raise a duplicate-key error from the catalog insert; that means it exists, which is all
  // we wanted.
  const holder = randomUUID();
  let held = false;
  try {
    await run(
      `CREATE TABLE IF NOT EXISTS schema_migration_lock (
         id integer PRIMARY KEY DEFAULT 1,
         holder text NOT NULL,
         acquired_at timestamptz NOT NULL DEFAULT now(),
         expires_at timestamptz NOT NULL,
         CONSTRAINT schema_migration_lock_single_row CHECK (id = 1)
       )`
    );
  } catch {
    // Already there, or raced. Either way the acquire below is the real test.
  }

  const deadline = Date.now() + options.waitMs;
  while (Date.now() < deadline) {
    try {
      // Wins only when the row is absent or the previous holder's lease has expired. The
      // WHERE on the DO UPDATE is what makes this a lock rather than a last-writer-wins
      // stamp: a live lease makes the upsert affect no rows, so RETURNING is empty.
      const result = await run(
        `INSERT INTO schema_migration_lock (id, holder, acquired_at, expires_at)
         VALUES (1, '${holder}', now(), now() + interval '${MIGRATION_LEASE_MS} milliseconds')
         ON CONFLICT (id) DO UPDATE
           SET holder = EXCLUDED.holder,
               acquired_at = EXCLUDED.acquired_at,
               expires_at = EXCLUDED.expires_at
           WHERE schema_migration_lock.expires_at < now()
         RETURNING holder`
      );
      if (rowsOf<{ holder: string }>(result).length > 0) {
        held = true;
        break;
      }
    } catch (err) {
      // Cannot even attempt the lease. Proceeding unlocked is the old behaviour, and the
      // sweep is idempotent; blocking the build over the lock itself is the worse failure.
      console.warn("[db] migration lease unavailable; sweeping without it\n", err);
      return body();
    }
    await new Promise((resolve) => setTimeout(resolve, MIGRATION_LOCK_POLL_MS));
  }

  if (!held) return options.onTimeout();

  try {
    return await body();
  } finally {
    try {
      // Scoped to our own holder id: if our lease expired and someone else took it, this
      // must not release theirs.
      await run(
        `DELETE FROM schema_migration_lock WHERE id = 1 AND holder = '${holder}'`
      );
    } catch {
      // The lease expires on its own. Nothing here is worth failing a build over.
    }
  }
}

export type SchemaReconcileResult = {
  version: number;
  /** False when the recorded version already matched and nothing ran. */
  applied: boolean;
  failed: SchemaFailure[];
  /** True when a runtime caller gave up on another holder's lease and did not sweep. */
  lockTimedOut?: boolean;
};

export type ReconcileOptions = {
  /** Default BUILD_MIGRATION_LOCK_WAIT_MS. */
  lockWaitMs?: number;
  /** When another holder keeps the lease past `lockWaitMs`: "sweep" (build, default) or "skip" (runtime). */
  onLockTimeout?: "sweep" | "skip";
  /**
   * Run the sweep even when the recorded version says this build is current, or older than the
   * database. For PREVIEW builds only (`scripts/migrate.ts`): previews share one database, so a
   * sibling branch's higher stamp makes `isSchemaCurrent` skip this branch's DDL under the
   * never-downgrade rule, and the build then fails its coverage check ("column missing after
   * migrate"): 13 of 100 deployments in Nov 2026. Safe because every statement is idempotent
   * and `recordSchemaVersion` still never lowers the stamp. Never set by a runtime boot.
   */
  force?: boolean;
};

/**
 * Brings the connected database up to `SCHEMA_VERSION`, or confirms it already is.
 *
 * The whole sweep is idempotent, but "idempotent" is not "free": on `neon-http` every
 * statement is a separate HTTPS request, so replaying ~165 of them is the single largest
 * cost in a cold start. Confirm the recorded version first and skip the lot when it
 * already matches. A version behind this build — or any error reading it — takes the full pass; a version ahead of it (a rollback) is left alone.
 *
 * The version is recorded ONLY when nothing failed. A sweep that logged a failure and
 * recorded the version anyway is how an index went missing from production for a month
 * unnoticed; leaving the version behind instead keeps `/api/health` reporting
 * `schema_mismatch` until someone looks. The build-time migration (`scripts/migrate.ts`)
 * runs this ahead of `next build` and refuses to deploy on any failure, so in practice a
 * runtime boot only ever sees the no-op path.
 */
export async function reconcileSchema(options: ReconcileOptions = {}): Promise<SchemaReconcileResult> {
  await ready();
  const neonSql = globalForDb.orbitNeonSql;
  const run: StatementRunner = neonSql
    ? (statement) => neonSql.query(statement)
    : (statement) => globalForDb.orbitPglite!.query(statement);

  // Every cold start lands here before its first real query, so the common case — the build
  // already migrated — has to be ONE round trip, not three.
  if (!options.force && (await schemaIsCurrentFast(run))) {
    return { version: SCHEMA_VERSION, applied: false, failed: [] };
  }

  // Awaited before `force` is consulted: it also creates `schema_migrations`, which the
  // version stamp below needs even on a database that has never been swept.
  const current = await schemaIsCurrent(run);
  if (current && !options.force) {
    // pgvector/pg_trgm availability lives in module state, not in the database, so it
    // still has to be established on a boot that skips the DDL.
    await detectExtensions(run);
    return { version: SCHEMA_VERSION, applied: false, failed: [] };
  }

  const lockWaitMs = options.lockWaitMs ?? BUILD_MIGRATION_LOCK_WAIT_MS;
  const sweep = async (): Promise<SchemaReconcileResult> => {
    // Re-check inside the lock. Whoever held it before us may have just finished the very
    // sweep we were about to run — this is the whole reason the lock is worth taking.
    if (!options.force && (await schemaIsCurrent(run))) {
      await detectExtensions(run);
      return { version: SCHEMA_VERSION, applied: false, failed: [] };
    }

    const failed = neonSql
      ? await migrateNeon(neonSql)
      : await migratePglite(globalForDb.orbitPglite!);
    for (const f of failed) {
      console.error(`[db] DDL statement failed: ${f.statement}\n`, f.message);
    }
    if (failed.length === 0) await recordSchemaVersion(run);
    return { version: SCHEMA_VERSION, applied: true, failed };
  };

  return withMigrationLock(run, sweep, {
    waitMs: lockWaitMs,
    onTimeout: async () => {
      if ((options.onLockTimeout ?? "sweep") === "sweep") {
        console.warn(`[db] another builder has held the migration lease for ${lockWaitMs}ms; sweeping anyway`);
        return sweep();
      }
      console.warn(`[db] migration lease busy for ${lockWaitMs}ms; serving without sweeping while the holder migrates`);
      await detectExtensions(run);
      return { version: SCHEMA_VERSION, applied: false, failed: [], lockTimedOut: true };
    },
  });
}

function startSchemaReconcile(): Promise<void> {
  if (!schemaReconciled) {
    schemaReconciled = reconcileSchema({ lockWaitMs: RUNTIME_MIGRATION_LOCK_WAIT_MS, onLockTimeout: "skip" })
      .then(() => undefined)
      .catch((err) => {
        schemaReconciled = undefined;
        throw err;
      });
  }
  return schemaReconciled;
}

/**
 * COLD START: begin the schema check the moment this module loads in a production server,
 * not when the first query asks for it. A new instance evaluates this module partway
 * through loading the route, and still has the rest of the route's modules and the render
 * up to its first `getDb()` ahead of it; the check's round trip — on a cold instance also
 * the TLS handshake to Neon, and a suspended Neon compute waking — overlaps that work
 * instead of queueing behind it. It is the very promise `getDb()` awaits, so nothing runs
 * twice, and a failure only clears it for `getDb()` to retry as before.
 *
 * Neon only (PGlite is single-writer and opens a directory; it waits for a real caller),
 * inside a Next server only (scripts import this module and must not touch the network on
 * import), and never while `next build` collects pages.
 */
if (
  process.env.DATABASE_URL?.trim() &&
  process.env.NEXT_RUNTIME === "nodejs" &&
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PHASE !== "phase-production-build"
) {
  startSchemaReconcile().catch(() => undefined);
}

export async function getDb(): Promise<Db> {
  await ready();
  await startSchemaReconcile();

  // In dev the wrapper is rebuilt per call so schema HMR picks up new relations. In
  // production the schema cannot change under us, and `getDb()` is called dozens of times
  // per request — each rebuild reconstructs the relational query metadata from `schema`.
  if (process.env.NODE_ENV !== "production") {
    if (globalForDb.orbitNeonSql) {
      return drizzleNeon(globalForDb.orbitNeonSql, { schema, logger: countingLogger }) as Db;
    }
    return globalForDb.orbitDrizzlePglite!(globalForDb.orbitPglite!, { schema, logger: countingLogger });
  }

  if (!globalForDb.orbitDrizzle) {
    globalForDb.orbitDrizzle = globalForDb.orbitNeonSql
      ? (drizzleNeon(globalForDb.orbitNeonSql, { schema, logger: countingLogger }) as Db)
      : globalForDb.orbitDrizzlePglite!(globalForDb.orbitPglite!, { schema, logger: countingLogger });
  }
  return globalForDb.orbitDrizzle;
}

/**
 * A statement builder that both a live `Db` and a PGlite transaction satisfy. Both drizzle
 * instances are `PgDatabase`s and `PgTransaction extends PgDatabase`, so one type covers
 * the writer `runAtomicWrite` hands to its callback on either driver.
 */
export type AtomicWriter = PgDatabase<PgQueryResultHKT, typeof schema>;
/** One statement in an atomic group: any drizzle insert/update/delete/select builder. */
export type AtomicStatement = BatchItem<"pg">;

/**
 * Runs a group of statements atomically on whichever driver is live.
 *
 * `db.transaction()` is NOT an option: `getDb()` returns the `drizzle-orm/neon-http`
 * instance whenever `DATABASE_URL` is set — i.e. always in production — and that driver's
 * session throws `No transactions support in neon-http driver` unconditionally
 * (`node_modules/drizzle-orm/neon-http/session.cjs`). Neon's HTTP endpoint has no
 * cross-request session to hold a transaction open in.
 *
 * What it does have is `db.batch()`, which drizzle maps to `client.transaction(queries)` —
 * one HTTP request carrying every statement, committed or rolled back together. PGlite's
 * drizzle driver has no `batch` at all (only the batch-capable drivers — neon-http,
 * libsql, d1, planetscale — declare one), so the local path uses a real transaction
 * instead. Hence the callback shape rather than a plain array: the PGlite branch has to
 * build its statements against the transaction handle, or they would execute outside it.
 *
 * Callers must therefore never reach for `db.transaction` or `db.batch` directly — this is
 * the one place that knows which driver is underneath.
 */
export async function runAtomicWrite(
  db: Db,
  build: (writer: AtomicWriter) => AtomicStatement[]
): Promise<void> {
  const batchable = db as unknown as {
    batch?: (statements: AtomicStatement[]) => Promise<unknown>;
  };

  if (typeof batchable.batch === "function") {
    const statements = build(db);
    if (!statements.length) return;
    await batchable.batch(statements);
    return;
  }

  const local = db as ReturnType<typeof drizzlePglite<typeof schema>>;
  await local.transaction(async (tx) => {
    // Awaited one at a time on purpose: these are ordered writes (delete-then-insert),
    // and a `Promise.all` would let the driver interleave them.
    for (const statement of build(tx)) {
      await (statement as unknown as Promise<unknown>);
    }
  });
}

/**
 * `runAtomicWrite`, returning each statement's result in order — for a group whose LAST
 * statement is a conditional write the caller needs to read back (the credit hold: lock the
 * account row, then insert a hold only if the balance covers it, RETURNING the new id).
 *
 * Postgres runs each statement of a transaction under READ COMMITTED with a fresh snapshot,
 * so a statement placed after a row lock sees every write committed by whoever held that
 * lock before it. That is what makes lock-then-conditional-insert atomic per account on both
 * drivers without an interactive transaction (which neon-http cannot hold open).
 */
export async function runAtomicBatch(
  db: Db,
  build: (writer: AtomicWriter) => AtomicStatement[]
): Promise<unknown[]> {
  const batchable = db as unknown as {
    batch?: (statements: AtomicStatement[]) => Promise<unknown[]>;
  };
  if (typeof batchable.batch === "function") {
    const statements = build(db);
    if (!statements.length) return [];
    return batchable.batch(statements);
  }
  const local = db as ReturnType<typeof drizzlePglite<typeof schema>>;
  return local.transaction(async (tx) => {
    const results: unknown[] = [];
    for (const statement of build(tx)) {
      results.push(await (statement as unknown));
    }
    return results;
  });
}

export { schema };
