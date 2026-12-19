import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  EmailDispatchInput,
  EmailDispatchResult,
  EmailProvider,
  WelcomeLookupResult,
} from './newsletter-types.js';
import { EmailProviderError, NewsletterConfigError } from './newsletter-types.js';
import { assertStagingRecipientAllowed, isStagingEnvironment } from './staging-guard.js';

const BREVO_SEND_TIMEOUT_MS = 10_000;
const BREVO_LOOKUP_TIMEOUT_MS = 5_000;

export const OFFICIAL_NEWSLETTER_SENDER_NAME =
  process.env.NEWSLETTER_SENDER_NAME || 'SaaSInsights';
export const OFFICIAL_NEWSLETTER_SENDER_EMAIL =
  process.env.NEWSLETTER_SENDER_EMAIL || 'newsletter@saasinsights.tech';

/**
 * Brevo Free HTTPS Transactional Email API adapter (/v3/smtp/email).
 * Uses BREVO_API_KEY strictly on the server side.
 */
export class BrevoEmailProvider implements EmailProvider {
  readonly name = 'brevo' as const;
  private readonly apiKey: string;
  private readonly sendTimeoutMs: number;
  private readonly lookupTimeoutMs: number;

  constructor(
    apiKey: string,
    options?: { sendTimeoutMs?: number; lookupTimeoutMs?: number }
  ) {
    this.apiKey = apiKey;
    this.sendTimeoutMs = options?.sendTimeoutMs ?? BREVO_SEND_TIMEOUT_MS;
    this.lookupTimeoutMs = options?.lookupTimeoutMs ?? BREVO_LOOKUP_TIMEOUT_MS;
  }

  async send(input: EmailDispatchInput): Promise<EmailDispatchResult> {
    // Defense-in-depth: block any disallowed recipient before touching Brevo in staging
    assertStagingRecipientAllowed(input.to);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.sendTimeoutMs);
    let response: Response;
    try {
      response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'api-key': this.apiKey,
        },
        body: JSON.stringify({
          sender: {
            name: input.senderName,
            email: input.senderEmail,
          },
          replyTo: {
            name: `${input.senderName} Newsletter`,
            email: input.replyToEmail,
          },
          to: [{ email: input.to }],
          subject: input.subject,
          htmlContent: input.html,
          textContent: input.text,
          headers: input.headers,
          ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new EmailProviderError(
          'timeout',
          `Brevo API request timed out after ${this.sendTimeoutMs}ms`
        );
      }
      throw new EmailProviderError(
        'network',
        `Brevo API network error: ${err instanceof Error ? err.message : 'unknown'}`
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const status = response.status;
      if (status === 429) {
        throw new EmailProviderError('rate_limited', `Brevo API rate limited (HTTP ${status})`, status);
      }
      if (status === 408 || status >= 500) {
        throw new EmailProviderError(
          status === 408 ? 'timeout' : 'provider_5xx',
          `Brevo API error (HTTP ${status})`,
          status
        );
      }
      throw new EmailProviderError(
        'definite_rejection',
        `Brevo API rejected request (HTTP ${status})`,
        status
      );
    }

    let data: { messageId?: string };
    try {
      data = (await response.json()) as { messageId?: string };
    } catch {
      throw new EmailProviderError(
        'invalid_response',
        'Brevo API returned 2xx with an unparseable response body.',
        response.status
      );
    }
    if (!data.messageId) {
      throw new EmailProviderError(
        'invalid_response',
        'Brevo API returned 2xx without a messageId.',
        response.status
      );
    }

    return {
      provider: 'brevo',
      messageId: data.messageId,
      accepted: true,
    };
  }

  /**
   * Read-only reconciliation lookup against Brevo transactional events API by tag.
   * Never throws on lookup failure — returns `{ found: false, indeterminate: true }`
   * so callers never mistake a telemetry outage for a definite rejection.
   */
  async lookupEmailEventByTag(input: {
    email: string;
    tag: string;
    sinceIso?: string;
  }): Promise<WelcomeLookupResult> {
    return this.lookupWelcomeEvent(input);
  }

