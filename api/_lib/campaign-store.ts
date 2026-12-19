import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CampaignContentBlock,
  CampaignEventRecord,
  CampaignEventType,
  CampaignRecipientRecord,
  CampaignRecipientStatus,
  CampaignRecord,
  CampaignStatus,
  CampaignStore,
} from './campaign-types.js';
import { NewsletterConfigError } from './newsletter-types.js';
import { assertStagingDatabaseIsolation } from './staging-guard.js';

interface SupabaseCampaignRow {
  id: string;
  idempotency_key: string | null;
  name: string;
  subject: string;
  preheader: string | null;
  content_blocks: CampaignContentBlock[];
  content_sha256: string;
  html_body: string;
  text_body: string;
  status: CampaignStatus;
  batch_size: number;
  recipient_count: number;
  accepted_count: number;
  delivered_count: number;
  rejected_count: number;
  uncertain_count: number;
  suppressed_count: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  approved_at: string | null;
  approved_by: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  failed_at: string | null;
}

interface SupabaseRecipientRow {
  id: string;
  campaign_id: string;
  subscriber_id: string;
  email_hash: string;
  status: CampaignRecipientStatus;
  attempt_count: number;
  brevo_tag: string;
  message_id: string | null;
  claimed_at: string | null;
  accepted_at: string | null;
  delivered_at: string | null;
  last_attempt_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface SupabaseEventRow {
  id: string;
  campaign_id: string;
  event_type: CampaignEventType;
  actor: string;
  detail: string | null;
  occurred_at: string;
}

function rowToCampaign(row: SupabaseCampaignRow): CampaignRecord {
  return {
    id: row.id,
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
    name: row.name,
    subject: row.subject,
    ...(row.preheader ? { preheader: row.preheader } : {}),
    contentBlocks: row.content_blocks,
    contentSha256: row.content_sha256,
    htmlBody: row.html_body,
    textBody: row.text_body,
    status: row.status,
    batchSize: row.batch_size,
    recipientCount: row.recipient_count,
    acceptedCount: row.accepted_count,
    deliveredCount: row.delivered_count,
    rejectedCount: row.rejected_count,
    uncertainCount: row.uncertain_count,
    suppressedCount: row.suppressed_count,
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.approved_at ? { approvedAt: row.approved_at } : {}),
    ...(row.approved_by ? { approvedBy: row.approved_by } : {}),
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.cancelled_at ? { cancelledAt: row.cancelled_at } : {}),
    ...(row.failed_at ? { failedAt: row.failed_at } : {}),
  };
}

function campaignToRow(record: CampaignRecord): SupabaseCampaignRow {
  return {
    id: record.id,
    idempotency_key: record.idempotencyKey ?? null,
    name: record.name,
    subject: record.subject,
    preheader: record.preheader ?? null,
    content_blocks: record.contentBlocks,
    content_sha256: record.contentSha256,
    html_body: record.htmlBody,
    text_body: record.textBody,
    status: record.status,
    batch_size: record.batchSize,
    recipient_count: record.recipientCount,
    accepted_count: record.acceptedCount,
    delivered_count: record.deliveredCount,
    rejected_count: record.rejectedCount,
    uncertain_count: record.uncertainCount,
    suppressed_count: record.suppressedCount,
    last_error: record.lastError ?? null,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    approved_at: record.approvedAt ?? null,
    approved_by: record.approvedBy ?? null,
    started_at: record.startedAt ?? null,
    completed_at: record.completedAt ?? null,
    cancelled_at: record.cancelledAt ?? null,
    failed_at: record.failedAt ?? null,
  };
}

