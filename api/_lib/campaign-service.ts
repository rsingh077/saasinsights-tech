import crypto from 'node:crypto';
import type {
  CampaignBatchSummary,
  CampaignDraftInput,
  CampaignEventRecord,
  CampaignRecipientRecord,
  CampaignRecipientStatus,
  CampaignRecord,
  CampaignStore,
} from './campaign-types.js';
import {
  CampaignValidationError,
  computeCampaignContentSha256,
  injectUnsubscribeUrl,
  renderCampaignTemplates,
  validateCampaignDraftInput,
} from './campaign-template.js';
import {
  OFFICIAL_NEWSLETTER_SENDER_EMAIL,
  OFFICIAL_NEWSLETTER_SENDER_NAME,
} from './email-provider.js';
import {
  deriveUnsubscribeToken,
  normalizeAndValidateEmail,
  sha256,
} from './newsletter-service.js';
import type { EmailProvider, NewsletterStore } from './newsletter-types.js';
import { EmailProviderError, NewsletterConfigError } from './newsletter-types.js';
import {
  assertStagingRecipientAllowed,
  checkStagingRecipient,
  loadStagingAllowlist,
} from './staging-guard.js';

const SITE_ORIGIN = 'https://www.saasinsights.tech';
const DEFAULT_STALE_CLAIM_SECONDS = 300;

export class CampaignLifecycleError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CampaignLifecycleError';
    this.code = code;
  }
}

const GENERIC_APPROVAL_ACTORS = new Set(['cli', 'system', 'admin', 'root', 'bot', 'unknown']);

function validateApprovalActor(raw: string): string {
  const actor = raw.trim();
  if (
    actor.length < 3 ||
    actor.length > 80 ||
    /[\r\n]/.test(actor) ||
    GENERIC_APPROVAL_ACTORS.has(actor.toLowerCase())
  ) {
    throw new CampaignValidationError(
      'INVALID_ACTOR',
      'approvedBy must be a specific operator identity (3-80 chars, no generic placeholder like cli/admin/system).'
    );
  }
  return actor;
}

function buildBrevoTag(campaignId: string, recipientId: string): string {
  return `cmp-${campaignId.replace(/-/g, '').slice(0, 12)}-${recipientId.replace(/-/g, '').slice(0, 12)}`;
}

function classifyCampaignSendError(err: unknown): {
  isUncertain: boolean;
  label: string;
} {
  if (err instanceof EmailProviderError) {
    return {
      isUncertain: err.isUncertain,
      label: `${err.kind}: ${err.message}`.slice(0, 220),
    };
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return { isUncertain: true, label: `timeout: ${err.message}`.slice(0, 220) };
  }
  return {
    isUncertain: true,
    label: `network: ${err instanceof Error ? err.message : 'unknown'}`.slice(0, 220),
  };
}

