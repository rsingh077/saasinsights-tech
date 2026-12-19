-- SaaSInsights.tech Newsletter Campaign Engine Schema (Supabase Free / PostgreSQL)
-- STATUS: LOCAL FILE ONLY — DO NOT EXECUTE WITHOUT OWNER APPROVAL.
-- Additive migration: preserves all existing Phase 2 / 2.1 subscriber & log data.
-- Strict zero-cost design: no extensions beyond built-in gen_random_uuid().
--
-- TRUST BOUNDARY:
--   All tables have Row Level Security enabled with `public`, `anon`, and `authenticated`
--   revoked. Only the server-side/local-CLI `service_role` key may access these tables.
--   Application code MUST mutate campaigns, recipients, and audit events exclusively
--   through the hardened RPCs below (direct `service_role` DML bypasses RPC-level checks
--   like completion guards and audit logging; database owners/superusers retain DDL rights).
--
-- Phase 3.3 security & concurrency refinements:
--   1. Consistent campaign -> recipient (`c -> r`) lock ordering across ALL mutating RPCs
--      (fixes AB-BA deadlock between cancel_newsletter_campaign and reconcile_campaign_recipient_event).
--   2. reconcile_campaign_recipient_event() returns explicit `(recipient jsonb, changed boolean)`
--      so duplicate/no-op events return `changed = false` unambiguously.
--   3. complete_newsletter_campaign() locks campaign row and checks `status = 'sending'`
--      BEFORE refreshing counters or checking recipients (avoids mutating non-sending rows).
--   4. requeue_rejected_campaign_recipients() clears `completed_at = null` when reopening
--      `completed -> sending`.
--   5. Consistent non-generic actor validation on approve, cancel, and requeue RPCs.
--   6. Statement-level BEFORE TRUNCATE protection trigger on newsletter_campaign_events.

-- ---------------------------------------------------------------------------
-- 1. Campaigns table
-- ---------------------------------------------------------------------------
create table if not exists public.newsletter_campaigns (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text unique
    check (idempotency_key is null or char_length(btrim(idempotency_key)) between 8 and 128),
  name text not null check (char_length(btrim(name)) between 1 and 160),
  subject text not null check (
    char_length(btrim(subject)) between 1 and 200
    and subject !~ '[\r\n]'
  ),
  preheader text check (
    preheader is null
    or (char_length(preheader) <= 200 and preheader !~ '[\r\n]')
  ),

  -- Option 1: structured content blocks rendered into locked branded template
  content_blocks jsonb not null
    check (jsonb_typeof(content_blocks) = 'array' and jsonb_array_length(content_blocks) between 1 and 50),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  html_body text not null check (char_length(btrim(html_body)) > 0),
  text_body text not null check (char_length(btrim(text_body)) > 0),

  status text not null default 'draft'
    check (status in ('draft', 'approved', 'sending', 'completed', 'failed', 'cancelled')),
  batch_size integer not null default 10 check (batch_size between 1 and 50),

  -- Progress counters (production recipients only; preview sends are never counted here)
  recipient_count integer not null default 0 check (recipient_count >= 0),
  accepted_count integer not null default 0 check (accepted_count >= 0),
  delivered_count integer not null default 0 check (delivered_count >= 0),
  rejected_count integer not null default 0 check (rejected_count >= 0),
  uncertain_count integer not null default 0 check (uncertain_count >= 0),
  suppressed_count integer not null default 0 check (suppressed_count >= 0),
  last_error text,

  -- Lifecycle & audit timestamps
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  approved_at timestamptz,
  approved_by text,
  started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  failed_at timestamptz,

  constraint newsletter_campaigns_draft_unapproved check (
    status <> 'draft' or (approved_at is null and approved_by is null)
  ),
  constraint newsletter_campaigns_approval_required check (
    status not in ('approved', 'sending', 'completed')
    or (approved_at is not null and approved_by is not null and char_length(btrim(approved_by)) >= 3)
  ),
  constraint newsletter_campaigns_completed_ts check (
    status <> 'completed' or completed_at is not null
  ),
  constraint newsletter_campaigns_cancelled_ts check (
    status <> 'cancelled' or cancelled_at is not null
  )
);

create index if not exists idx_newsletter_campaigns_status_created
  on public.newsletter_campaigns (status, created_at desc);

drop trigger if exists trg_newsletter_campaigns_updated_at on public.newsletter_campaigns;
create trigger trg_newsletter_campaigns_updated_at
  before update on public.newsletter_campaigns
  for each row
  execute function public.set_newsletter_updated_at();