function rowToRecipient(row: SupabaseRecipientRow): CampaignRecipientRecord {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    subscriberId: row.subscriber_id,
    emailHash: row.email_hash,
    status: row.status,
    attemptCount: row.attempt_count,
    brevoTag: row.brevo_tag,
    ...(row.message_id ? { messageId: row.message_id } : {}),
    ...(row.claimed_at ? { claimedAt: row.claimed_at } : {}),
    ...(row.accepted_at ? { acceptedAt: row.accepted_at } : {}),
    ...(row.delivered_at ? { deliveredAt: row.delivered_at } : {}),
    ...(row.last_attempt_at ? { lastAttemptAt: row.last_attempt_at } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function recipientToRow(record: CampaignRecipientRecord): SupabaseRecipientRow {
  return {
    id: record.id,
    campaign_id: record.campaignId,
    subscriber_id: record.subscriberId,
    email_hash: record.emailHash,
    status: record.status,
    attempt_count: record.attemptCount,
    brevo_tag: record.brevoTag,
    message_id: record.messageId ?? null,
    claimed_at: record.claimedAt ?? null,
    accepted_at: record.acceptedAt ?? null,
    delivered_at: record.deliveredAt ?? null,
    last_attempt_at: record.lastAttemptAt ?? null,
    last_error: record.lastError ?? null,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
  };
}

function rowToEvent(row: SupabaseEventRow): CampaignEventRecord {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    eventType: row.event_type,
    actor: row.actor,
    ...(row.detail ? { detail: row.detail } : {}),
    occurredAt: row.occurred_at,
  };
}

const MIGRATION_FILE_HINT = 'supabase/migrations/20261220000000_create_newsletter_campaigns.sql';
const SAFE_ERROR_CODE_REGEX = /^[A-Z0-9_]{3,16}$/;
const MAX_ERROR_MESSAGE_LEN = 200;

function sanitizeSupabaseErrorText(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[REDACTED_JWT]')
    .replace(/\bBearer\s+[^\s"';,]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sb_secret_|sb_publishable_|xkeysib-|xsmtpsib-)[A-Za-z0-9_-]+/g, '[REDACTED_KEY]')
    .replace(/\b(api[-_]?key|authorization)\s*[:=]\s*[^\s,;"]+/gi, '$1=[REDACTED]')
    .replace(/\b(token|secret|password)\s*[:=]\s*[^\s&'";,]+/gi, '$1=[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_MESSAGE_LEN);
}

async function throwSupabaseCampaignError(operation: string, res: Response): Promise<never> {
  const rawBody = await res.text().catch(() => '');
  let code: string | undefined;
  let message: string | undefined;

  try {
    const parsed = JSON.parse(rawBody) as { code?: unknown; message?: unknown };
    if (typeof parsed.code === 'string' && SAFE_ERROR_CODE_REGEX.test(parsed.code.trim())) {
      code = parsed.code.trim();
    }
    if (typeof parsed.message === 'string' && parsed.message.trim().length > 0) {
      message = sanitizeSupabaseErrorText(parsed.message);
    }
  } catch {
    if (rawBody.trim().length > 0 && !rawBody.trim().startsWith('<')) {
      message = sanitizeSupabaseErrorText(rawBody);
    }
  }

  const lowerMsg = (message ?? '').toLowerCase();
  const isMissingSchema =
    res.status === 404 ||
    code === '42P01' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    lowerMsg.includes('does not exist') ||
    lowerMsg.includes('could not find the function') ||
    lowerMsg.includes('could not find the table');

  const codePart = code ? ` [${code}]` : '';
  const msgPart = message ? `: ${message}` : '';

  if (isMissingSchema) {
    throw new Error(
      `Supabase ${operation} failed (HTTP ${res.status})${codePart}${msgPart} — campaign schema/RPC appears missing. Apply ${MIGRATION_FILE_HINT} first.`
    );
  }
  throw new Error(`Supabase ${operation} failed (HTTP ${res.status})${codePart}${msgPart}`);
}

const SEVERITY_ORDER: Record<CampaignRecipientStatus, number> = {
  pending: 0,
  cancelled: 1,
  claimed: 2,
  rejected: 3,
  uncertain: 4,
  suppressed: 5,
  accepted: 6,
  delivered: 7,
  bounced: 8,
  complained: 9,
};

/**
 * Supabase Free (PostgreSQL) campaign store via PostgREST HTTPS API & hardened RPCs.
 * Uses SUPABASE_SERVICE_ROLE_KEY strictly on server/CLI side (RLS blocks anon access).
 */
export class SupabaseCampaignStore implements CampaignStore {
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.baseUrl = supabaseUrl.replace(/\/+$/, '');
    this.serviceRoleKey = serviceRoleKey;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const isOpaqueSecretKey = this.serviceRoleKey.startsWith('sb_secret_');
    return {
      apikey: this.serviceRoleKey,
      ...(isOpaqueSecretKey ? {} : { Authorization: `Bearer ${this.serviceRoleKey}` }),
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  async createCampaign(record: CampaignRecord): Promise<CampaignRecord> {
    const res = await fetch(`${this.baseUrl}/rest/v1/newsletter_campaigns`, {
      method: 'POST',
      headers: this.headers({ Prefer: 'return=representation' }),
      body: JSON.stringify(campaignToRow(record)),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('campaign insert', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : record;
  }

  async getCampaignById(campaignId: string): Promise<CampaignRecord | null> {
    const url = `${this.baseUrl}/rest/v1/newsletter_campaigns?id=eq.${encodeURIComponent(campaignId)}&limit=1`;
    const res = await fetch(url, { method: 'GET', headers: this.headers() });
    if (!res.ok) {
      await throwSupabaseCampaignError('campaign lookup', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : null;
  }

  async getCampaignByIdempotencyKey(key: string): Promise<CampaignRecord | null> {
    const url = `${this.baseUrl}/rest/v1/newsletter_campaigns?idempotency_key=eq.${encodeURIComponent(key)}&limit=1`;
    const res = await fetch(url, { method: 'GET', headers: this.headers() });
    if (!res.ok) {
      await throwSupabaseCampaignError('campaign idempotency lookup', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : null;
  }

  async listCampaigns(limit = 25): Promise<CampaignRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const url = `${this.baseUrl}/rest/v1/newsletter_campaigns?order=created_at.desc&limit=${safeLimit}`;
    const res = await fetch(url, { method: 'GET', headers: this.headers() });
    if (!res.ok) {
      await throwSupabaseCampaignError('campaign list', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    return rows.map(rowToCampaign);
  }

  async updateCampaignStatus(
    campaignId: string,
    updates: {
      status: CampaignStatus;
      expectedStatuses?: CampaignStatus[];
      startedAt?: string;
      completedAt?: string;
      failedAt?: string;
      lastError?: string;
    }
  ): Promise<CampaignRecord | null> {
    const statusFilter =
      updates.expectedStatuses && updates.expectedStatuses.length > 0
        ? `&status=in.(${updates.expectedStatuses.join(',')})`
        : '';
    const url = `${this.baseUrl}/rest/v1/newsletter_campaigns?id=eq.${encodeURIComponent(campaignId)}${statusFilter}`;
    const payload: Record<string, unknown> = { status: updates.status };
    if (updates.startedAt !== undefined) payload.started_at = updates.startedAt;
    if (updates.completedAt !== undefined) payload.completed_at = updates.completedAt;
    if (updates.failedAt !== undefined) payload.failed_at = updates.failedAt;
    if (updates.lastError !== undefined) payload.last_error = updates.lastError;

    const res = await fetch(url, {
      method: 'PATCH',
      headers: this.headers({ Prefer: 'return=representation' }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('campaign status update', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : null;
  }

  async approveCampaign(
    campaignId: string,
    approvedBy: string,
    expectedContentSha256: string
  ): Promise<CampaignRecord | null> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/approve_newsletter_campaign`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_campaign_id: campaignId,
        p_approved_by: approvedBy,
        p_expected_content_sha256: expectedContentSha256,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('approve campaign RPC', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : null;
  }

  async completeCampaign(
    campaignId: string,
    actor: string
  ): Promise<CampaignRecord | null> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/complete_newsletter_campaign`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_campaign_id: campaignId,
        p_actor: actor,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('complete campaign RPC', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : null;
  }

  async cancelCampaign(
    campaignId: string,
    actor: string,
    reason?: string
  ): Promise<CampaignRecord | null> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/cancel_newsletter_campaign`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_campaign_id: campaignId,
        p_actor: actor,
        p_reason: reason ?? null,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('cancel campaign RPC', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : null;
  }

  async insertRecipientsIgnoreDuplicates(
    recipients: CampaignRecipientRecord[]
  ): Promise<number> {
    if (recipients.length === 0) return 0;
    const chunkSize = 200;
    let inserted = 0;
    for (let i = 0; i < recipients.length; i += chunkSize) {
      const chunk = recipients.slice(i, i + chunkSize).map(recipientToRow);
      const url = `${this.baseUrl}/rest/v1/newsletter_campaign_recipients?on_conflict=campaign_id,subscriber_id`;
      const res = await fetch(url, {
        method: 'POST',
        headers: this.headers({ Prefer: 'resolution=ignore-duplicates,return=representation' }),
        body: JSON.stringify(chunk),
      });
      if (!res.ok) {
        await throwSupabaseCampaignError('recipient snapshot insert', res);
      }
      const rows = (await res.json()) as SupabaseRecipientRow[];
      inserted += rows.length;
    }
    return inserted;
  }

  async listCampaignRecipients(
    campaignId: string,
    status?: CampaignRecipientStatus
  ): Promise<CampaignRecipientRecord[]> {
    const pageSize = 500;
    const results: CampaignRecipientRecord[] = [];
    const statusFilter = status ? `&status=eq.${encodeURIComponent(status)}` : '';
    for (let offset = 0; ; offset += pageSize) {
      const url =
        `${this.baseUrl}/rest/v1/newsletter_campaign_recipients` +
        `?campaign_id=eq.${encodeURIComponent(campaignId)}${statusFilter}` +
        `&order=created_at.asc,id.asc&limit=${pageSize}&offset=${offset}`;
      const res = await fetch(url, { method: 'GET', headers: this.headers() });
      if (!res.ok) {
        await throwSupabaseCampaignError('campaign recipients query', res);
      }
      const rows = (await res.json()) as SupabaseRecipientRow[];
      for (const row of rows) results.push(rowToRecipient(row));
      if (rows.length < pageSize) break;
    }
    return results;
  }

  async reconcileStaleClaims(campaignId: string, staleSeconds: number): Promise<number> {
    const safeStale = Number.isFinite(staleSeconds) ? Math.max(Math.floor(staleSeconds), 60) : 300;
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/reconcile_stale_campaign_claims`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_campaign_id: campaignId,
        p_stale_seconds: safeStale,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('stale claim recovery RPC', res);
    }
    const count = (await res.json()) as number;
    return typeof count === 'number' && Number.isFinite(count) ? count : 0;
  }

  async claimRecipientsBatch(
    campaignId: string,
    limit: number
  ): Promise<CampaignRecipientRecord[]> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/claim_campaign_recipients`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_campaign_id: campaignId,
        p_limit: limit,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('claim campaign recipients RPC', res);
    }
    const rows = (await res.json()) as SupabaseRecipientRow[];
    return rows.map(rowToRecipient);
  }

  async getRecipientById(recipientId: string): Promise<CampaignRecipientRecord | null> {
    const url =
      `${this.baseUrl}/rest/v1/newsletter_campaign_recipients` +
      `?id=eq.${encodeURIComponent(recipientId)}&limit=1`;
    const res = await fetch(url, { method: 'GET', headers: this.headers() });
    if (!res.ok) {
      await throwSupabaseCampaignError('recipient lookup by id', res);
    }
    const rows = (await res.json()) as SupabaseRecipientRow[];
    const first = rows[0];
    return first ? rowToRecipient(first) : null;
  }

  async updateRecipient(
    recipientId: string,
    updates: {
      status: CampaignRecipientStatus;
      expectedStatus?: CampaignRecipientStatus;
      expectedAttemptCount?: number;
      messageId?: string;
      acceptedAt?: string;
      deliveredAt?: string;
      lastError?: string;
    }
  ): Promise<CampaignRecipientRecord | null> {
    const expectedStatusFilter = updates.expectedStatus
      ? `&status=eq.${encodeURIComponent(updates.expectedStatus)}`
      : '';
    const expectedAttemptFilter =
      updates.expectedAttemptCount !== undefined
        ? `&attempt_count=eq.${encodeURIComponent(String(updates.expectedAttemptCount))}`
        : '';
    const url =
      `${this.baseUrl}/rest/v1/newsletter_campaign_recipients` +
      `?id=eq.${encodeURIComponent(recipientId)}${expectedStatusFilter}${expectedAttemptFilter}`;
    const payload: Record<string, unknown> = { status: updates.status };
    if (updates.messageId !== undefined) payload.message_id = updates.messageId;
    if (updates.acceptedAt !== undefined) payload.accepted_at = updates.acceptedAt;
    if (updates.deliveredAt !== undefined) payload.delivered_at = updates.deliveredAt;
    if (updates.lastError !== undefined) payload.last_error = updates.lastError;

    const res = await fetch(url, {
      method: 'PATCH',
      headers: this.headers({ Prefer: 'return=representation' }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('recipient update', res);
    }
    const rows = (await res.json()) as SupabaseRecipientRow[];
    const first = rows[0];
    return first ? rowToRecipient(first) : null;
  }

  async reconcileRecipientEvent(params: {
    messageId?: string;
    brevoTag?: string;
    emailHash: string;
    targetStatus: 'accepted' | 'delivered' | 'bounced' | 'complained';
    occurredAt: string;
    error?: string;
  }): Promise<{ recipient: CampaignRecipientRecord | null; changed: boolean }> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/reconcile_campaign_recipient_event`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_message_id: params.messageId ?? null,
        p_brevo_tag: params.brevoTag ?? null,
        p_email_hash: params.emailHash,
        p_target_status: params.targetStatus,
        p_occurred_at: params.occurredAt,
        p_error: params.error ?? null,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('reconcile recipient event RPC', res);
    }
    const rows = (await res.json()) as Array<{
      recipient: SupabaseRecipientRow | null;
      changed: boolean;
    }>;
    const first = rows[0];
    if (!first || !first.recipient) return { recipient: null, changed: false };
    return { recipient: rowToRecipient(first.recipient), changed: Boolean(first.changed) };
  }

  async requeueRejectedRecipients(campaignId: string, actor: string): Promise<number> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/requeue_rejected_campaign_recipients`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        p_campaign_id: campaignId,
        p_actor: actor,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('requeue rejected recipients RPC', res);
    }
    const count = (await res.json()) as number;
    return typeof count === 'number' && Number.isFinite(count) ? count : 0;
  }

  async findRecipientByMessageIdOrTag(params: {
    messageId?: string;
    brevoTag?: string;
    emailHash?: string;
  }): Promise<CampaignRecipientRecord | null> {
    const emailFilter = params.emailHash
      ? `&email_hash=eq.${encodeURIComponent(params.emailHash)}`
      : '';
    if (params.messageId) {
      const url =
        `${this.baseUrl}/rest/v1/newsletter_campaign_recipients` +
        `?message_id=eq.${encodeURIComponent(params.messageId)}${emailFilter}&limit=1`;
      const res = await fetch(url, { method: 'GET', headers: this.headers() });
      if (res.status === 404) return null;
      if (!res.ok) {
        await throwSupabaseCampaignError('recipient message lookup', res);
      }
      const rows = (await res.json()) as SupabaseRecipientRow[];
      const first = rows[0];
      if (first) return rowToRecipient(first);
    }
    if (params.brevoTag) {
      const url =
        `${this.baseUrl}/rest/v1/newsletter_campaign_recipients` +
        `?brevo_tag=eq.${encodeURIComponent(params.brevoTag)}${emailFilter}&limit=1`;
      const res = await fetch(url, { method: 'GET', headers: this.headers() });
      if (res.status === 404) return null;
      if (!res.ok) {
        await throwSupabaseCampaignError('recipient tag lookup', res);
      }
      const rows = (await res.json()) as SupabaseRecipientRow[];
      const first = rows[0];
      if (first) return rowToRecipient(first);
    }
    return null;
  }

  async refreshCampaignCounters(campaignId: string): Promise<CampaignRecord | null> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/refresh_campaign_counters`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ p_campaign_id: campaignId }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('refresh campaign counters RPC', res);
    }
    const rows = (await res.json()) as SupabaseCampaignRow[];
    const first = rows[0];
    return first ? rowToCampaign(first) : null;
  }

  async appendCampaignEvent(event: CampaignEventRecord): Promise<void> {
    const res = await fetch(`${this.baseUrl}/rest/v1/newsletter_campaign_events`, {
      method: 'POST',
      headers: this.headers({ Prefer: 'return=minimal' }),
      body: JSON.stringify({
        id: event.id,
        campaign_id: event.campaignId,
        event_type: event.eventType,
        actor: event.actor,
        detail: event.detail ?? null,
        occurred_at: event.occurredAt,
      }),
    });
    if (!res.ok) {
      await throwSupabaseCampaignError('campaign event insert', res);
    }
  }

  async listCampaignEvents(campaignId: string, limit = 50): Promise<CampaignEventRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const url =
      `${this.baseUrl}/rest/v1/newsletter_campaign_events` +
      `?campaign_id=eq.${encodeURIComponent(campaignId)}` +
      `&order=occurred_at.desc&limit=${safeLimit}`;
    const res = await fetch(url, { method: 'GET', headers: this.headers() });
    if (!res.ok) {
      await throwSupabaseCampaignError('campaign events query', res);
    }
    const rows = (await res.json()) as SupabaseEventRow[];
    return rows.map(rowToEvent);
  }
}

interface FileCampaignSchema {
  campaigns: Record<string, CampaignRecord>;
  recipients: Record<string, CampaignRecipientRecord>;
  events: CampaignEventRecord[];
}

const fileCampaignLocks = new Map<string, Promise<unknown>>();

function recomputeCounters(
  campaign: CampaignRecord,
  recipients: CampaignRecipientRecord[]
): CampaignRecord {
  const own = recipients.filter((r) => r.campaignId === campaign.id);
  return {
    ...campaign,
    recipientCount: own.length,
    acceptedCount: own.filter((r) => r.status === 'accepted' || r.status === 'delivered').length,
    deliveredCount: own.filter((r) => r.status === 'delivered').length,
    rejectedCount: own.filter((r) => r.status === 'rejected' || r.status === 'bounced').length,
    uncertainCount: own.filter((r) => r.status === 'uncertain').length,
    suppressedCount: own.filter((r) => r.status === 'suppressed' || r.status === 'complained').length,
  };
}

/**
 * Local JSON campaign store used exclusively for offline CLI dry-runs and automated tests.
 */
export class FileCampaignStore implements CampaignStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const key = path.resolve(this.filePath);
    const prev = fileCampaignLocks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    fileCampaignLocks.set(
      key,
      next.finally(() => {
        if (fileCampaignLocks.get(key) === next) {
          fileCampaignLocks.delete(key);
        }
      })
    );
    return next;
  }

  private async readState(): Promise<FileCampaignSchema> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<FileCampaignSchema>;
      return {
        campaigns: parsed.campaigns ?? {},
        recipients: parsed.recipients ?? {},
        events: parsed.events ?? [],
      };
    } catch {
      return { campaigns: {}, recipients: {}, events: [] };
    }
  }

  private async writeState(state: FileCampaignSchema): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  async createCampaign(record: CampaignRecord): Promise<CampaignRecord> {
    return this.withLock(async () => {
      const state = await this.readState();
      if (
        record.idempotencyKey &&
        Object.values(state.campaigns).some((c) => c.idempotencyKey === record.idempotencyKey)
      ) {
        throw new Error(`Campaign idempotency key already exists: ${record.idempotencyKey}`);
      }
      state.campaigns[record.id] = { ...record };
      await this.writeState(state);
      return { ...record };
    });
  }

  async getCampaignById(campaignId: string): Promise<CampaignRecord | null> {
    const state = await this.readState();
    const found = state.campaigns[campaignId];
    return found ? { ...found } : null;
  }

  async getCampaignByIdempotencyKey(key: string): Promise<CampaignRecord | null> {
    const state = await this.readState();
    const found = Object.values(state.campaigns).find((c) => c.idempotencyKey === key);
    return found ? { ...found } : null;
  }

  async listCampaigns(limit = 25): Promise<CampaignRecord[]> {
    const state = await this.readState();
    return Object.values(state.campaigns)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async updateCampaignStatus(
    campaignId: string,
    updates: {
      status: CampaignStatus;
      expectedStatuses?: CampaignStatus[];
      startedAt?: string;
      completedAt?: string;
      failedAt?: string;
      lastError?: string;
    }
  ): Promise<CampaignRecord | null> {
    return this.withLock(async () => {
      const state = await this.readState();
      const current = state.campaigns[campaignId];
      if (!current) return null;
      if (updates.expectedStatuses && !updates.expectedStatuses.includes(current.status)) {
        return null;
      }
      const next: CampaignRecord = {
        ...current,
        status: updates.status,
        updatedAt: new Date().toISOString(),
        ...(updates.startedAt !== undefined ? { startedAt: updates.startedAt } : {}),
        ...(updates.completedAt !== undefined ? { completedAt: updates.completedAt } : {}),
        ...(updates.failedAt !== undefined ? { failedAt: updates.failedAt } : {}),
        ...(updates.lastError !== undefined ? { lastError: updates.lastError } : {}),
      };
      state.campaigns[campaignId] = next;
      await this.writeState(state);
      return { ...next };
    });
  }

  async approveCampaign(
    campaignId: string,
    approvedBy: string,
    expectedContentSha256: string
  ): Promise<CampaignRecord | null> {
    return this.withLock(async () => {
      const state = await this.readState();
      const current = state.campaigns[campaignId];
      if (
        !current ||
        current.status !== 'draft' ||
        current.contentSha256 !== expectedContentSha256
      ) {
        return null;
      }
      const nowIso = new Date().toISOString();
      const updated: CampaignRecord = {
        ...current,
        status: 'approved',
        approvedAt: nowIso,
        approvedBy: approvedBy.trim(),
        updatedAt: nowIso,
      };
      state.campaigns[campaignId] = updated;
      state.events.unshift({
        id: `${campaignId}-approved-${Date.now()}`,
        campaignId,
        eventType: 'approved',
        actor: approvedBy.trim(),
        detail: `content_sha256=${updated.contentSha256}`,
        occurredAt: nowIso,
      });
      await this.writeState(state);
      return { ...updated };
    });
  }

  async completeCampaign(
    campaignId: string,
    actor: string
  ): Promise<CampaignRecord | null> {
    return this.withLock(async () => {
      const state = await this.readState();
      const current = state.campaigns[campaignId];
      if (!current || current.status !== 'sending') return null;
      const hasBlocking = Object.values(state.recipients).some(
        (r) =>
          r.campaignId === campaignId &&
          (r.status === 'pending' || r.status === 'claimed' || r.status === 'uncertain')
      );
      if (hasBlocking) return null;
      const nowIso = new Date().toISOString();
      const refreshed = recomputeCounters(current, Object.values(state.recipients));
      const completed: CampaignRecord = {
        ...refreshed,
        status: 'completed',
        completedAt: nowIso,
        updatedAt: nowIso,
      };
      state.campaigns[campaignId] = completed;
      state.events.unshift({
        id: `${campaignId}-completed-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        campaignId,
        eventType: 'completed',
        actor: actor.trim().slice(0, 80) || 'cli',
        detail: `accepted=${completed.acceptedCount}; delivered=${completed.deliveredCount}; rejected=${completed.rejectedCount}; uncertain=${completed.uncertainCount}; suppressed=${completed.suppressedCount}`,
        occurredAt: nowIso,
      });
      await this.writeState(state);
      return { ...completed };
    });
  }

  async cancelCampaign(
    campaignId: string,
    actor: string,
    reason?: string
  ): Promise<CampaignRecord | null> {
    return this.withLock(async () => {
      const state = await this.readState();
      const current = state.campaigns[campaignId];
      if (
        !current ||
        (current.status !== 'draft' &&
          current.status !== 'approved' &&
          current.status !== 'sending')
      ) {
        return null;
      }
      const nowIso = new Date().toISOString();
      let cancelledPending = 0;
      for (const r of Object.values(state.recipients)) {
        if (r.campaignId === campaignId && r.status === 'pending') {
          r.status = 'cancelled';
          r.lastError = reason ?? 'campaign_cancelled';
          r.updatedAt = nowIso;
          cancelledPending += 1;
        }
      }
      const refreshed = recomputeCounters(current, Object.values(state.recipients));
      const updated: CampaignRecord = {
        ...refreshed,
        status: 'cancelled',
        cancelledAt: nowIso,
        updatedAt: nowIso,
        ...(reason ? { lastError: reason } : {}),
      };
      state.campaigns[campaignId] = updated;
      state.events.unshift({
        id: `${campaignId}-cancelled-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        campaignId,
        eventType: 'cancelled',
        actor,
        detail: `${reason ?? 'cancelled'}; cancelled_pending=${cancelledPending}`,
        occurredAt: nowIso,
      });
      await this.writeState(state);
      return { ...updated };
    });
  }

  async insertRecipientsIgnoreDuplicates(
    recipients: CampaignRecipientRecord[]
  ): Promise<number> {
    return this.withLock(async () => {
      const state = await this.readState();
      let inserted = 0;
      const existingList = Object.values(state.recipients);
      for (const rec of recipients) {
        const dup = existingList.some(
          (e) =>
            (e.campaignId === rec.campaignId &&
              (e.subscriberId === rec.subscriberId || e.emailHash === rec.emailHash)) ||
            e.brevoTag === rec.brevoTag
        );
        if (dup) continue;
        state.recipients[rec.id] = { ...rec };
        existingList.push(state.recipients[rec.id]!);
        inserted += 1;
      }
      await this.writeState(state);
      return inserted;
    });
  }

  async listCampaignRecipients(
    campaignId: string,
    status?: CampaignRecipientStatus
  ): Promise<CampaignRecipientRecord[]> {
    const state = await this.readState();
    return Object.values(state.recipients)
      .filter((r) => r.campaignId === campaignId && (!status || r.status === status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async reconcileStaleClaims(campaignId: string, staleSeconds: number): Promise<number> {
    return this.withLock(async () => {
      const state = await this.readState();
      const safeStale = Number.isFinite(staleSeconds) ? Math.max(Math.floor(staleSeconds), 60) : 300;
      const cutoff = Date.now() - safeStale * 1000;
      let count = 0;
      const nowIso = new Date().toISOString();
      for (const r of Object.values(state.recipients)) {
        if (r.campaignId !== campaignId || r.status !== 'claimed' || !r.claimedAt) continue;
        if (Date.parse(r.claimedAt) < cutoff) {
          r.status = 'uncertain';
          r.lastError = 'stale_claim_recovered_to_uncertain';
          r.updatedAt = nowIso;
          count += 1;
        }
      }
      if (count > 0) {
        const current = state.campaigns[campaignId];
        if (current) {
          state.campaigns[campaignId] = recomputeCounters(current, Object.values(state.recipients));
        }
        state.events.unshift({
          id: `${campaignId}-stale-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          campaignId,
          eventType: 'stale_claims_recovered',
          actor: 'system',
          detail: `moved_to_uncertain=${count}; stale_seconds=${safeStale}`,
          occurredAt: nowIso,
        });
        await this.writeState(state);
      }
      return count;
    });
  }

  async claimRecipientsBatch(
    campaignId: string,
    limit: number
  ): Promise<CampaignRecipientRecord[]> {
    return this.withLock(async () => {
      const state = await this.readState();
      const campaign = state.campaigns[campaignId];
      if (!campaign || campaign.status !== 'sending') return [];
      const safeLimit = Math.min(Math.max(limit, 1), 50);
      const pending = Object.values(state.recipients)
        .filter((r) => r.campaignId === campaignId && r.status === 'pending')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .slice(0, safeLimit);
      const nowIso = new Date().toISOString();
      for (const r of pending) {
        r.status = 'claimed';
        r.attemptCount += 1;
        r.claimedAt = nowIso;
        r.lastAttemptAt = nowIso;
        r.updatedAt = nowIso;
      }
      if (pending.length > 0) {
        await this.writeState(state);
      }
      return pending.map((r) => ({ ...r }));
    });
  }

  async getRecipientById(recipientId: string): Promise<CampaignRecipientRecord | null> {
    const state = await this.readState();
    const found = state.recipients[recipientId];
    return found ? { ...found } : null;
  }

  async updateRecipient(
    recipientId: string,
    updates: {
      status: CampaignRecipientStatus;
      expectedStatus?: CampaignRecipientStatus;
      expectedAttemptCount?: number;
      messageId?: string;
      acceptedAt?: string;
      deliveredAt?: string;
      lastError?: string;
    }
  ): Promise<CampaignRecipientRecord | null> {
    return this.withLock(async () => {
      const state = await this.readState();
      const current = state.recipients[recipientId];
      if (!current) return null;
      if (updates.expectedStatus && current.status !== updates.expectedStatus) {
        return null;
      }
      if (
        updates.expectedAttemptCount !== undefined &&
        current.attemptCount !== updates.expectedAttemptCount
      ) {
        return null;
      }
      const next: CampaignRecipientRecord = {
        ...current,
        status: updates.status,
        updatedAt: new Date().toISOString(),
        ...(updates.messageId !== undefined ? { messageId: updates.messageId } : {}),
        ...(updates.acceptedAt !== undefined ? { acceptedAt: updates.acceptedAt } : {}),
        ...(updates.deliveredAt !== undefined ? { deliveredAt: updates.deliveredAt } : {}),
        ...(updates.lastError !== undefined ? { lastError: updates.lastError } : {}),
      };
      state.recipients[recipientId] = next;
      await this.writeState(state);
      return { ...next };
    });
  }

  async reconcileRecipientEvent(params: {
    messageId?: string;
    brevoTag?: string;
    emailHash: string;
    targetStatus: 'accepted' | 'delivered' | 'bounced' | 'complained';
    occurredAt: string;
    error?: string;
  }): Promise<{ recipient: CampaignRecipientRecord | null; changed: boolean }> {
    return this.withLock(async () => {
      const state = await this.readState();
      const list = Object.values(state.recipients);
      const match =
        (params.messageId
          ? list.find((r) => r.emailHash === params.emailHash && r.messageId === params.messageId)
          : undefined) ??
        (params.brevoTag
          ? list.find((r) => r.emailHash === params.emailHash && r.brevoTag === params.brevoTag)
          : undefined);
      if (!match) return { recipient: null, changed: false };

      let changed = false;
      if (
        match.status !== 'suppressed' &&
        match.status !== 'bounced' &&
        match.status !== 'complained' &&
        SEVERITY_ORDER[params.targetStatus] > SEVERITY_ORDER[match.status]
      ) {
        match.status = params.targetStatus;
        if (!match.messageId && params.messageId) match.messageId = params.messageId;
        if (params.targetStatus === 'accepted' || params.targetStatus === 'delivered') {
          match.acceptedAt = match.acceptedAt ?? params.occurredAt;
        }
        if (params.targetStatus === 'delivered') {
          match.deliveredAt = match.deliveredAt ?? params.occurredAt;
        }
        if (
          (params.targetStatus === 'bounced' || params.targetStatus === 'complained') &&
          params.error
        ) {
          match.lastError = params.error;
        }
        match.updatedAt = new Date().toISOString();
        const campaign = state.campaigns[match.campaignId];
        if (campaign) {
          state.campaigns[match.campaignId] = recomputeCounters(campaign, Object.values(state.recipients));
        }
        await this.writeState(state);
        changed = true;
      }

      return { recipient: { ...match }, changed };
    });
  }

  async requeueRejectedRecipients(campaignId: string, actor: string): Promise<number> {
    return this.withLock(async () => {
      const state = await this.readState();
      const campaign = state.campaigns[campaignId];
      if (!campaign) {
        throw new Error(`Campaign not found (id=${campaignId})`);
      }
      if (campaign.status === 'cancelled') {
        throw new Error(`Cannot requeue recipients on a cancelled campaign (id=${campaignId})`);
      }
      let count = 0;
      const nowIso = new Date().toISOString();
      for (const r of Object.values(state.recipients)) {
        if (r.campaignId === campaignId && r.status === 'rejected') {
          r.status = 'pending';
          r.lastError = 'requeued_after_definite_rejection';
          r.updatedAt = nowIso;
          count += 1;
        }
      }
      if (count > 0 && campaign.status === 'completed') {
        campaign.status = 'sending';
        delete campaign.completedAt;
        campaign.updatedAt = nowIso;
      }
      state.campaigns[campaignId] = recomputeCounters(campaign, Object.values(state.recipients));
      state.events.unshift({
        id: `${campaignId}-requeue-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        campaignId,
        eventType: 'rejected_requeued',
        actor: actor.trim().slice(0, 80) || 'cli',
        detail: `requeued_rejected=${count}`,
        occurredAt: nowIso,
      });
      await this.writeState(state);
      return count;
    });
  }

  async findRecipientByMessageIdOrTag(params: {
    messageId?: string;
    brevoTag?: string;
    emailHash?: string;
  }): Promise<CampaignRecipientRecord | null> {
    const state = await this.readState();
    const list = Object.values(state.recipients);
    const hashMatches = (r: CampaignRecipientRecord) =>
      !params.emailHash || r.emailHash === params.emailHash;
    if (params.messageId) {
      const byMsg = list.find((r) => r.messageId === params.messageId && hashMatches(r));
      if (byMsg) return { ...byMsg };
    }
    if (params.brevoTag) {
      const byTag = list.find((r) => r.brevoTag === params.brevoTag && hashMatches(r));
      if (byTag) return { ...byTag };
    }
    return null;
  }

  async refreshCampaignCounters(campaignId: string): Promise<CampaignRecord | null> {
    return this.withLock(async () => {
      const state = await this.readState();
      const current = state.campaigns[campaignId];
      if (!current) return null;
      const updated = recomputeCounters(current, Object.values(state.recipients));
      state.campaigns[campaignId] = updated;
      await this.writeState(state);
      return { ...updated };
    });
  }

  async appendCampaignEvent(event: CampaignEventRecord): Promise<void> {
    return this.withLock(async () => {
      const state = await this.readState();
      state.events.unshift({ ...event });
      state.events = state.events.slice(0, 2000);
      await this.writeState(state);
    });
  }

  async listCampaignEvents(campaignId: string, limit = 50): Promise<CampaignEventRecord[]> {
    const state = await this.readState();
    return state.events
      .filter((e) => e.campaignId === campaignId)
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, limit);
  }
}

export function createCampaignStore(): CampaignStore {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (supabaseUrl && serviceRoleKey) {
    assertStagingDatabaseIsolation(supabaseUrl);
    return new SupabaseCampaignStore(supabaseUrl, serviceRoleKey);
  }
  const isVercel = process.env.VERCEL === '1';
  if (
    !isVercel &&
    process.env.NODE_ENV !== 'production' &&
    process.env.NEWSLETTER_STORAGE === 'file' &&
    process.env.NEWSLETTER_LOCAL_CAMPAIGN_STORE_PATH
  ) {
    return new FileCampaignStore(process.env.NEWSLETTER_LOCAL_CAMPAIGN_STORE_PATH);
  }
  throw new NewsletterConfigError(
    'CAMPAIGN_STORAGE_NOT_CONFIGURED',
    'Campaign database is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
    503
  );
}