  /**
   * Read-only reconciliation lookup against Brevo transactional events API.
   * Never throws on lookup failure — returns `{ found: false, indeterminate: true }`
   * so callers never mistake a telemetry outage for a definite rejection.
   */
  async lookupWelcomeEvent(input: {
    email: string;
    tag: string;
    sinceIso?: string;
  }): Promise<WelcomeLookupResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.lookupTimeoutMs);
    try {
      const params = new URLSearchParams({
        email: input.email,
        tags: input.tag,
        limit: '10',
      });
      const response = await fetch(
        `https://api.brevo.com/v3/smtp/statistics/events?${params.toString()}`,
        {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'api-key': this.apiKey,
          },
          signal: controller.signal,
        }
      );
      if (!response.ok) {
        return { found: false, indeterminate: true };
      }
      const data = (await response.json()) as {
        events?: Array<{
          email?: string;
          event?: string;
          tag?: string;
          tags?: string[];
          messageId?: string;
          'message-id'?: string;
          date?: string;
          ts?: number;
          ts_event?: number;
          ts_epoch?: number;
        }>;
      };
      const events = Array.isArray(data.events) ? data.events : [];
      if (events.length === 0) {
        return { found: false, indeterminate: false };
      }

      const expectedEmail = input.email.trim().toLowerCase();
      const normalizeEventMs = (ev: {
        date?: string;
        ts?: number;
        ts_event?: number;
        ts_epoch?: number;
      }): number | null => {
        if (typeof ev.ts_epoch === 'number' && Number.isFinite(ev.ts_epoch)) {
          return ev.ts_epoch;
        }
        if (typeof ev.ts_event === 'number' && Number.isFinite(ev.ts_event)) {
          return ev.ts_event * 1000;
        }
        if (typeof ev.ts === 'number' && Number.isFinite(ev.ts)) {
          return ev.ts * 1000;
        }
        if (ev.date) {
          const parsed = Date.parse(ev.date);
          if (!Number.isNaN(parsed)) return parsed;
        }
        return null;
      };

      const sinceMs = input.sinceIso ? Date.parse(input.sinceIso) : Number.NaN;
      const relevant = events.filter((ev) => {
        // Defensively verify email & tag match when returned by Brevo so a
        // proxy/API quirk can never cross-match another campaign or recipient.
        if (typeof ev.email === 'string' && ev.email.trim().toLowerCase() !== expectedEmail) {
          return false;
        }
        const hasTagField = typeof ev.tag === 'string' || Array.isArray(ev.tags);
        if (hasTagField) {
          const tagMatches =
            ev.tag === input.tag ||
            (Array.isArray(ev.tags) && ev.tags.includes(input.tag));
          if (!tagMatches) return false;
        }
        if (!Number.isFinite(sinceMs)) return true;
        const evMs = normalizeEventMs(ev);
        return evMs === null || evMs >= sinceMs - 60_000;
      });
      if (relevant.length === 0) {
        return { found: false, indeterminate: false };
      }

      const normalizeMsgId = (ev: { messageId?: string; 'message-id'?: string }) =>
        ev.messageId || ev['message-id'];
      const normalizeDate = (ev: {
        date?: string;
        ts?: number;
        ts_event?: number;
        ts_epoch?: number;
      }) => {
        const ms = normalizeEventMs(ev);
        return ms === null ? undefined : new Date(ms).toISOString();
      };

      const findByNames = (names: string[]) =>
        relevant.find((ev) => names.includes((ev.event || '').trim().toLowerCase()));

      const complained = findByNames(['spam']);
      if (complained) {
        return {
          found: true,
          status: 'complained',
          messageId: normalizeMsgId(complained),
          occurredAt: normalizeDate(complained),
        };
      }
      const bounced = findByNames(['hardbounces', 'hard_bounce', 'invalid', 'invalid_email', 'blocked']);
      if (bounced) {
        return {
          found: true,
          status: 'bounced',
          messageId: normalizeMsgId(bounced),
          occurredAt: normalizeDate(bounced),
        };
      }
      const delivered = findByNames(['delivered', 'opened', 'clicks']);
      if (delivered) {
        return {
          found: true,
          status: 'delivered',
          messageId: normalizeMsgId(delivered),
          occurredAt: normalizeDate(delivered),
        };
      }
      const accepted = findByNames(['requests', 'request', 'sent', 'deferred', 'softbounces', 'soft_bounce']);
      if (accepted) {
        return {
          found: true,
          status: 'accepted',
          messageId: normalizeMsgId(accepted),
          occurredAt: normalizeDate(accepted),
        };
      }
      return { found: false, indeterminate: false };
    } catch {
      return { found: false, indeterminate: true };
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface CapturedTestEmail extends EmailDispatchInput {
  messageId: string;
  sentAt: string;
}

class TestSinkEmailProvider implements EmailProvider {
  readonly name = 'test-sink' as const;
  private readonly outboxPath?: string;
  readonly sentMessages: CapturedTestEmail[] = [];

  constructor(outboxPath?: string) {
    this.outboxPath = outboxPath;
  }

  async send(input: EmailDispatchInput): Promise<EmailDispatchResult> {
    assertStagingRecipientAllowed(input.to);
    const messageId = `<test_${crypto.randomBytes(12).toString('hex')}@brevo.test>`;
    const captured: CapturedTestEmail = {
      ...input,
      messageId,
      sentAt: new Date().toISOString(),
    };
    this.sentMessages.push(captured);

    if (this.outboxPath) {
      await fs.mkdir(path.dirname(this.outboxPath), { recursive: true });
      let existing: CapturedTestEmail[] = [];
      try {
        existing = JSON.parse(await fs.readFile(this.outboxPath, 'utf8')) as CapturedTestEmail[];
      } catch {
        existing = [];
      }
      existing.push(captured);
      await fs.writeFile(this.outboxPath, JSON.stringify(existing, null, 2), 'utf8');
    }

    return {
      provider: 'test-sink',
      messageId,
      accepted: true,
    };
  }
}

export function createEmailProvider(): EmailProvider {
  const vercelEnv = (process.env.VERCEL_ENV || '').trim().toLowerCase();
  const isProductionDeployment = vercelEnv === 'production';

  // Preview/staging may opt into the fail-closed test-sink transport, taking precedence
  // over BREVO_API_KEY so initial Preview smoke tests never send real Brevo emails.
  // VERCEL_ENV === 'production' ALWAYS blocks test-sink selection even if misconfigured.
  if (
    !isProductionDeployment &&
    isStagingEnvironment() &&
    process.env.NEWSLETTER_EMAIL_TRANSPORT === 'test-sink'
  ) {
    return new TestSinkEmailProvider(process.env.NEWSLETTER_TEST_OUTBOX_PATH);
  }

  const brevoApiKey = process.env.BREVO_API_KEY;
  if (brevoApiKey) {
    return new BrevoEmailProvider(brevoApiKey);
  }

  const isVercel = process.env.VERCEL === '1';
  if (
    !isProductionDeployment &&
    !isVercel &&
    process.env.NODE_ENV !== 'production' &&
    process.env.NEWSLETTER_EMAIL_TRANSPORT === 'test-sink'
  ) {
    return new TestSinkEmailProvider(process.env.NEWSLETTER_TEST_OUTBOX_PATH);
  }

  throw new NewsletterConfigError(
    'EMAIL_PROVIDER_NOT_CONFIGURED',
    'Newsletter email delivery is not configured. Set BREVO_API_KEY with verified newsletter@saasinsights.tech sender before accepting subscriptions.',
    503
  );
}