-- Prevent mutating campaign content, approval metadata, or illegal status transitions
create or replace function public.prevent_approved_campaign_content_edit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'draft' then
    if new.subject is distinct from old.subject
      or new.preheader is distinct from old.preheader
      or new.content_blocks is distinct from old.content_blocks
      or new.content_sha256 is distinct from old.content_sha256
      or new.html_body is distinct from old.html_body
      or new.text_body is distinct from old.text_body
      or new.idempotency_key is distinct from old.idempotency_key
      or new.approved_at is distinct from old.approved_at
      or new.approved_by is distinct from old.approved_by
    then
      raise exception 'Campaign content and approval metadata are immutable after leaving draft status (id=%)', old.id;
    end if;

    if new.status = 'draft' then
      raise exception 'Campaign cannot revert to draft from status % (id=%)', old.status, old.id;
    end if;

    if old.status in ('cancelled', 'failed') and new.status is distinct from old.status then
      raise exception 'Terminal campaign status % cannot transition to % (id=%)', old.status, new.status, old.id;
    end if;

    if old.status = 'completed' and new.status not in ('completed', 'sending') then
      raise exception 'Completed campaign cannot transition to % (id=%)', new.status, old.id;
    end if;

    if old.cancelled_at is not null and new.cancelled_at is distinct from old.cancelled_at then
      raise exception 'cancelled_at cannot be modified once set (id=%)', old.id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_newsletter_campaigns_immutable_content on public.newsletter_campaigns;
create trigger trg_newsletter_campaigns_immutable_content
  before update on public.newsletter_campaigns
  for each row
  execute function public.prevent_approved_campaign_content_edit();

-- ---------------------------------------------------------------------------
-- 2. Campaign recipients table (per-recipient idempotency; no plaintext email)
-- ---------------------------------------------------------------------------
create table if not exists public.newsletter_campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null
    references public.newsletter_campaigns(id) on delete restrict,
  subscriber_id uuid not null
    references public.newsletter_subscribers(id) on delete restrict,
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),

  status text not null default 'pending'
    check (status in (
      'pending',
      'claimed',
      'accepted',
      'delivered',
      'rejected',
      'uncertain',
      'suppressed',
      'bounced',
      'complained',
      'cancelled'
    )),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  brevo_tag text not null unique check (char_length(btrim(brevo_tag)) between 8 and 120),
  message_id text,
  claimed_at timestamptz,
  accepted_at timestamptz,
  delivered_at timestamptz,
  last_attempt_at timestamptz,
  last_error text,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint newsletter_campaign_recipients_campaign_sub_unique
    unique (campaign_id, subscriber_id),
  constraint newsletter_campaign_recipients_campaign_email_unique
    unique (campaign_id, email_hash)
);

create unique index if not exists idx_newsletter_campaign_recipients_message_id
  on public.newsletter_campaign_recipients (message_id)
  where message_id is not null;

create index if not exists idx_newsletter_campaign_recipients_claim
  on public.newsletter_campaign_recipients (campaign_id, status, created_at, id);

create index if not exists idx_newsletter_campaign_recipients_email_hash
  on public.newsletter_campaign_recipients (email_hash, created_at desc);

drop trigger if exists trg_newsletter_campaign_recipients_updated_at on public.newsletter_campaign_recipients;
create trigger trg_newsletter_campaign_recipients_updated_at
  before update on public.newsletter_campaign_recipients
  for each row
  execute function public.set_newsletter_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Append-only campaign lifecycle audit log
-- ---------------------------------------------------------------------------
create table if not exists public.newsletter_campaign_events (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null
    references public.newsletter_campaigns(id) on delete restrict,
  event_type text not null
    check (event_type in (
      'created',
      'previewed',
      'approved',
      'started',
      'batch_dispatched',
      'stale_claims_recovered',
      'reconciled',
      'rejected_requeued',
      'cancelled',
      'completed',
      'failed'
    )),
  actor text not null default 'cli' check (char_length(btrim(actor)) between 1 and 80),
  detail text,
  occurred_at timestamptz not null default pg_catalog.now()
);

create index if not exists idx_newsletter_campaign_events_campaign_occurred
  on public.newsletter_campaign_events (campaign_id, occurred_at desc);

-- Enforce append-only immutability on audit events (blocks UPDATE, DELETE, and TRUNCATE)
create or replace function public.prevent_campaign_event_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'public.newsletter_campaign_events is append-only; % is not permitted', tg_op;
end;
$$;

