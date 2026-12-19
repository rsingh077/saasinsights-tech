import crypto from 'node:crypto';
import type { CampaignContentBlock, CampaignDraftInput } from './campaign-types.js';
import {
  OFFICIAL_NEWSLETTER_SENDER_EMAIL,
  OFFICIAL_NEWSLETTER_SENDER_NAME,
} from './email-provider.js';

const UNSUB_PLACEHOLDER = '__SAASINSIGHTS_UNSUBSCRIBE_URL__';
const MAX_BLOCKS = 50;
const MAX_LIST_ITEMS = 20;
const DEFAULT_BATCH_SIZE = 10;
const MAX_BATCH_SIZE = 50;
const CRLF_REGEX = /[\r\n]/;

export class CampaignValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CampaignValidationError';
    this.code = code;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function assertCleanText(value: unknown, field: string, maxLen: number, allowNewlines = true): string {
  if (typeof value !== 'string') {
    throw new CampaignValidationError('INVALID_FIELD', `${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new CampaignValidationError('INVALID_FIELD', `${field} cannot be empty.`);
  }
  if (trimmed.length > maxLen) {
    throw new CampaignValidationError('INVALID_FIELD', `${field} exceeds maximum length of ${maxLen}.`);
  }
  if (!allowNewlines && CRLF_REGEX.test(trimmed)) {
    throw new CampaignValidationError('INVALID_FIELD', `${field} cannot contain line breaks.`);
  }
  if (trimmed.includes(UNSUB_PLACEHOLDER)) {
    throw new CampaignValidationError('INVALID_FIELD', `${field} contains a reserved placeholder token.`);
  }
  return trimmed;
}

function validateSafeUrl(raw: unknown, field: string): string {
  if (typeof raw !== 'string') {
    throw new CampaignValidationError('INVALID_URL', `${field} must be a string URL.`);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000 || CRLF_REGEX.test(trimmed)) {
    throw new CampaignValidationError('INVALID_URL', `${field} is invalid.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CampaignValidationError('INVALID_URL', `${field} must be a valid absolute URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new CampaignValidationError('INVALID_URL', `${field} must use https://.`);
  }
  return parsed.toString();
}

export function validateCampaignDraftInput(input: CampaignDraftInput): {
  idempotencyKey?: string;
  name: string;
  subject: string;
  preheader?: string;
  blocks: CampaignContentBlock[];
  batchSize: number;
} {
  const name = assertCleanText(input.name, 'name', 160, false);
  const subject = assertCleanText(input.subject, 'subject', 200, false);
  const preheader =
    input.preheader !== undefined && input.preheader.trim().length > 0
      ? assertCleanText(input.preheader, 'preheader', 200, false)
      : undefined;

  let idempotencyKey: string | undefined;
  if (input.idempotencyKey !== undefined && input.idempotencyKey.trim().length > 0) {
    idempotencyKey = assertCleanText(input.idempotencyKey, 'idempotencyKey', 128, false);
    if (idempotencyKey.length < 8) {
      throw new CampaignValidationError(
        'INVALID_IDEMPOTENCY_KEY',
        'idempotencyKey must be at least 8 characters long.'
      );
    }
  }

  const batchSize =
    input.batchSize === undefined ? DEFAULT_BATCH_SIZE : Number(input.batchSize);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
    throw new CampaignValidationError(
      'INVALID_BATCH_SIZE',
      `batchSize must be an integer between 1 and ${MAX_BATCH_SIZE}.`
    );
  }

  if (!Array.isArray(input.blocks) || input.blocks.length === 0 || input.blocks.length > MAX_BLOCKS) {
    throw new CampaignValidationError(
      'INVALID_BLOCKS',
      `blocks must be an array of 1 to ${MAX_BLOCKS} structured content blocks.`
    );
  }

  const normalizedBlocks: CampaignContentBlock[] = input.blocks.map((block, idx) => {
    const label = `blocks[${idx}]`;
    if (!block || typeof block !== 'object') {
      throw new CampaignValidationError('INVALID_BLOCKS', `${label} must be an object.`);
    }
    switch (block.type) {
      case 'heading':
        return { type: 'heading', text: assertCleanText(block.text, `${label}.text`, 180, false) };
      case 'paragraph':
        return { type: 'paragraph', text: assertCleanText(block.text, `${label}.text`, 2500, true) };
      case 'bullet_list': {
        if (!Array.isArray(block.items) || block.items.length === 0 || block.items.length > MAX_LIST_ITEMS) {
          throw new CampaignValidationError(
            'INVALID_BLOCKS',
            `${label}.items must contain 1 to ${MAX_LIST_ITEMS} items.`
          );
        }
        const title =
          block.title !== undefined && block.title.trim().length > 0
            ? assertCleanText(block.title, `${label}.title`, 120, false)
            : undefined;
        return {
          type: 'bullet_list',
          ...(title ? { title } : {}),
          items: block.items.map((item, j) => assertCleanText(item, `${label}.items[${j}]`, 400, false)),
        };
      }
      case 'callout': {
        const title =
          block.title !== undefined && block.title.trim().length > 0
            ? assertCleanText(block.title, `${label}.title`, 120, false)
            : undefined;
        return {
          type: 'callout',
          ...(title ? { title } : {}),
          text: assertCleanText(block.text, `${label}.text`, 1200, true),
        };
      }
      case 'button':
        return {
          type: 'button',
          label: assertCleanText(block.label, `${label}.label`, 64, false),
          url: validateSafeUrl(block.url, `${label}.url`),
        };
      case 'divider':
        return { type: 'divider' };
      default:
        throw new CampaignValidationError('INVALID_BLOCKS', `${label}.type is not supported.`);
    }
  });

  return {
    ...(idempotencyKey ? { idempotencyKey } : {}),
    name,
    subject,
    ...(preheader ? { preheader } : {}),
    blocks: normalizedBlocks,
    batchSize,
  };
}

function renderParagraphLines(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br />');
}

/**
 * Renders validated structured content blocks into the locked SaaSInsights
 * branded email template (#7C3AED / #2563EB / #06B6D4 / #0B0F1A).
 * Inserts a placeholder unsubscribe URL replaced per-recipient at send time.
 */
export function renderCampaignTemplates(params: {
  subject: string;
  preheader?: string;
  blocks: CampaignContentBlock[];
}): { htmlBody: string; textBody: string } {
  const htmlBlocks: string[] = [];
  const textBlocks: string[] = [];

  for (const block of params.blocks) {
    switch (block.type) {
      case 'heading':
        htmlBlocks.push(
          `<h2 style="font-size:20px;line-height:1.35;font-weight:700;color:#ffffff;margin:24px 0 10px;">${escapeHtml(block.text)}</h2>`
        );
        textBlocks.push(`## ${block.text}`, '');
        break;
      case 'paragraph':
        htmlBlocks.push(
          `<p style="font-size:15px;line-height:1.65;color:#cbd5e1;margin:0 0 16px;">${renderParagraphLines(block.text)}</p>`
        );
        textBlocks.push(block.text, '');
        break;
      case 'bullet_list': {
        const titleHtml = block.title
          ? `<p style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#a78bfa;margin:0 0 10px;">${escapeHtml(block.title)}</p>`
          : '';
        const itemsHtml = block.items
          .map((item) => `<li style="margin:0 0 6px;">${escapeHtml(item)}</li>`)
          .join('');
        htmlBlocks.push(
          `<div style="background:#0B0F1A;border:1px solid #1f2937;border-radius:10px;padding:18px 20px;margin:0 0 20px;">${titleHtml}<ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.65;color:#cbd5e1;">${itemsHtml}</ul></div>`
        );
        if (block.title) textBlocks.push(block.title.toUpperCase());
        for (const item of block.items) textBlocks.push(`- ${item}`);
        textBlocks.push('');
        break;
      }
      case 'callout': {
        const titleHtml = block.title
          ? `<p style="font-size:13px;font-weight:700;color:#06B6D4;margin:0 0 6px;">${escapeHtml(block.title)}</p>`
          : '';
        htmlBlocks.push(
          `<div style="border-left:3px solid #7C3AED;background:#0B0F1A;border-radius:0 10px 10px 0;padding:14px 18px;margin:0 0 20px;">${titleHtml}<p style="font-size:14px;line-height:1.6;color:#e2e8f0;margin:0;">${renderParagraphLines(block.text)}</p></div>`
        );
        if (block.title) textBlocks.push(`[${block.title}]`);
        textBlocks.push(block.text, '');
        break;
      }
      case 'button':
        htmlBlocks.push(
          `<p style="margin:22px 0;"><a href="${escapeHtml(block.url)}" style="display:inline-block;background:linear-gradient(90deg,#7C3AED 0%,#2563EB 100%);color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:8px;">${escapeHtml(block.label)}</a></p>`
        );
        textBlocks.push(`${block.label}: ${block.url}`, '');
        break;
      case 'divider':
        htmlBlocks.push(`<hr style="border:none;border-top:1px solid #1f2937;margin:24px 0;" />`);
        textBlocks.push('---', '');
        break;
    }
  }

  const preheaderHtml = params.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(params.preheader)}</div>`
    : '';

  const htmlBody = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(params.subject)}</title>
  </head>
  <body style="margin:0;font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0B0F1A;color:#e2e8f0;padding:32px 16px;">
    ${preheaderHtml}
    <div style="max-width:600px;margin:0 auto;background:#111827;border:1px solid #1f2937;border-radius:14px;overflow:hidden;">
      <div style="height:4px;background:linear-gradient(90deg,#7C3AED 0%,#2563EB 50%,#06B6D4 100%);"></div>
      <div style="padding:32px;">
        <p style="font-size:13px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#06B6D4;margin:0 0 8px;">SaaSInsights</p>
        <h1 style="font-size:26px;line-height:1.25;font-weight:700;color:#ffffff;margin:0 0 20px;">${escapeHtml(params.subject)}</h1>
        ${htmlBlocks.join('\n        ')}
        <hr style="border:none;border-top:1px solid #1f2937;margin:28px 0 18px;" />
        <p style="font-size:12px;line-height:1.6;color:#94a3b8;margin:0 0 6px;">INDEPENDENT SAAS RESEARCH, REVIEWS &amp; COMPARISONS</p>
        <p style="font-size:12px;line-height:1.6;color:#94a3b8;margin:0;">
          You received this email because you subscribed to ${escapeHtml(OFFICIAL_NEWSLETTER_SENDER_NAME)}.
          <a href="${UNSUB_PLACEHOLDER}" style="color:#06B6D4;text-decoration:underline;">Unsubscribe with one click</a>
          or review our <a href="https://www.saasinsights.tech/privacy/" style="color:#94a3b8;text-decoration:underline;">Privacy Policy</a>.
        </p>
      </div>
    </div>
  </body>
</html>`;

  const textBody = [
    params.subject,
    ...(params.preheader ? [params.preheader] : []),
    '',
    ...textBlocks,
    '---',
    `Sender: ${OFFICIAL_NEWSLETTER_SENDER_NAME} (${OFFICIAL_NEWSLETTER_SENDER_EMAIL})`,
    'INDEPENDENT SAAS RESEARCH, REVIEWS & COMPARISONS',
    `Unsubscribe with one click: ${UNSUB_PLACEHOLDER}`,
    'Privacy Policy: https://www.saasinsights.tech/privacy/',
  ].join('\n');

  return { htmlBody, textBody };
}

export function injectUnsubscribeUrl(
  template: { htmlBody: string; textBody: string },
  unsubscribeUrl: string
): { html: string; text: string } {
  return {
    html: template.htmlBody.split(UNSUB_PLACEHOLDER).join(escapeHtml(unsubscribeUrl)),
    text: template.textBody.split(UNSUB_PLACEHOLDER).join(unsubscribeUrl),
  };
}

export function computeCampaignContentSha256(params: {
  subject: string;
  preheader?: string;
  blocks: CampaignContentBlock[];
}): string {
  const canonical = JSON.stringify({
    subject: params.subject,
    preheader: params.preheader ?? null,
    blocks: params.blocks,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}
