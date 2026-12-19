import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  DeliveryEventType,
  DeliveryLogEntry,
  NewsletterStore,
  SubscriberRecord,
  SubscriberStatus,
  SuppressionStatus,
  WelcomeClaimResult,
  WelcomeDeliveryState,
} from './newsletter-types.js';
import { NewsletterConfigError } from './newsletter-types.js';
import { assertStagingDatabaseIsolation } from './staging-guard.js';

const WELCOME_ACCEPTED_PREFIXES = [
  'welcome_accepted:',
  'welcome_reconciled:',
  'Single opt-in welcome email sent',
];

function deriveWelcomeStateFromLogs(logs: DeliveryLogEntry[]): WelcomeDeliveryState {
  // 1. If ANY welcome acceptance/reconciliation entry exists, prefer it over later
  //    delayed/error logs so a previously accepted welcome email is never resent.
  const accepted = logs.find(
    (entry) =>
      (entry.event === 'sent' || entry.event === 'delivered') &&
      Boolean(entry.detail && WELCOME_ACCEPTED_PREFIXES.some((p) => entry.detail!.startsWith(p)))
  );
  if (accepted) {
    const deliveredMatch = accepted.messageId
      ? logs.find(
          (entry) => entry.event === 'delivered' && entry.messageId === accepted.messageId
        )
      : undefined;
    return {
      state: 'accepted',
      event: deliveredMatch ? 'delivered' : (accepted.event as 'sent' | 'delivered'),
      messageId: accepted.messageId,
      occurredAt: deliveredMatch?.occurredAt ?? accepted.occurredAt,
      detail: accepted.detail,
    };
  }

  // 2. Otherwise inspect the most recent tagged uncertain/rejected attempt marker.
  const latestOutcome = logs.find(
    (entry) =>
      entry.detail?.startsWith('welcome_uncertain:') ||
      entry.detail?.startsWith('welcome_rejected:')
  );
  if (latestOutcome) {
    if (latestOutcome.detail!.startsWith('welcome_uncertain:')) {
      return {
        state: 'uncertain',
        occurredAt: latestOutcome.occurredAt,
        detail: latestOutcome.detail,
      };
    }
    return {
      state: 'rejected',
      occurredAt: latestOutcome.occurredAt,
      detail: latestOutcome.detail,
    };
  }

  return { state: 'none' };
}

interface SupabaseSubscriberRow {
  id: string;
  email: string;
  email_hash: string;
  status: SubscriberStatus;
  suppression_status: SuppressionStatus;
  subscribed_at: string;
  updated_at: string;
  consented: boolean;
  consented_at: string;
  confirmed_at: string | null;
  consent_policy_version: string;
  consent_source: string;
  consent_ip_hash: string;
  consent_user_agent: string;
  confirm_token_hash: string | null;
  confirm_token_expires_at: string | null;
  confirm_token_used_at: string | null;
  unsubscribe_token_hash: string;
  unsubscribed_at: string | null;
  unsubscribe_reason: string | null;
  last_delivery_event: DeliveryEventType;
  last_delivery_event_at: string;
  last_message_id: string | null;
  bounce_type: string | null;
  bounce_count: number;
  complained_at: string | null;
}

function rowToRecord(row: SupabaseSubscriberRow): SubscriberRecord {
  return {
    id: row.id,
    email: row.email,
    emailHash: row.email_hash,
    status: row.status,
    suppressionStatus: row.suppression_status,
    createdAt: row.subscribed_at,
    updatedAt: row.updated_at,
    consent: {
      consented: row.consented,
      consentedAt: row.consented_at,
      ...(row.confirmed_at ? { confirmedAt: row.confirmed_at } : {}),
      policyVersion: row.consent_policy_version,
      sourcePath: row.consent_source,
      ipHash: row.consent_ip_hash,
      userAgent: row.consent_user_agent,
    },
    ...(row.confirm_token_hash ? { confirmTokenHash: row.confirm_token_hash } : {}),
    ...(row.confirm_token_expires_at ? { confirmTokenExpiresAt: row.confirm_token_expires_at } : {}),
    ...(row.confirm_token_used_at ? { confirmTokenUsedAt: row.confirm_token_used_at } : {}),
    unsubscribeTokenHash: row.unsubscribe_token_hash,
    ...(row.unsubscribed_at ? { unsubscribedAt: row.unsubscribed_at } : {}),
    ...(row.unsubscribe_reason ? { unsubscribeReason: row.unsubscribe_reason } : {}),
    delivery: {
      lastEvent: row.last_delivery_event,
      lastEventAt: row.last_delivery_event_at,
      ...(row.last_message_id ? { lastMessageId: row.last_message_id } : {}),
      ...(row.bounce_type ? { bounceType: row.bounce_type } : {}),
      bounceCount: row.bounce_count,
      ...(row.complained_at ? { complainedAt: row.complained_at } : {}),
    },
  };
}

