import {
  assertSafeEmailUrl,
  DEFAULT_SENDER_EMAIL,
  DEFAULT_SENDER_NAME,
  escapeEmailHtml,
  renderPrimaryButton,
  renderSharedEmailLayout,
  SITE_HOME_URL,
  SITE_PRIVACY_URL,
} from './shared-layout.js';

export function buildConfirmationEmail(params: {
  confirmUrl: string;
  unsubscribeUrl?: string;
  expiresHours?: number;
  senderName?: string;
  senderEmail?: string;
}): { subject: string; html: string; text: string } {
  const safeConfirmUrl = assertSafeEmailUrl(params.confirmUrl, 'confirmUrl');
  const safeUnsubUrl = params.unsubscribeUrl
    ? assertSafeEmailUrl(params.unsubscribeUrl, 'unsubscribeUrl')
    : undefined;
  const expiresHours = params.expiresHours ?? 24;
  const senderName = params.senderName || DEFAULT_SENDER_NAME;
  const senderEmail = params.senderEmail || DEFAULT_SENDER_EMAIL;

  const subject = 'Confirm your SaaSInsights subscription';

  const bodyHtml = `
<p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 16px; line-height: 1.65; color: #334155;">
  Thank you for subscribing to <strong>${escapeEmailHtml(senderName)}</strong>. Please confirm your email address before we activate your subscription.
</p>
<p style="margin: 0 0 20px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; line-height: 1.65; color: #334155;">
  No regular newsletter briefings will be sent to this address until you confirm below.
</p>
${renderPrimaryButton('Confirm Subscription', safeConfirmUrl)}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 0 0 18px 0; background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px;">
  <tr>
    <td style="padding: 14px 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 13px; line-height: 1.6; color: #475569;">
      This confirmation link expires in ${expiresHours} hours. If the button above does not work, copy and paste this URL into your browser:<br />
      <a href="${escapeEmailHtml(safeConfirmUrl)}" style="color: #2563EB; word-break: break-all; text-decoration: underline;">${escapeEmailHtml(safeConfirmUrl)}</a>
    </td>
  </tr>
</table>
<p style="margin: 0 0 20px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #64748B;">
  If you did not request this subscription, no action is needed and your address will remain inactive.
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 0 0 16px 0;">
  <tr><td height="1" bgcolor="#E2E8F0" style="background-color: #E2E8F0; font-size: 0; line-height: 0;">&nbsp;</td></tr>
</table>
<p style="margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.5; color: #0F172A;">
  <strong>The SaaSInsights Editorial Team</strong><br />
  <span style="color: #64748B; font-size: 13px;">Independent Software Research &amp; Editorial</span>
</p>`.trim();

  const html = renderSharedEmailLayout({
    title: subject,
    preheader: 'Confirm your email address to start receiving SaaSInsights research briefings.',
    eyebrow: 'Subscription Confirmation',
    heading: 'Confirm your SaaSInsights subscription',
    bodyHtml,
    unsubscribeUrl: safeUnsubUrl,
    senderName,
    senderEmail,
    footerNoteHtml: 'Your subscription is not active until you confirm via the link above.',
  });

  const text = [
    subject,
    '',
    `Thank you for subscribing to ${senderName}.`,
    'Confirmation is required before your subscription becomes active.',
    'No regular newsletter briefings will be sent until you confirm.',
    '',
    `Confirm your subscription (expires in ${expiresHours} hours):`,
    safeConfirmUrl,
    '',
    'If you did not request this, you can safely ignore this email.',
    ...(safeUnsubUrl ? ['', 'Unsubscribe link:', safeUnsubUrl] : []),
    '',
    `Website: ${SITE_HOME_URL}`,
    `Privacy Policy: ${SITE_PRIVACY_URL}`,
    `Sender: ${senderName} (${senderEmail})`,
  ].join('\n');

  return { subject, html, text };
}
