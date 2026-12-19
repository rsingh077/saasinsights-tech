import type { ApiRequest, ApiResponse } from '../_lib/newsletter-types.js';
import { NewsletterConfigError } from '../_lib/newsletter-types.js';
import { createNewsletterStore } from '../_lib/newsletter-store.js';
import { handleUnsubscribe } from '../_lib/newsletter-service.js';
import {
  extractQueryParam,
  readRawBody,
  sendJson,
  sendStatusHtml,
  wantsJson,
} from '../_lib/http-helpers.js';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    sendJson(res, 405, {
      ok: false,
      code: 'METHOD_NOT_ALLOWED',
      message: 'Method not allowed.',
    });
    return;
  }

  let token = extractQueryParam(req, 'token');
  let reason: unknown = extractQueryParam(req, 'reason');

  if (req.method === 'POST') {
    const raw = await readRawBody(req);
    if (raw) {
      if (raw.trim().startsWith('{')) {
        try {
          const body = JSON.parse(raw) as Record<string, unknown>;
          if (!token && typeof body.token === 'string') token = body.token;
          if (!reason && typeof body.reason === 'string') reason = body.reason;
        } catch {
          // Ignore malformed JSON here; token check below handles missing token
        }
      } else {
        const params = new URLSearchParams(raw);
        if (!token) token = params.get('token') ?? undefined;
        if (!reason) reason = params.get('List-Unsubscribe') ?? params.get('reason') ?? undefined;
      }
    }
  }

  try {
    const store = createNewsletterStore();
    const result = await handleUnsubscribe(token, reason, { store });

    if (req.method === 'POST' || wantsJson(req)) {
      sendJson(res, result.statusCode, result.body);
      return;
    }

    sendStatusHtml(res, result.statusCode, {
      title: result.body.ok ? 'Unsubscribed' : 'Unsubscribe Issue',
      heading: result.body.ok
        ? 'You have been unsubscribed'
        : 'Could not process unsubscribe',
      message: result.body.message,
      ok: result.body.ok,
    });
  } catch (err) {
    const message =
      err instanceof NewsletterConfigError
        ? err.message
        : 'Unable to process unsubscribe request right now.';
    const statusCode = err instanceof NewsletterConfigError ? err.statusCode : 500;
    if (req.method === 'POST' || wantsJson(req)) {
      sendJson(res, statusCode, { ok: false, code: 'UNSUBSCRIBE_ERROR', message });
      return;
    }
    sendStatusHtml(res, statusCode, {
      title: 'Unsubscribe Unavailable',
      heading: 'Unsubscribe unavailable',
      message,
      ok: false,
    });
  }
}