function recordToRow(record: SubscriberRecord): SupabaseSubscriberRow {
  return {
    id: record.id,
    email: record.email,
    email_hash: record.emailHash,
    status: record.status,
    suppression_status: record.suppressionStatus,
    subscribed_at: record.createdAt,
    updated_at: record.updatedAt,
    consented: record.consent.consented,
    consented_at: record.consent.consentedAt,
    confirmed_at: record.consent.confirmedAt ?? null,
    consent_policy_version: record.consent.policyVersion,
    consent_source: record.consent.sourcePath,
    consent_ip_hash: record.consent.ipHash,
    consent_user_agent: record.consent.userAgent,
    confirm_token_hash: record.confirmTokenHash ?? null,
    confirm_token_expires_at: record.confirmTokenExpiresAt ?? null,
    confirm_token_used_at: record.confirmTokenUsedAt ?? null,
    unsubscribe_token_hash: record.unsubscribeTokenHash,
    unsubscribed_at: record.unsubscribedAt ?? null,
    unsubscribe_reason: record.unsubscribeReason ?? null,
    last_delivery_event: record.delivery.lastEvent,
    last_delivery_event_at: record.delivery.lastEventAt,
    last_message_id: record.delivery.lastMessageId ?? null,
    bounce_type: record.delivery.bounceType ?? null,
    bounce_count: record.delivery.bounceCount,
    complained_at: record.delivery.complainedAt ?? null,
  };
}

/**
 * Supabase Free (PostgreSQL) store via PostgREST HTTPS API.
 * Uses SUPABASE_SERVICE_ROLE_KEY strictly on the server side (RLS blocks anon access).
 */
