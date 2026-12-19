import crypto from 'node:crypto';
import type { CampaignStore } from './campaign-types.js';
import { reconcileCampaignFromWebhook } from './campaign-service.js';
import type {
  DeliveryEventType,
  EmailProvider,
  EmailProviderFailureKind,
  NewsletterStore,
  SubscriberRecord,
} from './newsletter-types.js';
import { EmailProviderError, NewsletterConfigError } from './newsletter-types.js';
import { checkStagingRecipient } from './staging-guard.js';
import {
  OFFICIAL_NEWSLETTER_SENDER_EMAIL,
  OFFICIAL_NEWSLETTER_SENDER_NAME,
} from './email-provider.js';

const POLICY_VERSION = '2026-12';
const CONFIRM_TOKEN_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const RATE_LIMIT_WINDOW_SECONDS = 60 * 15; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const CONFIRM_COOLDOWN_MS = 60 * 1000;
const RECONCILE_AFTER_MS = 15 * 1000;
const MIN_FORM_FILL_MS = 1500;
const MAX_FORM_AGE_MS = 24 * 60 * 60 * 1000;
const MIN_UNSUBSCRIBE_SECRET_LENGTH = 32;
const PLACEHOLDER_SECRET_REGEX = /^(your[_-]|replace[_-]|change[_-]?me|placeholder|todo|secret$)/i;
const REPEATED_CHAR_REGEX = /(.)\1{15,}/;
const EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const TOKEN_HEX_REGEX = /^[a-f0-9]{64}$/i;

export interface SubscribeRequestInput {
  email?: unknown;
  consent?: unknown;
  website?: unknown;
  company_url?: unknown;
  formRenderedAt?: unknown;
  sourcePath?: unknown;
  siteOrigin?: string;
  ipAddress?: string;
  userAgent?: string;
  originHeader?: string;
  hostHeader?: string;
}

export interface ServiceResult {
  statusCode: number;
  body: {
    ok: boolean;
    code: string;
    status?: string;
    message: string;
    emailMasked?: string;
  };
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Reads and validates the dedicated HMAC secret used for stable unsubscribe tokens.
 * NEVER falls back to BREVO_WEBHOOK_SECRET and always fails closed (HTTP 503) when
 * missing, too short, or set to a placeholder value.
 *
 * Backward compatibility: `handleUnsubscribe()` validates links exclusively against
 * the stored `unsubscribe_token_hash` in Supabase, so rotating this secret never
 * invalidates previously delivered unsubscribe links.
 */
export function requireUnsubscribeSecret(): string {
  const raw = process.env.NEWSLETTER_UNSUBSCRIBE_SECRET;
  const secret = typeof raw === 'string' ? raw.trim() : '';
  if (!secret) {
    throw new NewsletterConfigError(
      'UNSUBSCRIBE_SECRET_NOT_CONFIGURED',
      'Newsletter unsubscribe secret is not configured. Set NEWSLETTER_UNSUBSCRIBE_SECRET before accepting subscriptions.',
      503
    );
  }
  if (
    secret.length < MIN_UNSUBSCRIBE_SECRET_LENGTH ||
    PLACEHOLDER_SECRET_REGEX.test(secret) ||
    REPEATED_CHAR_REGEX.test(secret)
  ) {
    throw new NewsletterConfigError(
      'UNSUBSCRIBE_SECRET_INVALID',
      `NEWSLETTER_UNSUBSCRIBE_SECRET must be a random secret of at least ${MIN_UNSUBSCRIBE_SECRET_LENGTH} characters.`,
      503
    );
  }
  return secret;
}

/**
 * Derives a stable, non-guessable 64-hex unsubscribe token per subscriber so
 * previously delivered newsletter unsubscribe links never break across
 * resubscriptions or future campaigns (only the SHA-256 hash is stored in DB).
 */
export function deriveUnsubscribeToken(subscriberId: string, emailHash: string): string {
  const secret = requireUnsubscribeSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`saasinsights:unsub:v1:${subscriberId}:${emailHash}`)
    .digest('hex');
}

function classifyEmailError(err: unknown): {
  kind: EmailProviderFailureKind;
  isUncertain: boolean;
  message: string;
} {
  if (err instanceof EmailProviderError) {
    return {
      kind: err.kind,
      isUncertain: err.isUncertain,
      message: err.message,
    };
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return {
      kind: 'timeout',
      isUncertain: true,
      message: err.message || 'Email provider request timed out',
    };
  }
  // Treat untyped/unknown failures conservatively as uncertain so retries reconcile
  // rather than risking a duplicate welcome email.
  return {
    kind: 'network',
    isUncertain: true,
    message: err instanceof Error ? err.message : 'Unknown email provider error',
  };
}

function buildWelcomeTag(subscriberId: string): string {
  return `welcome-${subscriberId}`;
}