drop trigger if exists trg_newsletter_campaign_events_append_only on public.newsletter_campaign_events;
create trigger trg_newsletter_campaign_events_append_only
  before update or delete on public.newsletter_campaign_events
  for each row
  execute function public.prevent_campaign_event_mutation();

drop trigger if exists trg_newsletter_campaign_events_no_truncate on public.newsletter_campaign_events;
create trigger trg_newsletter_campaign_events_no_truncate
  before truncate on public.newsletter_campaign_events
  for each statement
  execute function public.prevent_campaign_event_mutation();

-- ---------------------------------------------------------------------------
-- 4. Optional nullable campaign link on existing delivery logs
-- ---------------------------------------------------------------------------
alter table public.newsletter_delivery_logs
  add column if not exists campaign_id uuid
    references public.newsletter_campaigns(id) on delete set null;

create index if not exists idx_newsletter_delivery_logs_campaign
  on public.newsletter_delivery_logs (campaign_id, email_hash, event)
  where campaign_id is not null;

-- ---------------------------------------------------------------------------
-- 5. Shared actor validation helper (internal, non-public)
-- ---------------------------------------------------------------------------
create or replace function public.assert_specific_campaign_actor(p_actor text, p_field text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_actor text := btrim(coalesce(p_actor, ''));
begin
  if char_length(v_actor) < 3
    or char_length(v_actor) > 80
    or v_actor ~ '[\r\n]'
    or lower(v_actor) in ('cli', 'system', 'admin', 'root', 'bot', 'unknown')
  then
    raise exception '% must be a specific operator identity (3-80 chars, no generic placeholder)', p_field;
  end if;
  return v_actor;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Atomic lifecycle, claiming, reconciliation & counter RPCs (service_role only)
-- Lock ordering invariant: ALWAYS lock `newsletter_campaigns` (c) BEFORE
-- `newsletter_campaign_recipients` (r) to prevent AB-BA deadlocks.
-- (`claim_campaign_recipients` locks only `r` via FOR UPDATE OF r SKIP LOCKED.)
-- Note: GREATEST()/LEAST()/COALESCE() are built-in SQL constructs and remain
-- unqualified under `set search_path = ''`.
-- ---------------------------------------------------------------------------

-- Recompute authoritative campaign counters directly from recipient rows
create or replace function public.refresh_campaign_counters(
  p_campaign_id uuid
)
returns setof public.newsletter_campaigns
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with agg as (
    select
      count(*)::integer as total_cnt,
      count(*) filter (where status in ('accepted', 'delivered'))::integer as accepted_cnt,
      count(*) filter (where status = 'delivered')::integer as delivered_cnt,
      count(*) filter (where status in ('rejected', 'bounced'))::integer as rejected_cnt,
      count(*) filter (where status = 'uncertain')::integer as uncertain_cnt,
      count(*) filter (where status in ('suppressed', 'complained'))::integer as suppressed_cnt
    from public.newsletter_campaign_recipients
    where campaign_id = p_campaign_id
  )
  update public.newsletter_campaigns c
  set recipient_count = agg.total_cnt,
      accepted_count = agg.accepted_cnt,
      delivered_count = agg.delivered_cnt,
      rejected_count = agg.rejected_cnt,
      uncertain_count = agg.uncertain_cnt,
      suppressed_count = agg.suppressed_cnt
  from agg
  where c.id = p_campaign_id
  returning c.*;
end;
$$;

-- Atomic, content-hash-bound, auditable approval: draft -> approved
create or replace function public.approve_newsletter_campaign(
  p_campaign_id uuid,
  p_approved_by text,
  p_expected_content_sha256 text
)
returns setof public.newsletter_campaigns
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.assert_specific_campaign_actor(p_approved_by, 'approved_by');
  v_sha text := lower(btrim(coalesce(p_expected_content_sha256, '')));
  v_row public.newsletter_campaigns;
begin
  if v_sha !~ '^[0-9a-f]{64}$' then
    raise exception 'expected_content_sha256 must be a 64-character lowercase hex digest';
  end if;

  update public.newsletter_campaigns
  set status = 'approved',
      approved_at = pg_catalog.now(),
      approved_by = v_actor
  where id = p_campaign_id
    and status = 'draft'
    and content_sha256 = v_sha
  returning * into v_row;

  if found then
    insert into public.newsletter_campaign_events (campaign_id, event_type, actor, detail)
    values (
      v_row.id,
      'approved',
      v_actor,
      'content_sha256=' || v_row.content_sha256
    );
    return next v_row;
  end if;
end;
$$;

-- Atomic completion guard: checks `status = 'sending'` BEFORE refreshing counters,
-- and refuses completion while any pending, claimed, or uncertain recipients remain.
-- Lock order: c -> r.
create or replace function public.complete_newsletter_campaign(
  p_campaign_id uuid,
  p_actor text
)
returns setof public.newsletter_campaigns
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := btrim(coalesce(p_actor, 'cli'));
  v_status text;
  v_row public.newsletter_campaigns;
begin
  select status into v_status
  from public.newsletter_campaigns
  where id = p_campaign_id
  for update;

  if not found or v_status <> 'sending' then
    return;
  end if;

  if exists (
    select 1
    from public.newsletter_campaign_recipients
    where campaign_id = p_campaign_id
      and status in ('pending', 'claimed', 'uncertain')
  ) then
    return;
  end if;

  select * into v_row from public.refresh_campaign_counters(p_campaign_id);

  update public.newsletter_campaigns
  set status = 'completed',
      completed_at = pg_catalog.now()
  where id = p_campaign_id
    and status = 'sending'
  returning * into v_row;

  if found then
    insert into public.newsletter_campaign_events (campaign_id, event_type, actor, detail)
    values (
      v_row.id,
      'completed',
      case when char_length(v_actor) between 1 and 80 then v_actor else 'cli' end,
      'accepted=' || v_row.accepted_count::text
        || '; delivered=' || v_row.delivered_count::text
        || '; rejected=' || v_row.rejected_count::text
        || '; uncertain=' || v_row.uncertain_count::text
        || '; suppressed=' || v_row.suppressed_count::text
    );
    return next v_row;
  end if;
end;
$$;

-- Atomic cancellation: stops future claims, cancels pending rows, preserves accepted/delivered/uncertain,
-- and refreshes counters immediately. Lock order: c -> r.
create or replace function public.cancel_newsletter_campaign(
  p_campaign_id uuid,
  p_actor text,
  p_reason text default null
)
returns setof public.newsletter_campaigns
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.assert_specific_campaign_actor(p_actor, 'actor');
  v_row public.newsletter_campaigns;
  v_cancelled_recipients integer := 0;
begin
  update public.newsletter_campaigns
  set status = 'cancelled',
      cancelled_at = pg_catalog.now(),
      last_error = coalesce(p_reason, last_error)
  where id = p_campaign_id
    and status in ('draft', 'approved', 'sending')
  returning * into v_row;

  if found then
    update public.newsletter_campaign_recipients
    set status = 'cancelled',
        last_error = coalesce(p_reason, 'campaign_cancelled')
    where campaign_id = p_campaign_id
      and status = 'pending';
    get diagnostics v_cancelled_recipients = row_count;

    select * into v_row from public.refresh_campaign_counters(p_campaign_id);

    insert into public.newsletter_campaign_events (campaign_id, event_type, actor, detail)
    values (
      v_row.id,
      'cancelled',
      v_actor,
      coalesce(p_reason, 'cancelled') || '; cancelled_pending=' || v_cancelled_recipients::text
    );
    return next v_row;
  end if;
end;
$$;

-- Safe stale-claim recovery: moves stuck `claimed` rows to `uncertain` (NEVER `pending`).
-- Lock order: c -> r.
create or replace function public.reconcile_stale_campaign_claims(
  p_campaign_id uuid,
  p_stale_seconds integer default 300
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_stale_seconds integer := greatest(coalesce(p_stale_seconds, 300), 60);
  v_updated integer := 0;
begin
  perform 1
  from public.newsletter_campaigns
  where id = p_campaign_id
  for update;

  if not found then
    return 0;
  end if;

  update public.newsletter_campaign_recipients
  set status = 'uncertain',
      last_error = 'stale_claim_recovered_to_uncertain'
  where campaign_id = p_campaign_id
    and status = 'claimed'
    and claimed_at < pg_catalog.now() - pg_catalog.make_interval(secs => v_stale_seconds);
  get diagnostics v_updated = row_count;

  if v_updated > 0 then
    perform public.refresh_campaign_counters(p_campaign_id);
    insert into public.newsletter_campaign_events (campaign_id, event_type, actor, detail)
    values (
      p_campaign_id,
      'stale_claims_recovered',
      'system',
      'moved_to_uncertain=' || v_updated::text || '; stale_seconds=' || v_stale_seconds::text
    );
  end if;

  return v_updated;
end;
$$;

-- Atomic batch-claiming RPC using FOR UPDATE OF r SKIP LOCKED.
-- Locks only `r` rows (never `c`), so it cannot deadlock with `c -> r` RPCs.
-- Claims ONLY rows with status = 'pending' and ONLY while parent campaign is 'sending'.
create or replace function public.claim_campaign_recipients(
  p_campaign_id uuid,
  p_limit integer default 10
)
returns setof public.newsletter_campaign_recipients
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 50);
begin
  return query
  with eligible as (
    select r.id
    from public.newsletter_campaign_recipients r
    join public.newsletter_campaigns c on c.id = r.campaign_id
    where r.campaign_id = p_campaign_id
      and c.status = 'sending'
      and r.status = 'pending'
    order by r.created_at asc, r.id asc
    limit v_limit
    for update of r skip locked
  )
  update public.newsletter_campaign_recipients r
  set status = 'claimed',
      attempt_count = r.attempt_count + 1,
      claimed_at = pg_catalog.now(),
      last_attempt_at = pg_catalog.now()
  from eligible
  where r.id = eligible.id
  returning r.*;
end;
$$;

-- Atomic event reconciliation for webhooks, Brevo lookup, and post-send accept persistence.
-- Lock order: non-locking campaign_id lookup -> lock `c` -> lock `r` -> refresh counters.
-- Verifies email_hash binding, enforces strict severity precedence inside SQL
-- (never downgrades, never overwrites delivered_at on duplicate retries),
-- and returns explicit `(recipient jsonb, changed boolean)`.
create or replace function public.reconcile_campaign_recipient_event(
  p_message_id text,
  p_brevo_tag text,
  p_email_hash text,
  p_target_status text,
  p_occurred_at timestamptz,
  p_error text default null
)
returns table (recipient jsonb, changed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign_id uuid;
  v_rec public.newsletter_campaign_recipients;
  v_curr_sev integer;
  v_new_sev integer;
  v_changed boolean := false;
begin
  if p_target_status not in ('accepted', 'delivered', 'bounced', 'complained') then
    raise exception 'Unsupported reconciliation target status: %', p_target_status;
  end if;

  -- Step 1: non-locking lookup to identify parent campaign_id
  select r.campaign_id into v_campaign_id
  from public.newsletter_campaign_recipients r
  where r.email_hash = p_email_hash
    and (
      (p_message_id is not null and r.message_id = p_message_id)
      or (p_brevo_tag is not null and r.brevo_tag = p_brevo_tag)
    )
  order by case when p_message_id is not null and r.message_id = p_message_id then 0 else 1 end
  limit 1;

  if not found then
    return;
  end if;

  -- Step 2: lock parent campaign FIRST (consistent `c -> r` lock ordering)
  perform 1
  from public.newsletter_campaigns c
  where c.id = v_campaign_id
  for update;

  -- Step 3: lock matching recipient row
  select * into v_rec
  from public.newsletter_campaign_recipients r
  where r.campaign_id = v_campaign_id
    and r.email_hash = p_email_hash
    and (
      (p_message_id is not null and r.message_id = p_message_id)
      or (p_brevo_tag is not null and r.brevo_tag = p_brevo_tag)
    )
  order by case when p_message_id is not null and r.message_id = p_message_id then 0 else 1 end
  limit 1
  for update;

  if not found then
    return;
  end if;

  v_curr_sev := case v_rec.status
    when 'pending' then 0
    when 'cancelled' then 1
    when 'claimed' then 2
    when 'rejected' then 3
    when 'uncertain' then 4
    when 'suppressed' then 5
    when 'accepted' then 6
    when 'delivered' then 7
    when 'bounced' then 8
    when 'complained' then 9
    else 0
  end;

  v_new_sev := case p_target_status
    when 'accepted' then 6
    when 'delivered' then 7
    when 'bounced' then 8
    when 'complained' then 9
    else 0
  end;

  -- Never transition away from suppressed/bounced/complained, never downgrade,
  -- and ignore duplicate same-status retries (avoid overwriting timestamps).
  if v_rec.status not in ('suppressed', 'bounced', 'complained')
    and v_new_sev > v_curr_sev
  then
    update public.newsletter_campaign_recipients
    set status = p_target_status,
        message_id = coalesce(message_id, p_message_id),
        accepted_at = case
          when p_target_status in ('accepted', 'delivered') then coalesce(accepted_at, p_occurred_at)
          else accepted_at
        end,
        delivered_at = case
          when p_target_status = 'delivered' then coalesce(delivered_at, p_occurred_at)
          else delivered_at
        end,
        last_error = case
          when p_target_status in ('bounced', 'complained') then coalesce(p_error, last_error)
          else last_error
        end
    where id = v_rec.id
    returning * into v_rec;
    v_changed := true;
  end if;

  if v_changed then
    perform public.refresh_campaign_counters(v_rec.campaign_id);
  end if;

  return query select pg_catalog.to_jsonb(v_rec), v_changed;
end;
$$;

-- Atomic requeue of ONLY definite `rejected` rows (never uncertain/claimed/accepted/suppressed).
-- Refuses cancelled campaigns, clears `completed_at` when reopening `completed -> sending`,
-- refreshes counters, and writes audit event in one transaction. Lock order: c -> r.
create or replace function public.requeue_rejected_campaign_recipients(
  p_campaign_id uuid,
  p_actor text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.assert_specific_campaign_actor(p_actor, 'actor');
  v_status text;
  v_requeued integer := 0;
begin
  select status into v_status
  from public.newsletter_campaigns
  where id = p_campaign_id
  for update;

  if not found then
    raise exception 'Campaign not found (id=%)', p_campaign_id;
  end if;

  if v_status = 'cancelled' then
    raise exception 'Cannot requeue recipients on a cancelled campaign (id=%)', p_campaign_id;
  end if;

  update public.newsletter_campaign_recipients
  set status = 'pending',
      last_error = 'requeued_after_definite_rejection'
  where campaign_id = p_campaign_id
    and status = 'rejected';
  get diagnostics v_requeued = row_count;

  if v_requeued > 0 and v_status = 'completed' then
    update public.newsletter_campaigns
    set status = 'sending',
        completed_at = null
    where id = p_campaign_id;
  end if;

  perform public.refresh_campaign_counters(p_campaign_id);

  insert into public.newsletter_campaign_events (campaign_id, event_type, actor, detail)
  values (
    p_campaign_id,
    'rejected_requeued',
    v_actor,
    'requeued_rejected=' || v_requeued::text
  );

  return v_requeued;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Row Level Security & explicit privileges (service_role only)
-- ---------------------------------------------------------------------------
alter table public.newsletter_campaigns enable row level security;
alter table public.newsletter_campaign_recipients enable row level security;
alter table public.newsletter_campaign_events enable row level security;

revoke all on table public.newsletter_campaigns from public, anon, authenticated;
revoke all on table public.newsletter_campaign_recipients from public, anon, authenticated;
revoke all on table public.newsletter_campaign_events from public, anon, authenticated;

grant all on table public.newsletter_campaigns to service_role;
grant all on table public.newsletter_campaign_recipients to service_role;
grant all on table public.newsletter_campaign_events to service_role;

revoke all on function public.prevent_approved_campaign_content_edit() from public, anon, authenticated;
revoke all on function public.prevent_campaign_event_mutation() from public, anon, authenticated;
revoke all on function public.assert_specific_campaign_actor(text, text) from public, anon, authenticated;
revoke all on function public.refresh_campaign_counters(uuid) from public, anon, authenticated;
revoke all on function public.approve_newsletter_campaign(uuid, text, text) from public, anon, authenticated;
revoke all on function public.complete_newsletter_campaign(uuid, text) from public, anon, authenticated;
revoke all on function public.cancel_newsletter_campaign(uuid, text, text) from public, anon, authenticated;
revoke all on function public.reconcile_stale_campaign_claims(uuid, integer) from public, anon, authenticated;
revoke all on function public.claim_campaign_recipients(uuid, integer) from public, anon, authenticated;
revoke all on function public.reconcile_campaign_recipient_event(text, text, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.requeue_rejected_campaign_recipients(uuid, text) from public, anon, authenticated;

grant execute on function public.refresh_campaign_counters(uuid) to service_role;
grant execute on function public.approve_newsletter_campaign(uuid, text, text) to service_role;
grant execute on function public.complete_newsletter_campaign(uuid, text) to service_role;
grant execute on function public.cancel_newsletter_campaign(uuid, text, text) to service_role;
grant execute on function public.reconcile_stale_campaign_claims(uuid, integer) to service_role;
grant execute on function public.claim_campaign_recipients(uuid, integer) to service_role;
grant execute on function public.reconcile_campaign_recipient_event(text, text, text, text, timestamptz, text) to service_role;
grant execute on function public.requeue_rejected_campaign_recipients(uuid, text) to service_role;
