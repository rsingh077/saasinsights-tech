import type { ApiRequest, ApiResponse } from '../_lib/newsletter-types.js';
import { NewsletterConfigError } from '../_lib/newsletter-types.js';
import { createNewsletterStore } from '../_lib/newsletter-store.js';
import { createCampaignStore } from '../_lib/campaign-store.js';
import { handleDeliveryWebhook } from '../_lib/newsletter-service.js';
import { readRawBody, sendJson } from '../_lib/http-helpers.js';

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

  try {
    const rawBody = await readRawBody(req);
    const store = createNewsletterStore();
    let campaignStore;
    try {
      campaignStore = createCampaignStore();
    } catch {
      campaignStore = undefined;
    }
    const result = await handleDeliveryWebhook(rawBody, req.headers, { store, campaignStore });
    sendJson(res, result.statusCode, result.body);
  } catch (err) {
    if (err instanceof NewsletterConfigError) {
      sendJson(res, err.statusCode, {
        ok: false,
        code: err.code,
        message: err.message,
      });
      return;
    }
    sendJson(res, 500, {
      ok: false,
      code: 'WEBHOOK_ERROR',
      message: 'Unable to process delivery status webhook.',
    });
  }
}