export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  if (local.length <= 2) return `${local[0] ?? '*'}*@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

export function normalizeAndValidateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/[\r\n]/.test(raw)) return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 254) return null;
  if (!EMAIL_REGEX.test(normalized)) return null;
  return normalized;
}

function isAllowedOrigin(originHeader?: string, hostHeader?: string): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    if (
      parsed.origin === 'https://www.saasinsights.tech' ||
      parsed.origin === 'https://saasinsights.tech'
    ) {
      return true;
    }
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      return true;
    }
    if (hostHeader && parsed.host === hostHeader) {
      return true;
    }
    if (parsed.hostname.endsWith('.vercel.app')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function resolveSiteOrigin(inputOrigin?: string): string {
  if (!inputOrigin) return 'https://www.saasinsights.tech';
  try {
    const parsed = new URL(inputOrigin);
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      return parsed.origin;
    }
    if (parsed.hostname.endsWith('.vercel.app')) {
      return parsed.origin;
    }
  } catch {
    // Fall back to canonical www origin
  }
  return 'https://www.saasinsights.tech';
}

function buildWelcomeEmail(params: {
  unsubscribeUrl?: string;
}): { subject: string; html: string; text: string } {
  const { unsubscribeUrl } = params;
  const subject = 'Welcome to SaaSInsights!';
  const text = [
    'Welcome to SaaSInsights!',
    '',
    'Thank you for subscribing! Your subscription is now active.',
    '',
    'What to expect from SaaSInsights:',
    '- Independent SaaS reviews backed by transparent scoring methodology',
    '- Side-by-side software comparisons with pricing and trade-off breakdowns',
    '- Practical alternatives and buying guides across CRM and Project Management',
    '',
    'Read our latest research: https://www.saasinsights.tech/',
    '',
    ...(unsubscribeUrl
      ? ['Unsubscribe anytime with one click:', unsubscribeUrl, '']
      : ['To unsubscribe anytime, reply to newsletter@saasinsights.tech.', '']),
    `Sender: ${OFFICIAL_NEWSLETTER_SENDER_NAME} (${OFFICIAL_NEWSLETTER_SENDER_EMAIL})`,
    'Tagline: INDEPENDENT SAAS RESEARCH, REVIEWS & COMPARISONS',
    'Privacy Policy: https://www.saasinsights.tech/privacy/',
  ].join('\n');

  const unsubFooter = unsubscribeUrl
    ? `You can <a href="${unsubscribeUrl}" style="color: #06B6D4; text-decoration: underline;">unsubscribe anytime with one click</a> or review our <a href="https://www.saasinsights.tech/privacy/" style="color: #94a3b8; text-decoration: underline;">Privacy Policy</a>.`
    : `Reply to <a href="mailto:${OFFICIAL_NEWSLETTER_SENDER_EMAIL}" style="color: #06B6D4; text-decoration: underline;">${OFFICIAL_NEWSLETTER_SENDER_EMAIL}</a> to unsubscribe anytime, or review our <a href="https://www.saasinsights.tech/privacy/" style="color: #94a3b8; text-decoration: underline;">Privacy Policy</a>.`;

  const html = `<!DOCTYPE html>
<html lang="en">
  <body style="margin: 0; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0B0F1A; color: #e2e8f0; padding: 32px 16px;">
    <div style="max-width: 580px; margin: 0 auto; background: #111827; border: 1px solid #1f2937; border-radius: 14px; overflow: hidden;">
      <div style="height: 4px; background: linear-gradient(90deg, #7C3AED 0%, #2563EB 50%, #06B6D4 100%);"></div>
      <div style="padding: 32px;">
        <p style="font-size: 13px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #06B6D4; margin: 0 0 8px;">SaaSInsights</p>
        <h1 style="font-size: 26px; line-height: 1.25; font-weight: 700; color: #ffffff; margin: 0 0 16px;">Welcome to SaaSInsights!</h1>
        <p style="font-size: 15px; line-height: 1.6; color: #cbd5e1; margin: 0 0 16px;">
          Thank you for subscribing! Your subscription is now active and future research briefings will be sent from <strong style="color: #ffffff;">${OFFICIAL_NEWSLETTER_SENDER_EMAIL}</strong>.
        </p>
        <div style="background: #0B0F1A; border: 1px solid #1f2937; border-radius: 10px; padding: 18px 20px; margin: 0 0 24px;">
          <p style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #a78bfa; margin: 0 0 10px;">What You&rsquo;ll Receive</p>
          <ul style="margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.7; color: #cbd5e1;">
            <li>Independent SaaS reviews with clear pros, cons, and pricing tiers</li>
            <li>Side-by-side comparisons designed for real buying decisions</li>
            <li>Practical software alternatives and category buying guides</li>
          </ul>
        </div>
        <p style="margin: 0 0 28px;">
          <a href="https://www.saasinsights.tech/" style="display: inline-block; background: linear-gradient(90deg, #7C3AED 0%, #2563EB 100%); color: #ffffff; text-decoration: none; font-weight: 600; font-size: 15px; padding: 12px 24px; border-radius: 8px;">Explore Latest Research</a>
        </p>
        <hr style="border: none; border-top: 1px solid #1f2937; margin: 0 0 18px;" />
        <p style="font-size: 12px; line-height: 1.6; color: #94a3b8; margin: 0 0 6px;">
          INDEPENDENT SAAS RESEARCH, REVIEWS &amp; COMPARISONS
        </p>
        <p style="font-size: 12px; line-height: 1.6; color: #94a3b8; margin: 0;">
          ${unsubFooter}
        </p>
      </div>
    </div>
  </body>