export async function createCampaignDraft(
  input: CampaignDraftInput,
  deps: { campaignStore: CampaignStore; actor?: string; nowMs?: number }
): Promise<{ campaign: CampaignRecord; created: boolean }> {
  const validated = validateCampaignDraftInput(input);
  const contentSha256 = computeCampaignContentSha256({
    subject: validated.subject,
    preheader: validated.preheader,
    blocks: validated.blocks,
  });

  if (validated.idempotencyKey) {
    const existing = await deps.campaignStore.getCampaignByIdempotencyKey(validated.idempotencyKey);
    if (existing) {
      if (existing.contentSha256 !== contentSha256) {
        throw new CampaignLifecycleError(
          'IDEMPOTENCY_KEY_CONFLICT',
          `Idempotency key '${validated.idempotencyKey}' is already bound to different campaign content.`
        );
      }
      return { campaign: existing, created: false };
    }
  }

  const rendered = renderCampaignTemplates({
    subject: validated.subject,
    preheader: validated.preheader,
    blocks: validated.blocks,
  });

  const nowIso = new Date(deps.nowMs ?? Date.now()).toISOString();
  const draft: CampaignRecord = {
    id: crypto.randomUUID(),
    ...(validated.idempotencyKey ? { idempotencyKey: validated.idempotencyKey } : {}),
    name: validated.name,
    subject: validated.subject,
    ...(validated.preheader ? { preheader: validated.preheader } : {}),
    contentBlocks: validated.blocks,
    contentSha256,
    htmlBody: rendered.htmlBody,
    textBody: rendered.textBody,
    status: 'draft',
    batchSize: validated.batchSize,
    recipientCount: 0,
    acceptedCount: 0,
    deliveredCount: 0,
    rejectedCount: 0,
    uncertainCount: 0,
    suppressedCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const saved = await deps.campaignStore.createCampaign(draft);
  await deps.campaignStore.appendCampaignEvent({
    id: crypto.randomUUID(),
    campaignId: saved.id,
    eventType: 'created',
    actor: (deps.actor || 'cli').trim().slice(0, 80),
    detail: `content_sha256=${saved.contentSha256}; batch_size=${saved.batchSize}`,
    occurredAt: nowIso,
  });

  return { campaign: saved, created: true };
}

/**
 * Safe campaign preview. Never adds the recipient to newsletter_campaign_recipients
 * and never increments production counters. Only sends externally if `sendEmail === true`.
 */
export async function previewCampaign(
  params: {
    campaignId: string;
    toEmail: string;
    sendEmail?: boolean;
    actor?: string;
  },
  deps: { campaignStore: CampaignStore; emailProvider?: EmailProvider; nowMs?: number }
): Promise<{
  campaignId: string;
  subject: string;
  contentSha256: string;
  html: string;
  text: string;
  sent: boolean;
  messageId?: string;
}> {
  const email = normalizeAndValidateEmail(params.toEmail);
  if (!email) {
    throw new CampaignValidationError('INVALID_EMAIL', 'Please provide a valid preview email address.');
  }
  const campaign = await deps.campaignStore.getCampaignById(params.campaignId);
  if (!campaign) {
    throw new CampaignLifecycleError('CAMPAIGN_NOT_FOUND', 'Campaign not found.');
  }

  const previewUnsubUrl = `${SITE_ORIGIN}/api/newsletter/unsubscribe?preview=true`;
  const rendered = injectUnsubscribeUrl(
    { htmlBody: campaign.htmlBody, textBody: campaign.textBody },
    previewUnsubUrl
  );
  const previewSubject = `[PREVIEW] ${campaign.subject}`;

  let sent = false;
  let messageId: string | undefined;

  if (params.sendEmail) {
    assertStagingRecipientAllowed(email);
    if (!deps.emailProvider) {
      throw new NewsletterConfigError(
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        'Preview email delivery requires a configured email provider.',
        503
      );
    }
    const dispatch = await deps.emailProvider.send({
      senderName: OFFICIAL_NEWSLETTER_SENDER_NAME,
      senderEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
      replyToEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
      to: email,
      subject: previewSubject,
      html: rendered.html,
      text: rendered.text,
      tags: ['campaign-preview', `preview-${campaign.id.replace(/-/g, '').slice(0, 12)}`],
    });
    sent = dispatch.accepted;
    messageId = dispatch.messageId;
  }

  await deps.campaignStore.appendCampaignEvent({
    id: crypto.randomUUID(),
    campaignId: campaign.id,
    eventType: 'previewed',
    actor: (params.actor || 'cli').trim().slice(0, 80),
    detail: sent ? `preview_sent; message_id=${messageId ?? 'unknown'}` : 'preview_rendered_locally',
    occurredAt: new Date(deps.nowMs ?? Date.now()).toISOString(),
  });

  return {
    campaignId: campaign.id,
    subject: previewSubject,
    contentSha256: campaign.contentSha256,
    html: rendered.html,
    text: rendered.text,
    sent,
    ...(messageId ? { messageId } : {}),
  };
}

/**
 * Atomic, content-hash-bound approval: draft -> approved.
 * Fails if the campaign is not in draft state or if the expected SHA-256 does not match.
 */
export async function approveCampaign(
  params: { campaignId: string; approvedBy: string; expectedContentSha256: string },
  deps: { campaignStore: CampaignStore }
): Promise<CampaignRecord> {
  const approvedBy = validateApprovalActor(params.approvedBy);
  const existing = await deps.campaignStore.getCampaignById(params.campaignId);
  if (!existing) {
    throw new CampaignLifecycleError('CAMPAIGN_NOT_FOUND', 'Campaign not found.');
  }
  if (existing.status !== 'draft') {
    throw new CampaignLifecycleError(
      'INVALID_STATE_TRANSITION',
      `Campaign cannot be approved from status '${existing.status}'.`
    );
  }
  if (existing.contentSha256 !== params.expectedContentSha256.trim().toLowerCase()) {
    throw new CampaignLifecycleError(
      'CONTENT_HASH_MISMATCH',
      'expectedContentSha256 does not match the current campaign content.'
    );
  }

  const approved = await deps.campaignStore.approveCampaign(
    params.campaignId,
    approvedBy,
    params.expectedContentSha256.trim().toLowerCase()
  );
  if (!approved) {
    throw new CampaignLifecycleError(
      'APPROVAL_CONFLICT',
      'Campaign approval conflicted with another update. Reload campaign status.'
    );
  }
  return approved;
}

/**
 * Dispatches at most one conservative batch of an approved or sending campaign.
 * - Never sends a draft, cancelled, failed, or completed campaign.
 * - Snapshots eligible subscribers (status='confirmed' AND suppression_status='none')
 *   idempotently on transition approved -> sending.
 * - Recovers stale `claimed` rows to `uncertain` (never back to `pending`).
 * - Rechecks live subscriber suppression immediately before each individual send.
 * - Rechecks campaign cancellation status before each individual send.
 */
export async function dispatchCampaignBatch(
  params: {
    campaignId: string;
    batchSize?: number;
    staleClaimSeconds?: number;
    dryRun?: boolean;
    actor?: string;
    siteOrigin?: string;
  },
  deps: {
    campaignStore: CampaignStore;
    newsletterStore: NewsletterStore;
    emailProvider: EmailProvider;
    nowMs?: number;
  }
): Promise<CampaignBatchSummary> {
  const actor = (params.actor || 'cli').trim().slice(0, 80);
  const nowIso = new Date(deps.nowMs ?? Date.now()).toISOString();
  const siteOrigin = params.siteOrigin || SITE_ORIGIN;

  let campaign = await deps.campaignStore.getCampaignById(params.campaignId);
  if (!campaign) {
    throw new CampaignLifecycleError('CAMPAIGN_NOT_FOUND', 'Campaign not found.');
  }

  if (campaign.status === 'draft') {
    throw new CampaignLifecycleError(
      'APPROVAL_REQUIRED',
      'Campaign is still in draft status and must be explicitly approved before sending.'
    );
  }
  if (campaign.status === 'cancelled' || campaign.status === 'failed' || campaign.status === 'completed') {
    throw new CampaignLifecycleError(
      'CAMPAIGN_NOT_SENDABLE',
      `Campaign cannot be dispatched from status '${campaign.status}'.`
    );
  }

  // First-time start: snapshot authoritative eligible audience idempotently and move approved -> sending
  if (campaign.status === 'approved') {
    if (!params.dryRun) {
      // Fail closed before starting campaign if staging allowlist or dedicated unsubscribe HMAC secret is missing
      loadStagingAllowlist();
      deriveUnsubscribeToken(campaign.id, sha256('preflight'));
    }
    const eligible = await deps.newsletterStore.listDeliverableSubscribers();
    const recipients: CampaignRecipientRecord[] = eligible.map((sub) => {
      const recipientId = crypto.randomUUID();
      return {
        id: recipientId,
        campaignId: campaign!.id,
        subscriberId: sub.id,
        emailHash: sub.emailHash,
        status: 'pending',
        attemptCount: 0,
        brevoTag: buildBrevoTag(campaign!.id, recipientId),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    });

    if (params.dryRun) {
      return {
        campaignId: campaign.id,
        status: campaign.status,
        staleClaimsRecovered: 0,
        claimed: 0,
        accepted: 0,
        rejected: 0,
        uncertain: 0,
        suppressed: 0,
        skippedCancelled: 0,
        skippedStale: 0,
        remainingPending: recipients.length,
        remainingClaimed: 0,
        remainingUncertain: 0,
        dryRun: true,
      };
    }

    await deps.campaignStore.insertRecipientsIgnoreDuplicates(recipients);
    const started = await deps.campaignStore.updateCampaignStatus(campaign.id, {
      status: 'sending',
      expectedStatuses: ['approved'],
      startedAt: nowIso,
    });
    if (!started) {
      campaign = await deps.campaignStore.getCampaignById(campaign.id);
      if (!campaign || campaign.status !== 'sending') {
        throw new CampaignLifecycleError(
          'START_CONFLICT',
          'Campaign status changed before dispatch could start.'
        );
      }
    } else {
      campaign = started;
      await deps.campaignStore.appendCampaignEvent({
        id: crypto.randomUUID(),
        campaignId: campaign.id,
        eventType: 'started',
        actor,
        detail: `snapshotted_eligible=${recipients.length}`,
        occurredAt: nowIso,
      });
    }
    await deps.campaignStore.refreshCampaignCounters(campaign.id);
  }

  if (params.dryRun) {
    const [pending, claimed, uncertainRows] = await Promise.all([
      deps.campaignStore.listCampaignRecipients(campaign.id, 'pending'),
      deps.campaignStore.listCampaignRecipients(campaign.id, 'claimed'),
      deps.campaignStore.listCampaignRecipients(campaign.id, 'uncertain'),
    ]);
    return {
      campaignId: campaign.id,
      status: campaign.status,
      staleClaimsRecovered: 0,
      claimed: 0,
      accepted: 0,
      rejected: 0,
      uncertain: 0,
      suppressed: 0,
      skippedCancelled: 0,
      skippedStale: 0,
      remainingPending: pending.length,
      remainingClaimed: claimed.length,
      remainingUncertain: uncertainRows.length,
      dryRun: true,
    };
  }

  // Fail closed before claiming any recipients if staging allowlist or dedicated unsubscribe HMAC secret is missing
  loadStagingAllowlist();
  deriveUnsubscribeToken(campaign.id, sha256('preflight'));

  // Recover stale claims safely to `uncertain` (NEVER back to `pending`)
  const staleClaimsRecovered = await deps.campaignStore.reconcileStaleClaims(
    campaign.id,
    params.staleClaimSeconds ?? DEFAULT_STALE_CLAIM_SECONDS
  );

  const effectiveLimit = Math.min(Math.max(params.batchSize ?? campaign.batchSize, 1), 50);
  const claimedBatch = await deps.campaignStore.claimRecipientsBatch(campaign.id, effectiveLimit);

  let accepted = 0;
  let rejected = 0;
  let uncertain = 0;
  let suppressed = 0;
  let skippedCancelled = 0;
  let skippedStale = 0;

  for (const recipient of claimedBatch) {
    // Check cancellation between individual sends
    const freshCampaign = await deps.campaignStore.getCampaignById(campaign.id);
    if (!freshCampaign || freshCampaign.status !== 'sending') {
      // Never send after cancellation; conditionally cancel only if still claimed by this worker
      await deps.campaignStore.updateRecipient(recipient.id, {
        status: 'cancelled',
        expectedStatus: 'claimed',
        expectedAttemptCount: recipient.attemptCount,
        lastError: 'campaign_cancelled_before_send',
      });
      skippedCancelled += 1;
      continue;
    }

    // Re-verify claim ownership (status + attemptCount) immediately before provider send.
    // Note: an unavoidable TOCTOU window still exists between this DB read and Brevo
    // accepting the external HTTP POST (Brevo lacks a server-side idempotency key for
    // /v3/smtp/email); stale/uncertain recovery ensures we do not blind-resend afterward.
    const freshRecipient = await deps.campaignStore.getRecipientById(recipient.id);
    if (
      !freshRecipient ||
      freshRecipient.status !== 'claimed' ||
      freshRecipient.attemptCount !== recipient.attemptCount
    ) {
      skippedStale += 1;
      continue;
    }

    // Fresh suppression check immediately before each individual send
    const subscriber = await deps.newsletterStore.getSubscriberByEmailHash(recipient.emailHash);
    if (
      !subscriber ||
      subscriber.status !== 'confirmed' ||
      subscriber.suppressionStatus !== 'none'
    ) {
      const reason = !subscriber
        ? 'subscriber_missing'
        : `suppressed_before_send:${subscriber.status}:${subscriber.suppressionStatus}`;
      await deps.campaignStore.updateRecipient(recipient.id, {
        status: 'suppressed',
        expectedStatus: 'claimed',
        expectedAttemptCount: recipient.attemptCount,
        lastError: reason,
      });
      suppressed += 1;
      continue;
    }

    // Fresh staging allowlist check immediately before each individual send
    const stagingAllowed = checkStagingRecipient(subscriber.email);
    if (!stagingAllowed.allowed) {
      await deps.campaignStore.updateRecipient(recipient.id, {
        status: 'suppressed',
        expectedStatus: 'claimed',
        expectedAttemptCount: recipient.attemptCount,
        lastError: 'staging_allowlist_blocked',
      });
      suppressed += 1;
      continue;
    }

    // Derive stable, non-rotating unsubscribe token and ensure it matches stored hash
    const derivedUnsub = deriveUnsubscribeToken(subscriber.id, subscriber.emailHash);
    if (sha256(derivedUnsub) !== subscriber.unsubscribeTokenHash) {
      await deps.campaignStore.updateRecipient(recipient.id, {
        status: 'rejected',
        expectedStatus: 'claimed',
        expectedAttemptCount: recipient.attemptCount,
        lastError: 'unsubscribe_token_hash_mismatch',
      });
      rejected += 1;
      continue;
    }

    const unsubscribeUrl = `${siteOrigin}/api/newsletter/unsubscribe?token=${derivedUnsub}`;
    const content = injectUnsubscribeUrl(
      { htmlBody: campaign.htmlBody, textBody: campaign.textBody },
      unsubscribeUrl
    );

    let dispatch: { provider: 'brevo' | 'test-sink'; messageId: string; accepted: boolean };
    try {
      dispatch = await deps.emailProvider.send({
        senderName: OFFICIAL_NEWSLETTER_SENDER_NAME,
        senderEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
        replyToEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
        to: subscriber.email,
        subject: campaign.subject,
        html: content.html,
        text: content.text,
        headers: {
          'List-Unsubscribe': `<${unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        tags: ['campaign', recipient.brevoTag],
      });
    } catch (err) {
      if (err instanceof NewsletterConfigError) {
        await deps.campaignStore.updateRecipient(recipient.id, {
          status: 'rejected',
          expectedStatus: 'claimed',
          expectedAttemptCount: recipient.attemptCount,
          lastError: err.code,
        });
        throw err;
      }
      const classified = classifyCampaignSendError(err);
      if (classified.isUncertain) {
        // Do NOT blind-retry uncertain outcomes (timeout / network / 5xx).
        // Conditional guard ensures a fast webhook cannot be overwritten.
        await deps.campaignStore.updateRecipient(recipient.id, {
          status: 'uncertain',
          expectedStatus: 'claimed',
          expectedAttemptCount: recipient.attemptCount,
          lastError: classified.label,
        });
        try {
          await deps.newsletterStore.appendDeliveryLog({
            id: crypto.randomUUID(),
            campaignId: campaign.id,
            emailHash: recipient.emailHash,
            event: 'delivery_delayed',
            occurredAt: new Date().toISOString(),
            detail: `campaign_uncertain:${classified.label}`,
          });
        } catch {
          // Recipient row already holds durable uncertain state.
        }
        uncertain += 1;
      } else {
        // Conditional guard ensures a fast webhook cannot be overwritten.
        await deps.campaignStore.updateRecipient(recipient.id, {
          status: 'rejected',
          expectedStatus: 'claimed',
          expectedAttemptCount: recipient.attemptCount,
          lastError: classified.label,
        });
        try {
          await deps.newsletterStore.appendDeliveryLog({
            id: crypto.randomUUID(),
            campaignId: campaign.id,
            emailHash: recipient.emailHash,
            event: 'delivery_delayed',
            occurredAt: new Date().toISOString(),
            detail: `campaign_rejected:${classified.label}`,
          });
        } catch {
          // Recipient row already holds durable rejected state.
        }
        rejected += 1;
      }
      continue;
    }

    // Separate post-accept DB persistence from provider send() error handling AND
    // use severity-guarded `reconcileRecipientEvent()` so a fast delivered/bounced/
    // complained webhook that arrived before send() returned is NEVER downgraded.
    const sentAt = new Date().toISOString();
    let acceptedResult: { recipient: CampaignRecipientRecord | null; changed: boolean };
    try {
      acceptedResult = await deps.campaignStore.reconcileRecipientEvent({
        messageId: dispatch.messageId,
        brevoTag: recipient.brevoTag,
        emailHash: recipient.emailHash,
        targetStatus: 'accepted',
        occurredAt: sentAt,
      });
    } catch {
      uncertain += 1;
      continue;
    }
    if (acceptedResult.changed) {
      try {
        await deps.newsletterStore.appendDeliveryLog({
          id: crypto.randomUUID(),
          campaignId: campaign.id,
          emailHash: recipient.emailHash,
          event: 'sent',
          messageId: dispatch.messageId,
          occurredAt: sentAt,
          detail: `campaign_accepted:${dispatch.provider}:${recipient.brevoTag}`,
        });
      } catch {
        // Recipient row already holds durable accepted state & messageId.
      }
    }
    accepted += 1;
  }

  await deps.campaignStore.appendCampaignEvent({
    id: crypto.randomUUID(),
    campaignId: campaign.id,
    eventType: 'batch_dispatched',
    actor,
    detail: `claimed=${claimedBatch.length}; accepted=${accepted}; rejected=${rejected}; uncertain=${uncertain}; suppressed=${suppressed}; skipped_cancelled=${skippedCancelled}; skipped_stale=${skippedStale}`,
    occurredAt: new Date().toISOString(),
  });

  const [allRemainingPending, allRemainingClaimed, allRemainingUncertain] = await Promise.all([
    deps.campaignStore.listCampaignRecipients(campaign.id, 'pending'),
    deps.campaignStore.listCampaignRecipients(campaign.id, 'claimed'),
    deps.campaignStore.listCampaignRecipients(campaign.id, 'uncertain'),
  ]);
  let finalCampaign = await deps.campaignStore.refreshCampaignCounters(campaign.id);

  // NEVER complete a campaign while pending, claimed, OR uncertain recipients remain.
  if (
    finalCampaign &&
    finalCampaign.status === 'sending' &&
    allRemainingPending.length === 0 &&
    allRemainingClaimed.length === 0 &&
    allRemainingUncertain.length === 0
  ) {
    const completed = await deps.campaignStore.completeCampaign(campaign.id, actor);
    if (completed) {
      finalCampaign = completed;
    }
  }

  return {
    campaignId: campaign.id,
    status: finalCampaign?.status ?? campaign.status,
    staleClaimsRecovered,
    claimed: claimedBatch.length,
    accepted,
    rejected,
    uncertain,
    suppressed,
    skippedCancelled,
    skippedStale,
    remainingPending: allRemainingPending.length,
    remainingClaimed: allRemainingClaimed.length,
    remainingUncertain: allRemainingUncertain.length,
    dryRun: false,
  };
}

/**
 * Reconciles uncertain or stale-claimed recipients against Brevo's read-only
 * transactional events API using the recipient's unique brevo_tag.
 * Never resends emails.
 */
export async function reconcileCampaignRecipients(
  campaignId: string,
  deps: {
    campaignStore: CampaignStore;
    newsletterStore: NewsletterStore;
    emailProvider: EmailProvider;
    staleClaimSeconds?: number;
    actor?: string;
  }
): Promise<{
  campaignId: string;
  staleClaimsRecovered: number;
  checked: number;
  resolved: number;
  stillUncertain: number;
}> {
  const campaign = await deps.campaignStore.getCampaignById(campaignId);
  if (!campaign) {
    throw new CampaignLifecycleError('CAMPAIGN_NOT_FOUND', 'Campaign not found.');
  }

  const staleClaimsRecovered = await deps.campaignStore.reconcileStaleClaims(
    campaignId,
    deps.staleClaimSeconds ?? DEFAULT_STALE_CLAIM_SECONDS
  );

  const uncertainRows = await deps.campaignStore.listCampaignRecipients(campaignId, 'uncertain');
  let resolved = 0;
  let stillUncertain = 0;

  for (const recipient of uncertainRows) {
    if (typeof deps.emailProvider.lookupEmailEventByTag !== 'function') {
      stillUncertain += 1;
      continue;
    }
    const subscriber = await deps.newsletterStore.getSubscriberByEmailHash(recipient.emailHash);
    if (!subscriber) {
      stillUncertain += 1;
      continue;
    }

    const lookup = await deps.emailProvider.lookupEmailEventByTag({
      email: subscriber.email,
      tag: recipient.brevoTag,
      sinceIso: campaign.startedAt ?? campaign.createdAt,
    });
    if (!lookup.found) {
      stillUncertain += 1;
      continue;
    }

    const occurredAt = lookup.occurredAt ?? new Date().toISOString();
    const targetStatus = lookup.status;
    const logEvent =
      targetStatus === 'delivered'
        ? 'delivered'
        : targetStatus === 'accepted'
          ? 'sent'
          : targetStatus === 'bounced'
            ? 'bounced'
            : 'complained';

    const { recipient: updated, changed } = await deps.campaignStore.reconcileRecipientEvent({
      messageId: lookup.messageId,
      brevoTag: recipient.brevoTag,
      emailHash: recipient.emailHash,
      targetStatus,
      occurredAt,
      ...(targetStatus === 'bounced' || targetStatus === 'complained'
        ? { error: `reconciled_${targetStatus}` }
        : {}),
    });

    if (updated && changed) {
      try {
        await deps.newsletterStore.appendDeliveryLog({
          id: crypto.randomUUID(),
          campaignId,
          emailHash: recipient.emailHash,
          event: logEvent,
          messageId: lookup.messageId,
          occurredAt,
          detail: `campaign_reconciled:${deps.emailProvider.name}:${recipient.brevoTag}`,
        });
      } catch {
        // Recipient state & counters are already updated atomically.
      }
      resolved += 1;
    } else if (updated && updated.status !== 'uncertain') {
      // Concurrent webhook already resolved this recipient to a higher/equal status.
      resolved += 1;
    } else {
      stillUncertain += 1;
    }
  }

  const [remPending, remClaimed, remUncertain] = await Promise.all([
    deps.campaignStore.listCampaignRecipients(campaignId, 'pending'),
    deps.campaignStore.listCampaignRecipients(campaignId, 'claimed'),
    deps.campaignStore.listCampaignRecipients(campaignId, 'uncertain'),
  ]);
  await deps.campaignStore.refreshCampaignCounters(campaignId);
  await deps.campaignStore.appendCampaignEvent({
    id: crypto.randomUUID(),
    campaignId,
    eventType: 'reconciled',
    actor: (deps.actor || 'cli').trim().slice(0, 80),
    detail: `stale_recovered=${staleClaimsRecovered}; checked=${uncertainRows.length}; resolved=${resolved}; still_uncertain=${stillUncertain}`,
    occurredAt: new Date().toISOString(),
  });

  if (
    campaign.status === 'sending' &&
    remPending.length === 0 &&
    remClaimed.length === 0 &&
    remUncertain.length === 0
  ) {
    await deps.campaignStore.completeCampaign(
      campaignId,
      (deps.actor || 'cli').trim().slice(0, 80)
    );
  }

  return {
    campaignId,
    staleClaimsRecovered,
    checked: uncertainRows.length,
    resolved,
    stillUncertain,
  };
}

/**
 * Requeues ONLY explicitly `rejected` recipients (definite 4xx/429 non-acceptance).
 * Never touches `uncertain`, `claimed`, `accepted`, `delivered`, `suppressed`,
 * `bounced`, or `complained` recipients.
 */
export async function requeueRejectedCampaignRecipients(
  params: { campaignId: string; actor: string },
  deps: { campaignStore: CampaignStore }
): Promise<number> {
  const actor = validateApprovalActor(params.actor);
  const campaign = await deps.campaignStore.getCampaignById(params.campaignId);
  if (!campaign) {
    throw new CampaignLifecycleError('CAMPAIGN_NOT_FOUND', 'Campaign not found.');
  }
  if (campaign.status === 'cancelled') {
    throw new CampaignLifecycleError(
      'CAMPAIGN_CANCELLED',
      'Cannot requeue recipients on a cancelled campaign.'
    );
  }
  return deps.campaignStore.requeueRejectedRecipients(params.campaignId, actor);
}

export async function cancelCampaign(
  params: { campaignId: string; actor: string; reason?: string },
  deps: { campaignStore: CampaignStore }
): Promise<CampaignRecord> {
  const actor = validateApprovalActor(params.actor);
  const cancelled = await deps.campaignStore.cancelCampaign(
    params.campaignId,
    actor,
    params.reason?.trim().slice(0, 200)
  );
  if (!cancelled) {
    throw new CampaignLifecycleError(
      'CANNOT_CANCEL',
      'Campaign not found or already in a terminal state.'
    );
  }
  return cancelled;
}

export async function reconcileCampaignFromWebhook(
  params: {
    messageId?: string;
    brevoTag?: string;
    emailHash: string;
    brevoEvent: string;
    occurredAt: string;
  },
  deps: { campaignStore: CampaignStore }
): Promise<{ matched: boolean; campaignId?: string; recipientId?: string }> {
  if (!params.messageId && !params.brevoTag) {
    return { matched: false };
  }

  let incoming: 'accepted' | 'delivered' | 'bounced' | 'complained' | null = null;
  if (params.brevoEvent === 'request' || params.brevoEvent === 'sent') {
    incoming = 'accepted';
  } else if (params.brevoEvent === 'delivered') {
    incoming = 'delivered';
  } else if (
    params.brevoEvent === 'hard_bounce' ||
    params.brevoEvent === 'invalid' ||
    params.brevoEvent === 'invalid_email' ||
    params.brevoEvent === 'blocked'
  ) {
    incoming = 'bounced';
  } else if (params.brevoEvent === 'spam') {
    incoming = 'complained';
  }

  if (incoming) {
    const { recipient } = await deps.campaignStore.reconcileRecipientEvent({
      messageId: params.messageId,
      brevoTag: params.brevoTag,
      emailHash: params.emailHash,
      targetStatus: incoming,
      occurredAt: params.occurredAt,
      ...(incoming === 'bounced' || incoming === 'complained'
        ? { error: `webhook_${params.brevoEvent}` }
        : {}),
    });
    if (!recipient) return { matched: false };
    return {
      matched: true,
      campaignId: recipient.campaignId,
      recipientId: recipient.id,
    };
  }

  const recipient = await deps.campaignStore.findRecipientByMessageIdOrTag({
    messageId: params.messageId,
    brevoTag: params.brevoTag,
    emailHash: params.emailHash,
  });
  if (!recipient) {
    return { matched: false };
  }
  return {
    matched: true,
    campaignId: recipient.campaignId,
    recipientId: recipient.id,
  };
}

export async function getCampaignSummary(
  campaignId: string,
  deps: { campaignStore: CampaignStore }
): Promise<{
  campaign: Omit<CampaignRecord, 'htmlBody' | 'textBody'>;
  events: CampaignEventRecord[];
  recipientStatusCounts: Record<string, number>;
}> {
  const campaign = await deps.campaignStore.getCampaignById(campaignId);
  if (!campaign) {
    throw new CampaignLifecycleError('CAMPAIGN_NOT_FOUND', 'Campaign not found.');
  }
  const [events, recipients] = await Promise.all([
    deps.campaignStore.listCampaignEvents(campaignId, 25),
    deps.campaignStore.listCampaignRecipients(campaignId),
  ]);
  const counts: Record<string, number> = {};
  for (const r of recipients) {
    counts[r.status] = (counts[r.status] ?? 0) + 1;
  }
  const { htmlBody: _h, textBody: _t, ...metadata } = campaign;
  return { campaign: metadata, events, recipientStatusCounts: counts };
}