export class SupabaseNewsletterStore implements NewsletterStore {
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.baseUrl = supabaseUrl.replace(/\/+$/, '');
    this.serviceRoleKey = serviceRoleKey;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    // Modern Supabase opaque secret keys (sb_secret_*) are sent via `apikey` only;
    // legacy JWT service_role keys are sent via both `apikey` and `Authorization`.
    const isOpaqueSecretKey = this.serviceRoleKey.startsWith('sb_secret_');
    return {
      apikey: this.serviceRoleKey,
      ...(isOpaqueSecretKey ? {} : { Authorization: `Bearer ${this.serviceRoleKey}` }),
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  private async querySingleSubscriber(
    column: 'email_hash' | 'confirm_token_hash' | 'unsubscribe_token_hash',
    value: string
  ): Promise<SubscriberRecord | null> {
    const url = `${this.baseUrl}/rest/v1/newsletter_subscribers?${column}=eq.${encodeURIComponent(value)}&limit=1`;
    const res = await fetch(url, {
      method: 'GET',
      headers: this.headers(),
    });
    if (!res.ok) {
      throw new Error(`Supabase query failed (HTTP ${res.status})`);
    }
    const rows = (await res.json()) as SupabaseSubscriberRow[];
    const first = rows[0];
    return first ? rowToRecord(first) : null;
  }

  async getSubscriberByEmailHash(emailHash: string): Promise<SubscriberRecord | null> {
    return this.querySingleSubscriber('email_hash', emailHash);
  }

  async getSubscriberByConfirmTokenHash(tokenHash: string): Promise<SubscriberRecord | null> {
    return this.querySingleSubscriber('confirm_token_hash', tokenHash);
  }

  async getSubscriberByUnsubscribeTokenHash(tokenHash: string): Promise<SubscriberRecord | null> {
    return this.querySingleSubscriber('unsubscribe_token_hash', tokenHash);
  }

  /**
   * Authoritative campaign eligibility query:
   * returns ONLY subscribers with status = 'confirmed' AND suppression_status = 'none'.
   */
  async listDeliverableSubscribers(): Promise<SubscriberRecord[]> {
    const pageSize = 500;
    const results: SubscriberRecord[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const url =
        `${this.baseUrl}/rest/v1/newsletter_subscribers` +
        `?status=eq.confirmed&suppression_status=eq.none&order=subscribed_at.asc&limit=${pageSize}&offset=${offset}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: this.headers(),
      });
      if (!res.ok) {
        throw new Error(`Supabase deliverable list query failed (HTTP ${res.status})`);
      }
      const rows = (await res.json()) as SupabaseSubscriberRow[];
      for (const row of rows) results.push(rowToRecord(row));
      if (rows.length < pageSize) break;
    }
    return results;
  }

  async saveSubscriber(record: SubscriberRecord): Promise<void> {
    const url = `${this.baseUrl}/rest/v1/newsletter_subscribers?on_conflict=email_hash`;
    const res = await fetch(url, {
      method: 'POST',
      headers: this.headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(recordToRow(record)),
    });
    if (!res.ok) {
      throw new Error(`Supabase upsert failed (HTTP ${res.status})`);
    }
  }

  /**
   * Atomically claims the right to send a single welcome email for a subscriber
   * without any SQL migration:
   * - New subscriber: insert-only POST (no merge-duplicates). PostgreSQL UNIQUE(email_hash)
   *   guarantees exactly one concurrent request wins with 201; losers receive 409.
   * - Existing pending subscriber (definite rejection retry): conditional PATCH matching
   *   status=pending, last_delivery_event=delivery_delayed, and the observed
   *   last_delivery_event_at timestamp. unsubscribe_token_hash is intentionally omitted
   *   from the PATCH payload so existing unsubscribe links can never be overwritten.
   */
  async claimWelcomeAttempt(
    record: SubscriberRecord,
    expectedExisting?: SubscriberRecord | null
  ): Promise<WelcomeClaimResult> {
    if (!expectedExisting) {
      const url = `${this.baseUrl}/rest/v1/newsletter_subscribers`;
      const res = await fetch(url, {
        method: 'POST',
        headers: this.headers({ Prefer: 'return=representation' }),
        body: JSON.stringify(recordToRow(record)),
      });
      if (res.status === 409) {
        const existing = await this.getSubscriberByEmailHash(record.emailHash);
        return { claimed: false, reason: 'conflict', existing };
      }
      if (!res.ok) {
        throw new Error(`Supabase welcome claim insert failed (HTTP ${res.status})`);
      }
      const rows = (await res.json()) as SupabaseSubscriberRow[];
      return { claimed: true, record: rows[0] ? rowToRecord(rows[0]) : record };
    }

    const url =
      `${this.baseUrl}/rest/v1/newsletter_subscribers` +
      `?email_hash=eq.${encodeURIComponent(expectedExisting.emailHash)}` +
      `&status=eq.pending` +
      `&last_delivery_event=eq.delivery_delayed` +
      `&last_delivery_event_at=eq.${encodeURIComponent(expectedExisting.delivery.lastEventAt)}`;

    const res = await fetch(url, {
      method: 'PATCH',
      headers: this.headers({ Prefer: 'return=representation' }),
      body: JSON.stringify({
        status: 'pending',
        suppression_status: 'none',
        updated_at: record.updatedAt,
        consented: record.consent.consented,
        consented_at: record.consent.consentedAt,
        consent_policy_version: record.consent.policyVersion,
        consent_source: record.consent.sourcePath,
        consent_ip_hash: record.consent.ipHash,
        consent_user_agent: record.consent.userAgent,
        last_delivery_event: 'queued',
        last_delivery_event_at: record.delivery.lastEventAt,
      }),
    });
    if (!res.ok) {
      throw new Error(`Supabase welcome claim update failed (HTTP ${res.status})`);
    }
    const rows = (await res.json()) as SupabaseSubscriberRow[];
    const first = rows[0];
    if (!first) {
      const existing = await this.getSubscriberByEmailHash(record.emailHash);
      return { claimed: false, reason: 'conflict', existing };
    }
    return { claimed: true, record: rowToRecord(first) };
  }

  async getWelcomeDeliveryState(emailHash: string): Promise<WelcomeDeliveryState> {
    const url =
      `${this.baseUrl}/rest/v1/newsletter_delivery_logs` +
      `?email_hash=eq.${encodeURIComponent(emailHash)}` +
      `&order=occurred_at.desc` +
      `&limit=25`;
    const res = await fetch(url, {
      method: 'GET',
      headers: this.headers(),
    });
    if (!res.ok) {
      throw new Error(`Supabase welcome delivery log lookup failed (HTTP ${res.status})`);
    }
    const rows = (await res.json()) as Array<{
      id: string;
      email_hash: string;
      event: DeliveryEventType;
      message_id: string | null;
      occurred_at: string;
      detail: string | null;
    }>;
    const logs: DeliveryLogEntry[] = rows.map((row) => ({
      id: row.id,
      emailHash: row.email_hash,
      event: row.event,
      ...(row.message_id ? { messageId: row.message_id } : {}),
      occurredAt: row.occurred_at,
      ...(row.detail ? { detail: row.detail } : {}),
    }));
    return deriveWelcomeStateFromLogs(logs);
  }

  async incrementRateLimit(key: string, windowSeconds: number): Promise<number> {
    const url = `${this.baseUrl}/rest/v1/rpc/increment_newsletter_rate_limit`;
    const res = await fetch(url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_key: key,
        p_window_seconds: windowSeconds,
      }),
    });
    if (!res.ok) {
      throw new Error(`Supabase rate limit RPC failed (HTTP ${res.status})`);
    }
    const count = (await res.json()) as number;
    if (typeof count !== 'number' || !Number.isFinite(count)) {
      throw new Error('Supabase rate limit RPC returned an invalid count.');
    }
    return count;
  }

  async hasDeliveryLog(
    emailHash: string,
    event: DeliveryEventType,
    messageId: string
  ): Promise<boolean> {
    const url =
      `${this.baseUrl}/rest/v1/newsletter_delivery_logs` +
      `?email_hash=eq.${encodeURIComponent(emailHash)}` +
      `&event=eq.${encodeURIComponent(event)}` +
      `&message_id=eq.${encodeURIComponent(messageId)}` +
      `&select=id&limit=1`;
    const res = await fetch(url, {
      method: 'GET',
      headers: this.headers(),
    });
    if (!res.ok) {
      throw new Error(`Supabase delivery log lookup failed (HTTP ${res.status})`);
    }
    const rows = (await res.json()) as Array<{ id: string }>;
    return rows.length > 0;
  }

  async appendDeliveryLog(entry: DeliveryLogEntry): Promise<void> {
    const url = `${this.baseUrl}/rest/v1/newsletter_delivery_logs`;
    const res = await fetch(url, {
      method: 'POST',
      headers: this.headers({ Prefer: 'return=minimal' }),
      body: JSON.stringify({
        id: entry.id,
        ...(entry.campaignId ? { campaign_id: entry.campaignId } : {}),
        email_hash: entry.emailHash,
        event: entry.event,
        message_id: entry.messageId ?? null,
        occurred_at: entry.occurredAt,
        detail: entry.detail ?? null,
      }),
    });
    if (!res.ok) {
      throw new Error(`Supabase delivery log insert failed (HTTP ${res.status})`);
    }
  }
}

interface FileStoreSchema {
  subscribers: Record<string, SubscriberRecord>;
  rateLimits: Record<string, { count: number; expiresAt: number }>;
  deliveryLogs: DeliveryLogEntry[];
}

const fileStoreLocks = new Map<string, Promise<unknown>>();

/**
 * Local JSON file store used exclusively for local development and automated tests.
 */
class FileNewsletterStore implements NewsletterStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const key = path.resolve(this.filePath);
    const prev = fileStoreLocks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    fileStoreLocks.set(
      key,
      next.finally(() => {
        if (fileStoreLocks.get(key) === next) {
          fileStoreLocks.delete(key);
        }
      })
    );
    return next;
  }

  private async readState(): Promise<FileStoreSchema> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<FileStoreSchema>;
      return {
        subscribers: parsed.subscribers ?? {},
        rateLimits: parsed.rateLimits ?? {},
        deliveryLogs: parsed.deliveryLogs ?? [],
      };
    } catch {
      return { subscribers: {}, rateLimits: {}, deliveryLogs: [] };
    }
  }

  private async writeState(state: FileStoreSchema): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmpPath, this.filePath);
  }

  async getSubscriberByEmailHash(emailHash: string): Promise<SubscriberRecord | null> {
    const state = await this.readState();
    return state.subscribers[emailHash] ?? null;
  }

  async getSubscriberByConfirmTokenHash(tokenHash: string): Promise<SubscriberRecord | null> {
    const state = await this.readState();
    return (
      Object.values(state.subscribers).find((s) => s.confirmTokenHash === tokenHash) ?? null
    );
  }

  async getSubscriberByUnsubscribeTokenHash(tokenHash: string): Promise<SubscriberRecord | null> {
    const state = await this.readState();
    return (
      Object.values(state.subscribers).find((s) => s.unsubscribeTokenHash === tokenHash) ?? null
    );
  }

  async listDeliverableSubscribers(): Promise<SubscriberRecord[]> {
    const state = await this.readState();
    return Object.values(state.subscribers)
      .filter((s) => s.status === 'confirmed' && s.suppressionStatus === 'none')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async saveSubscriber(record: SubscriberRecord): Promise<void> {
    return this.withLock(async () => {
      const state = await this.readState();
      state.subscribers[record.emailHash] = record;
      await this.writeState(state);
    });
  }

  async claimWelcomeAttempt(
    record: SubscriberRecord,
    expectedExisting?: SubscriberRecord | null
  ): Promise<WelcomeClaimResult> {
    return this.withLock(async () => {
      const state = await this.readState();
      const current = state.subscribers[record.emailHash] ?? null;

      if (!expectedExisting) {
        if (current) {
          return { claimed: false, reason: 'conflict', existing: current };
        }
        state.subscribers[record.emailHash] = record;
        await this.writeState(state);
        return { claimed: true, record };
      }

      if (
        !current ||
        current.status !== 'pending' ||
        current.delivery.lastEvent !== 'delivery_delayed' ||
        current.delivery.lastEventAt !== expectedExisting.delivery.lastEventAt
      ) {
        return { claimed: false, reason: 'conflict', existing: current };
      }

      const claimedRecord: SubscriberRecord = {
        ...current,
        status: 'pending',
        suppressionStatus: 'none',
        updatedAt: record.updatedAt,
        consent: record.consent,
        delivery: {
          ...current.delivery,
          lastEvent: 'queued',
          lastEventAt: record.delivery.lastEventAt,
        },
      };
      state.subscribers[record.emailHash] = claimedRecord;
      await this.writeState(state);
      return { claimed: true, record: claimedRecord };
    });
  }

  async getWelcomeDeliveryState(emailHash: string): Promise<WelcomeDeliveryState> {
    const state = await this.readState();
    const logs = state.deliveryLogs
      .filter((entry) => entry.emailHash === emailHash)
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, 25);
    return deriveWelcomeStateFromLogs(logs);
  }

  async incrementRateLimit(key: string, windowSeconds: number): Promise<number> {
    return this.withLock(async () => {
      const state = await this.readState();
      const now = Date.now();
      const current = state.rateLimits[key];
      if (!current || now > current.expiresAt) {
        state.rateLimits[key] = { count: 1, expiresAt: now + windowSeconds * 1000 };
        await this.writeState(state);
        return 1;
      }
      current.count += 1;
      state.rateLimits[key] = current;
      await this.writeState(state);
      return current.count;
    });
  }

  async hasDeliveryLog(
    emailHash: string,
    event: DeliveryEventType,
    messageId: string
  ): Promise<boolean> {
    const state = await this.readState();
    return state.deliveryLogs.some(
      (entry) =>
        entry.emailHash === emailHash &&
        entry.event === event &&
        entry.messageId === messageId
    );
  }

  async appendDeliveryLog(entry: DeliveryLogEntry): Promise<void> {
    return this.withLock(async () => {
      const state = await this.readState();
      state.deliveryLogs.unshift(entry);
      state.deliveryLogs = state.deliveryLogs.slice(0, 1000);
      await this.writeState(state);
    });
  }
}

export function createNewsletterStore(): NewsletterStore {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (supabaseUrl && serviceRoleKey) {
    assertStagingDatabaseIsolation(supabaseUrl);
    return new SupabaseNewsletterStore(supabaseUrl, serviceRoleKey);
  }

  const isVercel = process.env.VERCEL === '1';
  const allowLocalFile =
    !isVercel &&
    process.env.NODE_ENV !== 'production' &&
    process.env.NEWSLETTER_STORAGE === 'file';

  if (allowLocalFile) {
    const storePath =
      process.env.NEWSLETTER_LOCAL_STORE_PATH ||
      path.join(os.tmpdir(), 'saasinsights-newsletter-dev.json');
    return new FileNewsletterStore(storePath);
  }

  throw new NewsletterConfigError(
    'STORAGE_NOT_CONFIGURED',
    'Newsletter database is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before accepting subscriptions.',
    503
  );
}
