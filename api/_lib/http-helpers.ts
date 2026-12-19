import type { ApiRequest, ApiResponse } from './newsletter-types.js';

export function getHeader(req: ApiRequest, name: string): string | undefined {
  const val = req.headers[name] ?? req.headers[name.toLowerCase()];
  return Array.isArray(val) ? val[0] : val;
}

export async function readRawBody(req: ApiRequest): Promise<string> {
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);

  const chunks: Buffer[] = [];
  const stream = req as unknown as AsyncIterable<Buffer | string>;
  if (typeof stream[Symbol.asyncIterator] === 'function') {
    for await (const chunk of stream) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  return '';
}

export function sendJson(res: ApiResponse, statusCode: number, payload: unknown): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.status(statusCode);
  if (typeof res.json === 'function') {
    res.json(payload);
    return;
  }
  res.end(JSON.stringify(payload));
}

export function wantsJson(req: ApiRequest): boolean {
  const accept = getHeader(req, 'accept') || '';
  return accept.includes('application/json');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sendStatusHtml(
  res: ApiResponse,
  statusCode: number,
  params: { title: string; heading: string; message: string; ok: boolean }
): void {
  const badgeColor = params.ok ? '#34d399' : '#f87171';
  const badgeBg = params.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)';
  const badgeLabel = params.ok ? 'Confirmed' : 'Notice';

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${escapeHtml(params.title)} — SaaSInsights</title>
  </head>
  <body style="margin:0;font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0B0F1A;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;">
    <main style="max-width:520px;width:100%;background:#111827;border:1px solid #1f2937;border-radius:14px;overflow:hidden;text-align:center;">
      <div style="height:4px;background:linear-gradient(90deg,#7C3AED 0%,#2563EB 50%,#06B6D4 100%);"></div>
      <div style="padding:32px;">
        <p style="font-size:13px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#06B6D4;margin:0 0 12px;">SaaSInsights</p>
        <span style="display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;color:${badgeColor};background:${badgeBg};margin-bottom:16px;">${badgeLabel}</span>
        <h1 style="font-size:24px;line-height:1.3;color:#ffffff;margin:0 0 12px;">${escapeHtml(params.heading)}</h1>
        <p style="font-size:15px;line-height:1.6;color:#cbd5e1;margin:0 0 24px;">${escapeHtml(params.message)}</p>
        <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap;">
          <a href="https://www.saasinsights.tech/" style="display:inline-block;background:linear-gradient(90deg,#7C3AED 0%,#2563EB 100%);color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 20px;border-radius:8px;">Return to SaaSInsights</a>
          <a href="https://www.saasinsights.tech/reviews/" style="display:inline-block;border:1px solid #374151;color:#e2e8f0;text-decoration:none;font-weight:600;font-size:14px;padding:10px 20px;border-radius:8px;">Browse Reviews</a>
        </div>
      </div>
    </main>
  </body>
</html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.status(statusCode);
  if (typeof res.send === 'function') {
    res.send(html);
    return;
  }
  res.end(html);
}

export function extractQueryParam(req: ApiRequest, key: string): string | undefined {
  if (req.query && req.query[key] !== undefined) {
    const val = req.query[key];
    return Array.isArray(val) ? val[0] : val;
  }
  if (req.url) {
    const parsed = new URL(req.url, 'https://www.saasinsights.tech');
    return parsed.searchParams.get(key) ?? undefined;
  }
  return undefined;
}
