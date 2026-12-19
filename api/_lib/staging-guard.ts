import { NewsletterConfigError } from './newsletter-types.js';

export type NewsletterEnvironment = 'production' | 'staging' | 'local';

const SIMPLE_EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function normalizeEmailForAllowlist(raw: string): string | null {
  if (/[\r\n]/.test(raw)) return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 254) return null;
  // Explicitly reject wildcards (e.g. *@example.com) and malformed addresses
  if (normalized.includes('*')) return null;
  if (!SIMPLE_EMAIL_REGEX.test(normalized)) return null;
  return normalized;
}

/**
 * Determines runtime newsletter environment with strict production isolation:
 * - `VERCEL_ENV === 'production'` ALWAYS wins and resolves to `'production'`,
 *   ensuring staging allowlist env vars can never accidentally restrict production.
 * - `VERCEL_ENV === 'preview'` or `NEWSLETTER_ENV === 'staging'` resolves to `'staging'`.
 * - Everything else resolves to `'local'` (dev/test).
 */
export function resolveNewsletterEnvironment(): NewsletterEnvironment {
  const vercelEnv = (process.env.VERCEL_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'production') {
    return 'production';
  }
  const explicitEnv = (process.env.NEWSLETTER_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'preview' || explicitEnv === 'staging') {
    return 'staging';
  }
  return 'local';
}

export function isStagingEnvironment(): boolean {
  return resolveNewsletterEnvironment() === 'staging';
}

/**
 * Loads and validates `NEWSLETTER_STAGING_ALLOWED_RECIPIENTS` (comma-separated exact emails).
 * Returns `null` outside staging so production is never affected.
 * Fails closed (HTTP 503) in staging if missing, empty, or containing any invalid entry.
 * Never includes allowlist contents in thrown error messages.
 */
export function loadStagingAllowlist(): Set<string> | null {
  if (!isStagingEnvironment()) {
    return null;
  }

  const raw = process.env.NEWSLETTER_STAGING_ALLOWED_RECIPIENTS;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new NewsletterConfigError(
      'STAGING_ALLOWLIST_NOT_CONFIGURED',
      'Staging recipient allowlist is not configured. Set NEWSLETTER_STAGING_ALLOWED_RECIPIENTS before enabling staging email operations.',
      503
    );
  }

  const parts = raw.split(',');
  const allowlist = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const normalized = normalizeEmailForAllowlist(trimmed);
    if (!normalized) {
      throw new NewsletterConfigError(
        'STAGING_ALLOWLIST_INVALID',
        'Staging recipient allowlist contains an invalid entry. Use comma-separated exact email addresses only.',
        503
      );
    }
    allowlist.add(normalized);
  }

  if (allowlist.size === 0) {
    throw new NewsletterConfigError(
      'STAGING_ALLOWLIST_NOT_CONFIGURED',
      'Staging recipient allowlist is empty. Provide at least one exact approved email address.',
      503
    );
  }

  return allowlist;
}

/**
 * Returns whether a recipient email is permitted in the current environment.
 * Outside staging: always returns `{ allowed: true }`.
 * In staging: fails closed (throws 503) if allowlist is missing/invalid;
 * returns `{ allowed: false }` if the email is not explicitly listed.
 */
export function checkStagingRecipient(email: string): { allowed: boolean } {
  const allowlist = loadStagingAllowlist();
  if (!allowlist) {
    return { allowed: true };
  }
  const normalized = normalizeEmailForAllowlist(email);
  if (!normalized || !allowlist.has(normalized)) {
    return { allowed: false };
  }
  return { allowed: true };
}

/**
 * Defense-in-depth guard: throws HTTP 503 if allowlist is missing/invalid, or
 * HTTP 403 if the email is not explicitly approved in staging.
 * Never reveals allowlist entries or target email in the error message.
 */
export function assertStagingRecipientAllowed(email: string): void {
  const { allowed } = checkStagingRecipient(email);
  if (!allowed) {
    throw new NewsletterConfigError(
      'RECIPIENT_NOT_ALLOWED_IN_STAGING',
      'Email delivery is restricted to approved test recipients in this staging environment.',
      403
    );
  }
}

function normalizeSupabaseOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Mandatory staging database isolation guardrail.
 * - Ignored completely outside staging (`VERCEL_ENV === 'production'` always bypasses).
 * - In staging, requires an explicit valid HTTPS `NEWSLETTER_PRODUCTION_SUPABASE_URL`
 *   reference and fails closed (HTTP 503) if missing, malformed, or matching the
 *   staging `SUPABASE_URL` origin.
 * - Never includes either URL in thrown error messages.
 */
export function assertStagingDatabaseIsolation(supabaseUrl: string): void {
  if (!isStagingEnvironment()) {
    return;
  }
  const prodUrl = process.env.NEWSLETTER_PRODUCTION_SUPABASE_URL;
  if (typeof prodUrl !== 'string' || prodUrl.trim().length === 0) {
    throw new NewsletterConfigError(
      'STAGING_PROD_DB_REF_MISSING',
      'Staging environment requires NEWSLETTER_PRODUCTION_SUPABASE_URL to verify database isolation from production.',
      503
    );
  }
  const currentOrigin = normalizeSupabaseOrigin(supabaseUrl);
  const prodOrigin = normalizeSupabaseOrigin(prodUrl);
  if (!currentOrigin || !prodOrigin) {
    throw new NewsletterConfigError(
      'STAGING_DB_URL_INVALID',
      'Staging and production database reference URLs must be valid HTTPS origins.',
      503
    );
  }
  if (currentOrigin === prodOrigin) {
    throw new NewsletterConfigError(
      'STAGING_PRODUCTION_DB_CONFLICT',
      'Staging environment cannot use the production database. Configure an isolated staging Supabase project.',
      503
    );
  }
}