</html>`;

  return { subject, html, text };
}

function buildResubscribeConfirmationEmail(params: {
  confirmUrl: string;
  unsubscribeUrl?: string;
}): { subject: string; html: string; text: string } {
  const { confirmUrl, unsubscribeUrl } = params;
  const subject = 'Confirm re-subscribing to SaaSInsights';
  const text = [
    'Confirm re-subscribing to SaaSInsights',
    '',
    'We received a request to re-activate your SaaSInsights newsletter subscription.',
    'Because this address was previously unsubscribed, we will not re-activate it without your confirmation.',
    '',
    'Confirm re-subscription (expires in 24 hours):',
    confirmUrl,
    '',
    'If you did not request this, you can safely ignore this email and remain unsubscribed.',
    ...(unsubscribeUrl ? ['', 'Unsubscribe link:', unsubscribeUrl] : []),
    '',
    `Sender: ${OFFICIAL_NEWSLETTER_SENDER_NAME} (${OFFICIAL_NEWSLETTER_SENDER_EMAIL})`,
    'Privacy Policy: https://www.saasinsights.tech/privacy/',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
  <body style="margin: 0; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0B0F1A; color: #e2e8f0; padding: 32px 16px;">
    <div style="max-width: 580px; margin: 0 auto; background: #111827; border: 1px solid #1f2937; border-radius: 14px; overflow: hidden;">
      <div style="height: 4px; background: linear-gradient(90deg, #7C3AED 0%, #2563EB 50%, #06B6D4 100%);"></div>
      <div style="padding: 32px;">
        <p style="font-size: 13px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #06B6D4; margin: 0 0 8px;">SaaSInsights</p>
        <h1 style="font-size: 24px; line-height: 1.3; font-weight: 700; color: #ffffff; margin: 0 0 16px;">Confirm re-subscribing to SaaSInsights</h1>
        <p style="font-size: 15px; line-height: 1.6; color: #cbd5e1; margin: 0 0 20px;">
          We received a request to re-activate your newsletter subscription from <strong style="color: #ffffff;">${OFFICIAL_NEWSLETTER_SENDER_EMAIL}</strong>. Because this email address was previously unsubscribed, you remain unsubscribed unless you click below.
        </p>
        <p style="margin: 0 0 24px;">
          <a href="${confirmUrl}" style="display: inline-block; background: linear-gradient(90deg, #7C3AED 0%, #2563EB 100%); color: #ffffff; text-decoration: none; font-weight: 600; font-size: 15px; padding: 12px 24px; border-radius: 8px;">Confirm Re-subscription</a>
        </p>
        <p style="font-size: 13px; line-height: 1.5; color: #94a3b8; margin: 0 0 16px;">
          This link expires in 24 hours. If the button does not work, copy and paste:<br />
          <a href="${confirmUrl}" style="color: #06B6D4; word-break: break-all;">${confirmUrl}</a>
        </p>
        <hr style="border: none; border-top: 1px solid #1f2937; margin: 0 0 16px;" />
        <p style="font-size: 12px; line-height: 1.6; color: #94a3b8; margin: 0;">
          If you did not request this, no action is needed — you will stay unsubscribed. Review our <a href="https://www.saasinsights.tech/privacy/" style="color: #94a3b8; text-decoration: underline;">Privacy Policy</a>.
        </p>
      </div>
    </div>
  </body>
</html>`;

  return { subject, html, text };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function handleSubscribe(
  input: SubscribeRequestInput,
  deps: { store: NewsletterStore; emailProvider: EmailProvider; nowMs?: number }
): Promise<ServiceResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!isAllowedOrigin(input.originHeader, input.hostHeader)) {
    return {
      statusCode: 403,
      body: {
        ok: false,
        code: 'INVALID_ORIGIN',
        message: 'Cross-origin subscription requests are not permitted.',
      },
    };
  }

  // Honeypot spam check
  if (
    (typeof input.website === 'string' && input.website.trim().length > 0) ||
    (typeof input.company_url === 'string' && input.company_url.trim().length > 0)
  ) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'SPAM_DETECTED',
        message: 'Subscription request could not be processed.',
      },
    };
  }

  // Minimum form-fill timing spam check
  const renderedAt = Number(input.formRenderedAt);
  const elapsedMs = nowMs - renderedAt;
  if (
    !Number.isFinite(renderedAt) ||
    elapsedMs < MIN_FORM_FILL_MS ||
    elapsedMs > MAX_FORM_AGE_MS
  ) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'INVALID_SUBMISSION_TIMING',
        message: 'Please reload the page and submit the form again.',
      },
    };
  }

  if (input.consent !== true) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'CONSENT_REQUIRED',
        message: 'Please confirm that you agree to receive newsletter emails and accept the Privacy Policy.',
      },
    };
  }

  const email = normalizeAndValidateEmail(input.email);
  if (!email) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid email address.',
      },
    };
  }

  const ipHash = sha256(input.ipAddress || 'unknown');
  const attempts = await deps.store.incrementRateLimit(ipHash, RATE_LIMIT_WINDOW_SECONDS);
  if (attempts > RATE_LIMIT_MAX_ATTEMPTS) {
    return {
      statusCode: 429,
      body: {
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many subscription attempts. Please wait a few minutes and try again.',
      },
    };
  }

  const emailHash = sha256(email);

  // Enforce staging recipient allowlist server-side before any DB mutation or email send.
  // Covers new subscriptions, pending retries, and unsubscribed resubscription requests.
  // Fails closed with 503 if allowlist is missing/invalid in staging.
  const stagingCheck = checkStagingRecipient(email);
  if (!stagingCheck.allowed) {
    return {
      statusCode: 403,
      body: {
        ok: false,
        code: 'RECIPIENT_NOT_ALLOWED_IN_STAGING',
        message: 'Email delivery is restricted to approved test recipients in this staging environment.',
      },
    };
  }

  const existing = await deps.store.getSubscriberByEmailHash(emailHash);

  if (existing?.status === 'confirmed') {
    return {
      statusCode: 200,
      body: {
        ok: true,
        code: 'ALREADY_SUBSCRIBED',
        status: 'confirmed',
        message: 'Thank you for subscribing! This email address is already subscribed to SaaSInsights.',
        emailMasked: maskEmail(email),
      },
    };
  }

  if (existing?.status === 'complained' || existing?.suppressionStatus === 'complained') {
    return {
      statusCode: 403,
      body: {
        ok: false,
        code: 'SUPPRESSED_COMPLAINT',
        status: 'complained',
        message: 'This address previously marked an email as spam. Contact support@saasinsights.tech to re-enable.',
      },
    };
  }

  if (
    existing?.suppressionStatus === 'hard_bounced' ||
    (existing?.status === 'bounced' && existing.delivery.bounceCount >= 1)
  ) {
    return {
      statusCode: 422,
      body: {
        ok: false,
        code: 'SUPPRESSED_BOUNCE',
        status: 'bounced',
        message: 'This email address could not receive previous deliveries and is suppressed.',
      },
    };
  }

  const siteOrigin = resolveSiteOrigin(input.siteOrigin);
  const sourcePath =
    typeof input.sourcePath === 'string' && input.sourcePath.startsWith('/')
      ? input.sourcePath.slice(0, 120)
      : '/';

  // Never silently reactivate a previously unsubscribed address.
  // Require explicit confirmation via a single-use 24h link, keeping unsubscribeTokenHash untouched.
  if (existing?.status === 'unsubscribed') {
    if (existing.confirmTokenHash) {
      const lastUpdatedMs = Date.parse(existing.updatedAt);
      if (Number.isFinite(lastUpdatedMs) && nowMs - lastUpdatedMs < CONFIRM_COOLDOWN_MS) {
        return {
          statusCode: 429,
          body: {
            ok: false,
            code: 'RESUBSCRIBE_COOLDOWN',
            status: 'unsubscribed',
            message: 'A re-subscription confirmation email was just sent. Please check your inbox or wait one minute.',
          },
        };
      }
    }

    const derivedUnsub = deriveUnsubscribeToken(existing.id, existing.emailHash);
    const matchingUnsubUrl =
      sha256(derivedUnsub) === existing.unsubscribeTokenHash
        ? `${siteOrigin}/api/newsletter/unsubscribe?token=${derivedUnsub}`
        : undefined;

    const confirmToken = crypto.randomBytes(32).toString('hex');
    const confirmTokenHash = sha256(confirmToken);
    const confirmExpiresAt = new Date(nowMs + CONFIRM_TOKEN_TTL_SECONDS * 1000).toISOString();
    const confirmUrl = `${siteOrigin}/api/newsletter/confirm?token=${confirmToken}`;

    existing.confirmTokenHash = confirmTokenHash;
    existing.confirmTokenExpiresAt = confirmExpiresAt;
    existing.updatedAt = nowIso;
    existing.consent = {
      consented: true,
      consentedAt: nowIso,
      policyVersion: POLICY_VERSION,
      sourcePath,
      ipHash,
      userAgent: (input.userAgent || 'unknown').slice(0, 200),
    };
    await deps.store.saveSubscriber(existing);

    const resubContent = buildResubscribeConfirmationEmail({
      confirmUrl,
      unsubscribeUrl: matchingUnsubUrl,
    });
    const resubHeaders: Record<string, string> = matchingUnsubUrl
      ? {
          'List-Unsubscribe': `<${matchingUnsubUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        }
      : {};

    try {
      const dispatchResult = await deps.emailProvider.send({
        senderName: OFFICIAL_NEWSLETTER_SENDER_NAME,
        senderEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
        replyToEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
        to: email,
        subject: resubContent.subject,
        html: resubContent.html,
        text: resubContent.text,
        headers: resubHeaders,
      });
      await deps.store.appendDeliveryLog({
        id: crypto.randomUUID(),
        emailHash,
        event: 'sent',
        messageId: dispatchResult.messageId,
        occurredAt: new Date(nowMs).toISOString(),
        detail: `Resubscribe confirmation sent via ${dispatchResult.provider}`,
      });
      return {
        statusCode: 202,
        body: {
          ok: true,
          code: 'RESUBSCRIBE_CONFIRMATION_SENT',
          status: 'unsubscribed',
          message:
            'This address was previously unsubscribed. We sent a confirmation link to re-activate your subscription.',
          emailMasked: maskEmail(email),
        },
      };
    } catch (err) {
      if (err instanceof NewsletterConfigError) throw err;
      delete existing.confirmTokenHash;
      delete existing.confirmTokenExpiresAt;
      existing.updatedAt = new Date().toISOString();
      await deps.store.saveSubscriber(existing);
      await deps.store.appendDeliveryLog({
        id: crypto.randomUUID(),
        emailHash,
        event: 'delivery_delayed',
        occurredAt: existing.updatedAt,
        detail: err instanceof Error ? err.message : 'Resubscribe email provider failed',
      });
      return {
        statusCode: 502,
        body: {
          ok: false,
          code: 'DELIVERY_FAILED',
          message: 'We could not send the re-subscription confirmation email right now. Please try again later.',
        },
      };
    }
  }

  // Durable idempotency & reconciliation for existing `pending` subscribers.
  if (existing?.status === 'pending') {
    const welcomeState = await deps.store.getWelcomeDeliveryState(emailHash);

    // Case 1: A welcome email was already accepted/delivered (e.g. Brevo accepted,
    // then the previous subscriber activation write failed). Activate directly
    // without sending a duplicate welcome email.
    const rowAlreadyAccepted =
      Boolean(existing.delivery.lastMessageId) &&
      (existing.delivery.lastEvent === 'sent' || existing.delivery.lastEvent === 'delivered');

    if (welcomeState.state === 'accepted' || rowAlreadyAccepted) {
      const activatedAt = nowIso;
      const acceptedEvent =
        welcomeState.state === 'accepted'
          ? welcomeState.event
          : (existing.delivery.lastEvent as 'sent' | 'delivered');
      const acceptedAt =
        welcomeState.state === 'accepted' ? welcomeState.occurredAt : existing.delivery.lastEventAt;
      const acceptedMessageId =
        (welcomeState.state === 'accepted' ? welcomeState.messageId : undefined) ??
        existing.delivery.lastMessageId;

      existing.status = 'confirmed';
      existing.suppressionStatus = 'none';
      existing.consent.confirmedAt = existing.consent.confirmedAt ?? acceptedAt;
      existing.delivery.lastEvent = acceptedEvent;
      existing.delivery.lastEventAt = acceptedAt;
      if (acceptedMessageId) {
        existing.delivery.lastMessageId = acceptedMessageId;
      }
      existing.updatedAt = activatedAt;
      await deps.store.saveSubscriber(existing);

      return {
        statusCode: 200,
        body: {
          ok: true,
          code: 'SUBSCRIBED',
          status: 'confirmed',
          message: 'Thank you for subscribing! Your subscription is now active.',
          emailMasked: maskEmail(email),
        },
      };
    }

    // Case 2: Previous attempt is still queued (in-flight or double DB outage after send)
    // or ended with an uncertain outcome (timeout / network / 5xx).
    // Never blind-resend: attempt read-only provider reconciliation first.
    if (welcomeState.state === 'uncertain' || existing.delivery.lastEvent === 'queued') {
      const lastEventMs = Date.parse(existing.delivery.lastEventAt);
      const elapsedSinceEvent = Number.isFinite(lastEventMs) ? nowMs - lastEventMs : RECONCILE_AFTER_MS;
      const shouldReconcile =
        welcomeState.state === 'uncertain' || elapsedSinceEvent >= RECONCILE_AFTER_MS;

      if (shouldReconcile && typeof deps.emailProvider.lookupWelcomeEvent === 'function') {
        const lookup = await deps.emailProvider.lookupWelcomeEvent({
          email,
          tag: buildWelcomeTag(existing.id),
          sinceIso: existing.createdAt,
        });

        if (lookup.found && (lookup.status === 'accepted' || lookup.status === 'delivered')) {
          const reconciledEvent = lookup.status === 'delivered' ? 'delivered' : 'sent';
          const reconciledAt = lookup.occurredAt ?? nowIso;

          try {
            await deps.store.appendDeliveryLog({
              id: crypto.randomUUID(),
              emailHash,
              event: reconciledEvent,
              messageId: lookup.messageId,
              occurredAt: reconciledAt,
              detail: `welcome_reconciled:${deps.emailProvider.name}`,
            });
          } catch {
            // Proceed to activate subscriber record; confirmed status prevents duplicate sends.
          }

          existing.status = 'confirmed';
          existing.suppressionStatus = 'none';
          existing.consent.confirmedAt = reconciledAt;
          existing.delivery.lastEvent = reconciledEvent;
          existing.delivery.lastEventAt = reconciledAt;
          if (lookup.messageId) {
            existing.delivery.lastMessageId = lookup.messageId;
          }
          existing.updatedAt = nowIso;
          await deps.store.saveSubscriber(existing);

          return {
            statusCode: 200,
            body: {
              ok: true,
              code: 'SUBSCRIBED',
              status: 'confirmed',
              message: 'Thank you for subscribing! Your subscription is now active.',
              emailMasked: maskEmail(email),
            },
          };
        }

        if (lookup.found && lookup.status === 'complained') {
          existing.status = 'complained';
          existing.suppressionStatus = 'complained';
          existing.delivery.lastEvent = 'complained';
          existing.delivery.lastEventAt = lookup.occurredAt ?? nowIso;
          existing.delivery.complainedAt = lookup.occurredAt ?? nowIso;
          if (lookup.messageId) existing.delivery.lastMessageId = lookup.messageId;
          existing.updatedAt = nowIso;
          await deps.store.saveSubscriber(existing);
          return {
            statusCode: 403,
            body: {
              ok: false,
              code: 'SUPPRESSED_COMPLAINT',
              status: 'complained',
              message: 'This address previously marked an email as spam. Contact support@saasinsights.tech to re-enable.',
            },
          };
        }

        if (lookup.found && lookup.status === 'bounced') {
          existing.status = 'bounced';
          existing.suppressionStatus = 'hard_bounced';
          existing.delivery.lastEvent = 'bounced';
          existing.delivery.lastEventAt = lookup.occurredAt ?? nowIso;
          existing.delivery.bounceCount = Math.max(1, existing.delivery.bounceCount);
          if (lookup.messageId) existing.delivery.lastMessageId = lookup.messageId;
          existing.updatedAt = nowIso;
          await deps.store.saveSubscriber(existing);
          return {
            statusCode: 422,
            body: {
              ok: false,
              code: 'SUPPRESSED_BOUNCE',
              status: 'bounced',
              message: 'This email address could not receive previous deliveries and is suppressed.',
            },
          };
        }
      }

      if (welcomeState.state === 'uncertain') {
        return {
          statusCode: 503,
          body: {
            ok: false,
            code: 'WELCOME_DELIVERY_UNCERTAIN',
            status: 'pending',
            message:
              'We could not confirm whether your welcome email was accepted yet. To avoid sending a duplicate email, we have not resent it — please try again shortly.',
          },
        };
      }

      return {
        statusCode: 429,
        body: {
          ok: false,
          code: 'WELCOME_IN_PROGRESS',
          status: 'pending',
          message: 'Your subscription is already being processed. Please wait a moment and try again.',
        },
      };
    }
  }

  // Single opt-in with dedicated HMAC unsubscribe secret (fails closed with 503 if missing/invalid)
  const subscriberId = existing?.id ?? crypto.randomUUID();
  const derivedUnsub = deriveUnsubscribeToken(subscriberId, emailHash);
  let unsubscribeToken: string | undefined;
  let unsubscribeTokenHash: string;

  if (existing?.unsubscribeTokenHash) {
    // Always preserve existing unsubscribeTokenHash so older newsletter links stay valid
    unsubscribeTokenHash = existing.unsubscribeTokenHash;
    if (sha256(derivedUnsub) === existing.unsubscribeTokenHash) {
      unsubscribeToken = derivedUnsub;
    }
  } else {
    unsubscribeToken = derivedUnsub;
    unsubscribeTokenHash = sha256(derivedUnsub);
  }

  const unsubscribeUrl = unsubscribeToken
    ? `${siteOrigin}/api/newsletter/unsubscribe?token=${unsubscribeToken}`
    : undefined;

  // Atomically claim the right to send the welcome email so concurrent signups
  // cannot send duplicate welcome emails.
  const stagedRecord: SubscriberRecord = {
    id: subscriberId,
    email,
    emailHash,
    status: 'pending',
    suppressionStatus: 'none',
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    consent: {
      consented: true,
      consentedAt: nowIso,
      policyVersion: POLICY_VERSION,
      sourcePath,
      ipHash,
      userAgent: (input.userAgent || 'unknown').slice(0, 200),
    },
    unsubscribeTokenHash,
    delivery: {
      lastEvent: 'queued',
      lastEventAt: nowIso,
      bounceCount: existing?.delivery.bounceCount ?? 0,
    },
  };

  const claim = await deps.store.claimWelcomeAttempt(stagedRecord, existing);
  if (!claim.claimed) {
    if (claim.existing?.status === 'confirmed') {
      return {
        statusCode: 200,
        body: {
          ok: true,
          code: 'ALREADY_SUBSCRIBED',
          status: 'confirmed',
          message: 'Thank you for subscribing! This email address is already subscribed to SaaSInsights.',
          emailMasked: maskEmail(email),
        },
      };
    }
    return {
      statusCode: 429,
      body: {
        ok: false,
        code: 'WELCOME_IN_PROGRESS',
        status: 'pending',
        message: 'Your subscription is already being processed. Please wait a moment and try again.',
      },
    };
  }

  const record = claim.record;
  const welcomeTag = buildWelcomeTag(record.id);
  const emailContent = buildWelcomeEmail({ unsubscribeUrl });
  const headers: Record<string, string> = unsubscribeUrl
    ? {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      }
    : {};

  let dispatchResult: { provider: 'brevo' | 'test-sink'; messageId: string; accepted: boolean };
  try {
    dispatchResult = await deps.emailProvider.send({
      senderName: OFFICIAL_NEWSLETTER_SENDER_NAME,
      senderEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
      replyToEmail: OFFICIAL_NEWSLETTER_SENDER_EMAIL,
      to: email,
      subject: emailContent.subject,
      html: emailContent.html,
      text: emailContent.text,
      headers,
      tags: ['welcome', welcomeTag],
    });
  } catch (err) {
    if (err instanceof NewsletterConfigError) {
      throw err;
    }
    const classified = classifyEmailError(err);
    const failedAt = new Date().toISOString();

    if (classified.isUncertain) {
      // Do NOT assume a timeout/network/5xx means Brevo rejected the email.
      // Leave subscriber in `queued` state so retries reconcile instead of blind-resending.
      try {
        await deps.store.appendDeliveryLog({
          id: crypto.randomUUID(),
          emailHash,
          event: 'delivery_delayed',
          occurredAt: failedAt,
          detail: `welcome_uncertain:${classified.kind}:${classified.message}`.slice(0, 240),
        });
      } catch {
        // Row remains in `queued` state even if logging also fails.
      }
      return {
        statusCode: 503,
        body: {
          ok: false,
          code: 'WELCOME_DELIVERY_UNCERTAIN',
          status: 'pending',
          message:
            'We could not confirm whether your welcome email was accepted yet. To avoid sending a duplicate email, we have not resent it — please try again shortly.',
        },
      };
    }

    // Definite rejection (e.g. HTTP 4xx / 429): safe to mark retryable `delivery_delayed`.
    try {
      await deps.store.appendDeliveryLog({
        id: crypto.randomUUID(),
        emailHash,
        event: 'delivery_delayed',
        occurredAt: failedAt,
        detail: `welcome_rejected:${classified.kind}:${classified.message}`.slice(0, 240),
      });
    } catch {
      // Best-effort log; subscriber status update below enables safe retry.
    }
    try {
      record.delivery.lastEvent = 'delivery_delayed';
      record.delivery.lastEventAt = failedAt;
      record.updatedAt = failedAt;
      await deps.store.saveSubscriber(record);
    } catch {
      // Leave row in `queued` state if DB update fails; retry will reconcile safely.
    }

    return {
      statusCode: 502,
      body: {
        ok: false,
        code: 'DELIVERY_FAILED',
        status: 'pending',
        message: 'We could not send your welcome email right now. Your subscription was not activated — please try again.',
      },
    };
  }

  // Provider accepted the welcome email!
  // Step 1: Write durable `welcome_accepted` delivery log FIRST so if subscriber
  // activation fails below, the next retry activates directly without re-sending.
  const sentAt = new Date().toISOString();
  try {
    await deps.store.appendDeliveryLog({
      id: crypto.randomUUID(),
      emailHash,
      event: 'sent',
      messageId: dispatchResult.messageId,
      occurredAt: sentAt,
      detail: `welcome_accepted:${dispatchResult.provider}`,
    });
  } catch {
    // Still attempt activation below; if activation succeeds, duplicate sends are blocked.
  }

  // Step 2: Activate subscriber record in database.
  try {
    record.status = 'confirmed';
    record.suppressionStatus = 'none';
    record.consent.confirmedAt = sentAt;
    record.delivery.lastEvent = 'sent';
    record.delivery.lastEventAt = sentAt;
    record.delivery.lastMessageId = dispatchResult.messageId;
    record.updatedAt = sentAt;
    await deps.store.saveSubscriber(record);
  } catch {
    // Never falsely claim success when subscriber activation failed.
    return {
      statusCode: 503,
      body: {
        ok: false,
        code: 'ACTIVATION_PENDING',
        status: 'pending',
        message:
          'Your welcome email was accepted for delivery, but we could not finish activating your subscription yet. Please try again in a moment — we will not send another welcome email.',
      },
    };
  }

  return {
    statusCode: 201,
    body: {
      ok: true,
      code: 'SUBSCRIBED',
      status: 'confirmed',
      message: 'Thank you for subscribing! A welcome email from newsletter@saasinsights.tech is on its way.',
      emailMasked: maskEmail(email),
    },
  };
}

export async function handleConfirm(
  tokenRaw: unknown,
  deps: { store: NewsletterStore; nowMs?: number }
): Promise<ServiceResult> {
  if (typeof tokenRaw !== 'string' || !TOKEN_HEX_REGEX.test(tokenRaw.trim())) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'INVALID_TOKEN',
        message: 'Invalid confirmation token.',
      },
    };
  }

  const tokenHash = sha256(tokenRaw.trim().toLowerCase());
  const subscriber = await deps.store.getSubscriberByConfirmTokenHash(tokenHash);
  if (!subscriber || subscriber.confirmTokenHash !== tokenHash) {
    return {
      statusCode: 410,
      body: {
        ok: false,
        code: 'TOKEN_EXPIRED_OR_USED',
        message: 'This confirmation link has expired or has already been used.',
      },
    };
  }

  if (subscriber.status === 'confirmed') {
    return {
      statusCode: 200,
      body: {
        ok: true,
        code: 'ALREADY_CONFIRMED',
        status: 'confirmed',
        message: 'Your subscription to SaaSInsights.tech is already confirmed.',
        emailMasked: maskEmail(subscriber.email),
      },
    };
  }

  if (subscriber.suppressionStatus === 'complained' || subscriber.suppressionStatus === 'hard_bounced') {
    return {
      statusCode: 403,
      body: {
        ok: false,
        code: 'SUPPRESSED_ADDRESS',
        status: subscriber.status,
        message: 'This email address is currently suppressed from receiving newsletters.',
      },
    };
  }

  const nowMs = deps.nowMs ?? Date.now();
  if (
    subscriber.confirmTokenExpiresAt &&
    nowMs > Date.parse(subscriber.confirmTokenExpiresAt)
  ) {
    delete subscriber.confirmTokenHash;
    delete subscriber.confirmTokenExpiresAt;
    subscriber.updatedAt = new Date(nowMs).toISOString();
    await deps.store.saveSubscriber(subscriber);
    return {
      statusCode: 410,
      body: {
        ok: false,
        code: 'TOKEN_EXPIRED',
        message: 'This confirmation link has expired. Please subscribe again to receive a fresh link.',
      },
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  subscriber.status = 'confirmed';
  subscriber.suppressionStatus = 'none';
  subscriber.updatedAt = nowIso;
  subscriber.consent.confirmedAt = nowIso;
  subscriber.confirmTokenUsedAt = nowIso;
  delete subscriber.confirmTokenHash;
  delete subscriber.confirmTokenExpiresAt;

  await deps.store.saveSubscriber(subscriber);

  return {
    statusCode: 200,
    body: {
      ok: true,
      code: 'SUBSCRIPTION_CONFIRMED',
      status: 'confirmed',
      message: 'Your subscription to SaaSInsights.tech has been confirmed.',
      emailMasked: maskEmail(subscriber.email),
    },
  };
}

export async function handleUnsubscribe(
  tokenRaw: unknown,
  reasonRaw: unknown,
  deps: { store: NewsletterStore; nowMs?: number }
): Promise<ServiceResult> {
  if (typeof tokenRaw !== 'string' || !TOKEN_HEX_REGEX.test(tokenRaw.trim())) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'INVALID_TOKEN',
        message: 'Invalid unsubscribe token.',
      },
    };
  }

  const tokenHash = sha256(tokenRaw.trim().toLowerCase());
  const subscriber = await deps.store.getSubscriberByUnsubscribeTokenHash(tokenHash);
  if (!subscriber || subscriber.unsubscribeTokenHash !== tokenHash) {
    return {
      statusCode: 404,
      body: {
        ok: false,
        code: 'TOKEN_NOT_FOUND',
        message: 'This unsubscribe link is invalid or has already been deactivated.',
      },
    };
  }

  // Idempotent: preserve original unsubscribe timestamp & suppression record on repeat calls
  if (subscriber.status === 'unsubscribed') {
    return {
      statusCode: 200,
      body: {
        ok: true,
        code: 'ALREADY_UNSUBSCRIBED',
        status: 'unsubscribed',
        message: 'This email address is already unsubscribed from SaaSInsights.tech newsletter emails.',
        emailMasked: maskEmail(subscriber.email),
      },
    };
  }

  const nowIso = new Date(deps.nowMs ?? Date.now()).toISOString();
  delete subscriber.confirmTokenHash;
  delete subscriber.confirmTokenExpiresAt;

  subscriber.status = 'unsubscribed';
  // Preserve higher-severity bounce/complaint suppression if already present
  if (subscriber.suppressionStatus === 'none') {
    subscriber.suppressionStatus = 'unsubscribed';
  }
  subscriber.updatedAt = nowIso;
  subscriber.unsubscribedAt = nowIso;
  subscriber.unsubscribeReason =
    typeof reasonRaw === 'string' && reasonRaw.trim().length > 0
      ? reasonRaw.trim().slice(0, 120)
      : 'user_request';
  subscriber.delivery.lastEvent = 'unsubscribed';
  subscriber.delivery.lastEventAt = nowIso;

  await deps.store.saveSubscriber(subscriber);
  await deps.store.appendDeliveryLog({
    id: crypto.randomUUID(),
    emailHash: subscriber.emailHash,
    event: 'unsubscribed',
    occurredAt: nowIso,
    detail: subscriber.unsubscribeReason,
  });

  return {
    statusCode: 200,
    body: {
      ok: true,
      code: 'UNSUBSCRIBED',
      status: 'unsubscribed',
      message: 'You have been unsubscribed from SaaSInsights.tech newsletter emails.',
      emailMasked: maskEmail(subscriber.email),
    },
  };
}

/**
 * Brevo transactional webhook handler.
 * Authenticates via Bearer token (`Authorization: Bearer <BREVO_WEBHOOK_SECRET>`)
 * or custom header (`X-Webhook-Secret: <BREVO_WEBHOOK_SECRET>`).
 */
export async function handleDeliveryWebhook(
  rawBody: string,
  headers: Record<string, string | string[] | undefined>,
  deps: { store: NewsletterStore; campaignStore?: CampaignStore }
): Promise<ServiceResult> {
  const webhookSecret = process.env.BREVO_WEBHOOK_SECRET;
  const headerVal = (name: string) => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(val) ? val[0] : val;
  };

  if (webhookSecret) {
    const authHeader = headerVal('authorization') || '';
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const bearerToken = bearerMatch?.[1]?.trim() ?? '';
    const customSecret = (headerVal('x-webhook-secret') || '').trim();

    const bearerOk = bearerToken ? timingSafeStringEqual(bearerToken, webhookSecret) : false;
    const customOk = customSecret ? timingSafeStringEqual(customSecret, webhookSecret) : false;

    if (!bearerOk && !customOk) {
      return {
        statusCode: 401,
        body: {
          ok: false,
          code: 'INVALID_WEBHOOK_AUTH',
          message: 'Webhook authentication failed.',
        },
      };
    }
  } else if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') {
    return {
      statusCode: 503,
      body: {
        ok: false,
        code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
        message: 'BREVO_WEBHOOK_SECRET is not configured.',
      },
    };
  }

  let payload: {
    event?: string;
    email?: string;
    date?: string;
    ts?: number;
    ts_event?: number;
    ts_epoch?: number;
    'message-id'?: string;
    messageId?: string;
    reason?: string;
    tag?: string;
    tags?: string[];
  };

  try {
    payload = JSON.parse(rawBody);
  } catch {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'INVALID_JSON',
        message: 'Malformed webhook payload.',
      },
    };
  }

  const eventMap: Record<string, DeliveryEventType> = {
    request: 'sent',
    sent: 'sent',
    delivered: 'delivered',
    deferred: 'delivery_delayed',
    soft_bounce: 'delivery_delayed',
    hard_bounce: 'bounced',
    invalid: 'bounced',
    invalid_email: 'bounced',
    blocked: 'bounced',
    spam: 'complained',
    unsubscribed: 'unsubscribed',
  };

  const brevoEvent = typeof payload.event === 'string' ? payload.event.trim().toLowerCase() : '';
  const mappedEvent = brevoEvent ? eventMap[brevoEvent] : undefined;
  const normalizedEmail = normalizeAndValidateEmail(payload.email);

  if (!mappedEvent || !normalizedEmail) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        code: 'UNSUPPORTED_EVENT',
        message: 'Unsupported Brevo webhook event or missing recipient email.',
      },
    };
  }

  const emailHash = sha256(normalizedEmail);
  const subscriber = await deps.store.getSubscriberByEmailHash(emailHash);
  const messageId = payload['message-id'] || payload.messageId;
  const campaignTag = Array.isArray(payload.tags)
    ? payload.tags.find((t) => typeof t === 'string' && t.startsWith('cmp-'))
    : typeof payload.tag === 'string' && payload.tag.startsWith('cmp-')
      ? payload.tag
      : undefined;

  // Prefer Brevo UTC epoch fields (ts_epoch ms, ts_event/ts s) over CET/CEST `date` string
  let eventDate: Date | null = null;
  if (typeof payload.ts_epoch === 'number' && Number.isFinite(payload.ts_epoch)) {
    eventDate = new Date(payload.ts_epoch);
  } else if (typeof payload.ts_event === 'number' && Number.isFinite(payload.ts_event)) {
    eventDate = new Date(payload.ts_event * 1000);
  } else if (typeof payload.ts === 'number' && Number.isFinite(payload.ts)) {
    eventDate = new Date(payload.ts * 1000);
  } else if (payload.date) {
    const parsed = new Date(payload.date);
    if (!Number.isNaN(parsed.getTime())) eventDate = parsed;
  }
  const nowIso = eventDate && !Number.isNaN(eventDate.getTime())
    ? eventDate.toISOString()
    : new Date().toISOString();

  // Deduplicate webhook retries for the same (emailHash, event, messageId)
  // so repeated Brevo deliveries cannot double-increment soft_bounce counts.
  // Campaign reconciliation still runs idempotently (strictly non-downgrading)
  // so a previous partial failure between log insert and recipient update self-heals.
  if (messageId) {
    const isDuplicate = await deps.store.hasDeliveryLog(emailHash, mappedEvent, messageId);
    if (isDuplicate) {
      if (deps.campaignStore) {
        try {
          await reconcileCampaignFromWebhook(
            {
              messageId,
              brevoTag: campaignTag,
              emailHash,
              brevoEvent,
              occurredAt: nowIso,
            },
            { campaignStore: deps.campaignStore }
          );
        } catch {
          // Safe to ignore if campaign tables are not yet migrated.
        }
      }
      return {
        statusCode: 200,
        body: {
          ok: true,
          code: 'WEBHOOK_DUPLICATE_IGNORED',
          status: subscriber?.status ?? mappedEvent,
          message: `Duplicate Brevo ${brevoEvent} webhook retry ignored.`,
        },
      };
    }
  }

  let matchedCampaignId: string | undefined;
  if (deps.campaignStore && (messageId || campaignTag)) {
    try {
      const reconciled = await reconcileCampaignFromWebhook(
        {
          messageId,
          brevoTag: campaignTag,
          emailHash,
          brevoEvent,
          occurredAt: nowIso,
        },
        { campaignStore: deps.campaignStore }
      );
      if (reconciled.matched) {
        matchedCampaignId = reconciled.campaignId;
      }
    } catch {
      // Do not break subscriber suppression/delivery webhook processing if campaign
      // tables are not yet migrated or temporarily unreachable.
    }
  }

  await deps.store.appendDeliveryLog({
    id: crypto.randomUUID(),
    ...(matchedCampaignId ? { campaignId: matchedCampaignId } : {}),
    emailHash,
    event: mappedEvent,
    messageId,
    occurredAt: nowIso,
    detail: payload.reason ? `${brevoEvent}: ${String(payload.reason).slice(0, 120)}` : brevoEvent,
  });

  if (subscriber) {
    const alreadySuppressed =
      subscriber.suppressionStatus === 'complained' ||
      subscriber.suppressionStatus === 'hard_bounced' ||
      subscriber.status === 'complained' ||
      subscriber.status === 'bounced';

    subscriber.delivery.lastEvent = mappedEvent;
    subscriber.delivery.lastEventAt = nowIso;
    if (messageId) {
      subscriber.delivery.lastMessageId = messageId;
    }

    if (brevoEvent === 'soft_bounce') {
      subscriber.delivery.bounceCount += 1;
      if (!alreadySuppressed) {
        subscriber.delivery.bounceType = 'soft';
        if (subscriber.suppressionStatus === 'none') {
          subscriber.suppressionStatus = 'soft_bounced';
        }
        if (subscriber.delivery.bounceCount >= 3) {
          subscriber.status = 'bounced';
          subscriber.suppressionStatus = 'hard_bounced';
          delete subscriber.confirmTokenHash;
          delete subscriber.confirmTokenExpiresAt;
        }
      }
    } else if (
      brevoEvent === 'hard_bounce' ||
      brevoEvent === 'invalid' ||
      brevoEvent === 'invalid_email' ||
      brevoEvent === 'blocked'
    ) {
      subscriber.delivery.bounceCount += 1;
      if (subscriber.suppressionStatus !== 'complained' && subscriber.status !== 'complained') {
        subscriber.delivery.bounceType = brevoEvent;
        subscriber.status = 'bounced';
        subscriber.suppressionStatus = 'hard_bounced';
      }
      delete subscriber.confirmTokenHash;
      delete subscriber.confirmTokenExpiresAt;
    } else if (brevoEvent === 'spam') {
      subscriber.delivery.complainedAt = nowIso;
      subscriber.status = 'complained';
      subscriber.suppressionStatus = 'complained';
      delete subscriber.confirmTokenHash;
      delete subscriber.confirmTokenExpiresAt;
    } else if (brevoEvent === 'unsubscribed') {
      if (!alreadySuppressed) {
        subscriber.status = 'unsubscribed';
      }
      if (subscriber.suppressionStatus === 'none') {
        subscriber.suppressionStatus = 'unsubscribed';
      }
      subscriber.unsubscribedAt = subscriber.unsubscribedAt ?? nowIso;
      delete subscriber.confirmTokenHash;
      delete subscriber.confirmTokenExpiresAt;
    }

    subscriber.updatedAt = nowIso;
    await deps.store.saveSubscriber(subscriber);
  }

  return {
    statusCode: 200,
    body: {
      ok: true,
      code: 'WEBHOOK_PROCESSED',
      status: subscriber?.status ?? mappedEvent,
      message: `Processed Brevo ${brevoEvent} event.`,
    },
  };
}
