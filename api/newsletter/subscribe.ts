import type { ApiRequest, ApiResponse } from '../_lib/newsletter-types.js';
import { NewsletterConfigError } from '../_lib/newsletter-types.js';
import { createNewsletterStore } from '../_lib/newsletter-store.js';
import { createEmailProvider } from '../_lib/email-provider.js';
import { handleSubscribe } from '../_lib/newsletter-service.js';
import { getHeader, readRawBody, sendJson, sendStatusHtml } from '../_lib/http-helpers.js';

function isJsonRequest(req: ApiRequest): boolean {
  const accept = getHeader(req, 'accept') || '';
  const contentType = getHeader(req, 'content-type') || '';
  return contentType.includes('application/json') || accept.includes('application/json');
}

function respond(
  req: ApiRequest,
  res: ApiResponse,
  statusCode: number,
  body: { ok: boolean; code: string; message: string; status?: string; emailMasked?: string }
): void {
  if (isJsonRequest(req)) {
    sendJson(res, statusCode, body);
    return;
  }
  sendStatusHtml(res, statusCode, {
    title: body.ok ? 'Subscription Updated' : 'Subscription Issue',
    heading: body.ok ? 'Thank you for subscribing!' : 'Could not complete subscription',
    message: body.message,
    ok: body.ok,
  });
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, {
      ok: false,
      code: 'METHOD_NOT_ALLOWED',
      message: 'Method not allowed.',
    });
    return;
  }

  let parsedBody: Record<string, unknown> = {};
  const contentType = (getHeader(req, 'content-type') || '').toLowerCase();
  try {
    const raw = await readRawBody(req);
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(raw);
      parsedBody = {
        email: params.get('email') ?? undefined,
        consent: params.get('consent') === 'on' || params.get('consent') === 'true',
        website: params.get('website') ?? undefined,
        company_url: params.get('company_url') ?? undefined,
        formRenderedAt: params.get('formRenderedAt') ?? undefined,
        sourcePath: params.get('sourcePath') ?? undefined,
      };
    } else {
      parsedBody = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    }
  } catch {
    respond(req, res, 400, {
      ok: false,
      code: 'INVALID_JSON',
      message: 'Invalid request payload.',
    });
    return;
  }

  try {
    const store = createNewsletterStore();
    const emailProvider = createEmailProvider();

    const forwardedFor = getHeader(req, 'x-forwarded-for');
    const ipAddress = forwardedFor?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
    const originHeader = getHeader(req, 'origin');
    const hostHeader = getHeader(req, 'host');
    const proto = getHeader(req, 'x-forwarded-proto') || (hostHeader?.startsWith('localhost') ? 'http' : 'https');
    const siteOrigin = originHeader || (hostHeader ? `${proto}://${hostHeader}` : 'https://www.saasinsights.tech');

    const result = await handleSubscribe(
      {
        email: parsedBody.email,
        consent: parsedBody.consent,
        website: parsedBody.website,
        company_url: parsedBody.company_url,
        formRenderedAt: parsedBody.formRenderedAt,
        sourcePath: parsedBody.sourcePath,
        siteOrigin,
        ipAddress,
        userAgent: getHeader(req, 'user-agent'),
        originHeader,
        hostHeader,
      },
      { store, emailProvider }
    );

    respond(req, res, result.statusCode, result.body);
  } catch (err) {
    if (err instanceof NewsletterConfigError) {
      respond(req, res, err.statusCode, {
        ok: false,
        code: err.code,
        message: err.message,
      });
      return;
    }

    respond(req, res, 500, {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: 'Unable to process newsletter subscription right now.',
    });
  }
}
