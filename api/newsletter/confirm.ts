import type { ApiRequest, ApiResponse } from '../_lib/newsletter-types.js';
import { NewsletterConfigError } from '../_lib/newsletter-types.js';
import { createNewsletterStore } from '../_lib/newsletter-store.js';
import { handleConfirm } from '../_lib/newsletter-service.js';
import {
  extractQueryParam,
  sendJson,
  sendStatusHtml,
  wantsJson,
} from '../_lib/http-helpers.js';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, {
      ok: false,
      code: 'METHOD_NOT_ALLOWED',
      message: 'Method not allowed.',
    });
    return;
  }

  const token = extractQueryParam(req, 'token');

  try {
    const store = createNewsletterStore();
    const result = await handleConfirm(token, { store });

    if (wantsJson(req)) {
      sendJson(res, result.statusCode, result.body);
      return;
    }

    sendStatusHtml(res, result.statusCode, {
      title: result.body.ok ? 'Subscription Confirmed' : 'Confirmation Issue',
      heading: result.body.ok
        ? 'Your subscription is confirmed'
        : 'Could not confirm subscription',
      message: result.body.message,
      ok: result.body.ok,
    });
  } catch (err) {
    const message =
      err instanceof NewsletterConfigError
        ? err.message
        : 'Unable to verify confirmation token right now.';
    const statusCode = err instanceof NewsletterConfigError ? err.statusCode : 500;
    if (wantsJson(req)) {
      sendJson(res, statusCode, { ok: false, code: 'CONFIRM_ERROR', message });
      return;
    }
    sendStatusHtml(res, statusCode, {
      title: 'Confirmation Unavailable',
      heading: 'Confirmation unavailable',
      message,
      ok: false,
    });
  }
}
