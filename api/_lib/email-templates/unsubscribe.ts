import {
  assertSafeEmailUrl,
  DEFAULT_SENDER_EMAIL,
  DEFAULT_SENDER_NAME,
  escapeEmailHtml,
  renderSharedEmailLayout,
  SITE_HOME_URL,
  SITE_PRIVACY_URL,
} from './shared-layout.js';

export function buildUnsubscribeConfirmationEmail(params?: {
  siteUrl?: string;
  senderName?: string;
  senderEmail?: string;
}): { subject: string; html: string; text: string } {
  const safeSiteUrl = assertSafeEmailUrl(params?.siteUrl || SITE_HOME_URL, 'siteUrl');
  const senderName = params?.senderName || DEFAULT_SENDER_NAME;
  const senderEmail = params?.senderEmail || DEFAULT_SENDER_EMAIL;

  const subject = 'Your SaaSInsights subscription has been updated';

  const bodyHtml = `
<p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 16px; line-height: 1.65; color: #334155;">
  This is a confirmation that you have been unsubscribed from <strong>${escapeEmailHtml(senderName)}</strong> newsletter briefings.
</p>
<p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; line-height: 1.65; color: #334155;">
  You will not receive future newsletter campaigns from this mailing list. No further action is required.
</p>
<p style="margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #64748B;">
  If this was done by mistake, you may request re-subscription anytime at <a href="${escapeEmailHtml(safeSiteUrl)}" style="color: #2563EB; text-decoration: underline;">${escapeEmailHtml(safeSiteUrl)}</a> (confirmation by email will be required).
</p>`.trim();

  const html = renderSharedEmailLayout({
    title: subject,
    preheader: 'You have been unsubscribed from SaaSInsights newsletter briefings.',
    eyebrow: 'Subscription Status',
    heading: 'You have been unsubscribed',
    bodyHtml,
    senderName,
    senderEmail,
    footerNoteHtml: 'This transactional notice confirms your unsubscribe request.',
  });

  const text = [
    subject,
    '',
    `This confirms that you have been unsubscribed from ${senderName} newsletter briefings.`,
    'You will not receive future newsletter campaigns from this list. No further action is needed.',
    '',
    `Website: ${safeSiteUrl}`,
    `Privacy Policy: ${SITE_PRIVACY_URL}`,
    `Sender: ${senderName} (${senderEmail})`,
  ].join('\n');

  return { subject, html, text };
}
