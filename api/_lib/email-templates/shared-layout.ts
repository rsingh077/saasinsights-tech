export const EMAIL_UNSUB_PLACEHOLDER = '__SAASINSIGHTS_UNSUBSCRIBE_URL__';
export const SITE_HOME_URL = 'https://www.saasinsights.tech/';
export const SITE_PRIVACY_URL = 'https://www.saasinsights.tech/privacy/';
export const SITE_LOGO_ICON_URL = 'https://www.saasinsights.tech/brand-icon-96.png';
export const DEFAULT_SENDER_NAME = 'SaaSInsights';
export const DEFAULT_SENDER_EMAIL = 'newsletter@saasinsights.tech';

const CRLF_REGEX = /[\r\n]/;

export function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function assertSafeEmailUrl(
  raw: string,
  field: string,
  options?: { allowUnsubPlaceholder?: boolean }
): string {
  if (typeof raw !== 'string') {
    throw new Error(`${field} must be a string URL.`);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000 || CRLF_REGEX.test(trimmed)) {
    throw new Error(`${field} is empty or contains invalid characters.`);
  }
  if (options?.allowUnsubPlaceholder && trimmed === EMAIL_UNSUB_PLACEHOLDER) {
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${field} must be a valid absolute URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${field} must use https://.`);
  }
  return parsed.toString();
}

export function renderPrimaryButton(
  label: string,
  url: string,
  options?: { margin?: string }
): string {
  const safeUrl = assertSafeEmailUrl(url, 'button.url');
  const margin = options?.margin ?? '24px 0';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: ${escapeEmailHtml(margin)};">
  <tr>
    <td align="center" bgcolor="#2563EB" style="background-color: #2563EB; border-radius: 8px;">
      <a href="${escapeEmailHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 13px 26px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; font-weight: 600; color: #FFFFFF; text-decoration: none; border-radius: 8px;">${escapeEmailHtml(label)}</a>
    </td>
  </tr>
</table>`;
}

export function renderSharedEmailLayout(params: {
  title: string;
  preheader?: string;
  eyebrow?: string;
  heading: string;
  bodyHtml: string;
  unsubscribeUrl?: string;
  senderName?: string;
  senderEmail?: string;
  footerNoteHtml?: string;
}): string {
  const senderName = params.senderName || DEFAULT_SENDER_NAME;
  const senderEmail = params.senderEmail || DEFAULT_SENDER_EMAIL;
  const eyebrow = params.eyebrow || 'Independent SaaS Research';

  const safeUnsubUrl = params.unsubscribeUrl
    ? assertSafeEmailUrl(params.unsubscribeUrl, 'unsubscribeUrl', { allowUnsubPlaceholder: true })
    : undefined;

  const preheaderHtml = params.preheader
    ? `<div style="display: none; max-height: 0; overflow: hidden; opacity: 0; mso-hide: all; font-size: 1px; line-height: 1px; color: #F8FAFC;">${escapeEmailHtml(params.preheader)}</div>`
    : '';

  const unsubLine = safeUnsubUrl
    ? `<a href="${escapeEmailHtml(safeUnsubUrl)}" style="color: #2563EB; text-decoration: underline;">Unsubscribe with one click</a> &middot; `
    : '';

  const extraFooter = params.footerNoteHtml
    ? `<p style="margin: 0 0 8px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 12px; line-height: 1.6; color: #475569;">${params.footerNoteHtml}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="X-UA-Compatible" content="IE=edge" />
    <title>${escapeEmailHtml(params.title)}</title>
  </head>
  <body style="margin: 0; padding: 0; background-color: #F8FAFC; color: #0F172A; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%;">
    ${preheaderHtml}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#F8FAFC" style="background-color: #F8FAFC; width: 100%;">
      <tr>
        <td align="center" style="padding: 32px 16px;">
          <!--[if mso]>
          <table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" width="600">
            <tr>
              <td>
          <![endif]-->
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; width: 100%; background-color: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 12px; overflow: hidden;">
            <!-- Brand Accent Bar -->
            <tr>
              <td>
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                  <tr>
                    <td width="34%" height="4" bgcolor="#7C3AED" style="background-color: #7C3AED; font-size: 0; line-height: 0;">&nbsp;</td>
                    <td width="33%" height="4" bgcolor="#2563EB" style="background-color: #2563EB; font-size: 0; line-height: 0;">&nbsp;</td>
                    <td width="33%" height="4" bgcolor="#06B6D4" style="background-color: #06B6D4; font-size: 0; line-height: 0;">&nbsp;</td>
                  </tr>
                </table>
              </td>
            </tr>
            <!-- Clean Light Branded Header (matches SiteLogo.astro) -->
            <tr>
              <td bgcolor="#FFFFFF" style="background-color: #FFFFFF; padding: 24px 32px 20px 32px; border-bottom: 1px solid #E2E8F0;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                  <tr>
                    <td align="left" style="vertical-align: middle;">
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td style="vertical-align: middle; padding-right: 10px;">
                            <a href="${SITE_HOME_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration: none;">
                              <img src="${SITE_LOGO_ICON_URL}" alt="${escapeEmailHtml(senderName)}" width="32" height="32" style="display: block; width: 32px; height: 32px; border: 0; border-radius: 8px;" />
                            </a>
                          </td>
                          <td style="vertical-align: middle;">
                            <a href="${SITE_HOME_URL}" target="_blank" rel="noopener noreferrer" style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 20px; font-weight: 700; letter-spacing: -0.02em; color: #0B0F1A; text-decoration: none; line-height: 1.1;">${escapeEmailHtml(senderName)}</a>
                          </td>
                        </tr>
                      </table>
                    </td>
                    <td align="right" style="vertical-align: middle;">
                      <span style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #2563EB;">${escapeEmailHtml(eyebrow)}</span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <!-- Main Content -->
            <tr>
              <td style="padding: 32px 32px 24px 32px; background-color: #FFFFFF;">
                <h1 style="margin: 0 0 18px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 24px; line-height: 1.3; font-weight: 700; color: #0F172A;">${escapeEmailHtml(params.heading)}</h1>
                ${params.bodyHtml}
              </td>
            </tr>
            <!-- Editorial Footer -->
            <tr>
              <td bgcolor="#F1F5F9" style="background-color: #F1F5F9; padding: 22px 32px; border-top: 1px solid #E2E8F0;">
                ${extraFooter}
                <p style="margin: 0 0 6px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #334155;">
                  ${escapeEmailHtml(senderName)} &middot; Independent SaaS Research, Reviews &amp; Comparisons
                </p>
                <p style="margin: 0 0 6px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 12px; line-height: 1.6; color: #475569;">
                  Sent by ${escapeEmailHtml(senderName)} (${escapeEmailHtml(senderEmail)})
                </p>
                <p style="margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 12px; line-height: 1.6; color: #475569;">
                  ${unsubLine}<a href="${SITE_HOME_URL}" style="color: #2563EB; text-decoration: underline;">Visit SaaSInsights</a> &middot; <a href="${SITE_PRIVACY_URL}" style="color: #475569; text-decoration: underline;">Privacy Policy</a>
                </p>
              </td>
            </tr>
          </table>
          <!--[if mso]>
              </td>
            </tr>
          </table>
          <![endif]-->
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
