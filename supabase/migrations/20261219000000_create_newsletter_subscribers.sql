-- SaaSInsights.tech Newsletter Schema (Supabase Free / PostgreSQL)
-- Run this migration in the Supabase SQL Editor or via Supabase CLI.
-- Strict zero-cost design: no extensions beyond built-in pgcrypto/gen_random_uuid().

create table if not exists public.newsletter_subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  email_hash text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'unsubscribed', 'bounced', 'complained')),
  subscribed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Consent & audit metadata
  consented boolean not null default false,
  consented_at timestamptz not null,
  confirmed_at timestamptz,
  consent_policy_version text not null default '2026-12',
  consent_source text not null default '/',
  consent_ip_hash text not null,
  consent_user_agent text not null default 'unknown',

  -- Double opt-in single-use token (SHA-256 hash only; never plaintext)
  confirm_token_hash text unique,
  confirm_token_expires_at timestamptz,
  confirm_token_used_at timestamptz,

  -- Per-subscriber unsubscribe token (SHA-256 hash only; never plaintext)
  unsubscribe_token_hash text not null unique,
  unsubscribed_at timestamptz,
  unsubscribe_reason text,

  -- Delivery & suppression state
  suppression_status text not null default 'none'
    check (suppression_status in ('none', 'unsubscribed', 'soft_bounced', 'hard_bounced', 'complained')),
  last_delivery_event text not null default 'queued'
    check (last_delivery_event in ('queued', 'sent', 'delivered', 'delivery_delayed', 'bounced', 'complained', 'unsubscribed')),
  last_delivery_event_at timestamptz not null default now(),
  last_message_id text,
  bounce_type text,
  bounce_count integer not null default 0 check (bounce_count >= 0),
  complained_at timestamptz,

  constraint newsletter_subscribers_email_unique unique (email),
  constraint newsletter_subscribers_email_normalized check (
    email = lower(btrim(email))
    and char_length(email) <= 254
  ),
  constraint newsletter_subscribers_email_hash_hex check (char_length(email_hash) = 64),
  constraint newsletter_subscribers_unsub_hash_hex check (char_length(unsubscribe_token_hash) = 64)
);

create index if not exists idx_newsletter_subscribers_status
  on public.newsletter_subscribers (status);

create index if not exists idx_newsletter_subscribers_suppression
  on public.newsletter_subscribers (suppression_status);

create table if not exists public.newsletter_delivery_logs (
  id uuid primary key default gen_random_uuid(),
  email_hash text not null,
  event text not null
    check (event in ('queued', 'sent', 'delivered', 'delivery_delayed', 'bounced', 'complained', 'unsubscribed')),
  message_id text,
  occurred_at timestamptz not null default now(),
  detail text
);

create index if not exists idx_newsletter_delivery_logs_email_hash_occurred
  on public.newsletter_delivery_logs (email_hash, occurred_at desc);

create table if not exists public.newsletter_rate_limits (
  key text primary key,
  count integer not null default 1 check (count >= 1),
  expires_at timestamptz not null
);

create index if not exists idx_newsletter_rate_limits_expires_at
  on public.newsletter_rate_limits (expires_at);

-- Automatically maintain updated_at on subscriber updates
create or replace function public.set_newsletter_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists trg_newsletter_subscribers_updated_at on public.newsletter_subscribers;
create trigger trg_newsletter_subscribers_updated_at
  before update on public.newsletter_subscribers
  for each row
  execute function public.set_newsletter_updated_at();

-- Atomic rate-limit increment RPC callable only by service_role
create or replace function public.increment_newsletter_rate_limit(
  p_key text,
  p_window_seconds integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  -- Note: GREATEST() is a built-in SQL construct (not a pg_catalog function),
  -- so it must remain unqualified to avoid a PostgreSQL function-lookup error.
  insert into public.newsletter_rate_limits (key, count, expires_at)
  values (p_key, 1, pg_catalog.now() + pg_catalog.make_interval(secs => greatest(p_window_seconds, 1)))
  on conflict (key) do update
    set count = case
      when public.newsletter_rate_limits.expires_at < pg_catalog.now() then 1
      else public.newsletter_rate_limits.count + 1
    end,
    expires_at = case
      when public.newsletter_rate_limits.expires_at < pg_catalog.now()
        then pg_catalog.now() + pg_catalog.make_interval(secs => greatest(p_window_seconds, 1))
      else public.newsletter_rate_limits.expires_at
    end
  returning count into v_count;

  return v_count;
end;
$$;

-- Row Level Security: block all anonymous and authenticated browser access.
-- Only the server-side SUPABASE_SERVICE_ROLE_KEY may read or mutate these tables.
alter table public.newsletter_subscribers enable row level security;
alter table public.newsletter_delivery_logs enable row level security;
alter table public.newsletter_rate_limits enable row level security;

revoke all on table public.newsletter_subscribers from public, anon, authenticated;
revoke all on table public.newsletter_delivery_logs from public, anon, authenticated;
revoke all on table public.newsletter_rate_limits from public, anon, authenticated;

grant all on table public.newsletter_subscribers to service_role;
grant all on table public.newsletter_delivery_logs to service_role;
grant all on table public.newsletter_rate_limits to service_role;

revoke all on function public.increment_newsletter_rate_limit(text, integer) from public, anon, authenticated;
grant execute on function public.increment_newsletter_rate_limit(text, integer) to service_role;
