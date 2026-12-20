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

export function buildWelcomeEmail(params: {
  unsubscribeUrl?: string;
  senderName?: string;
  senderEmail?: string;
}): { subject: string; html: string; text: string } {
  const safeUnsubUrl = params.unsubscribeUrl
    ? assertSafeEmailUrl(params.unsubscribeUrl, 'unsubscribeUrl')
    : undefined;
  const senderName = params.senderName || DEFAULT_SENDER_NAME;
  const senderEmail = params.senderEmail || DEFAULT_SENDER_EMAIL;

  const subject = 'Welcome to SaaSInsights';

  const bodyHtml = `
<p style="margin: 0 0 12px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 16px; line-height: 1.65; font-weight: 600; color: #0F172A;">
  We&rsquo;re glad you&rsquo;re here.
</p>
<p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 16px; line-height: 1.65; color: #334155;">
  Thank you for subscribing to <strong>${escapeEmailHtml(senderName)}</strong>, an independent SaaS research publication. Your subscription is now active and future briefings will arrive from <strong>${escapeEmailHtml(senderEmail)}</strong>.
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 20px 0 24px 0; background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px;">
  <tr>
    <td style="padding: 18px 20px;">
      <p style="margin: 0 0 10px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #7C3AED;">What to Expect</p>
      <ul style="margin: 0; padding-left: 18px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; line-height: 1.7; color: #334155;">
        <li><strong>SaaS reviews:</strong> Hands-on evaluations with transparent scoring and pricing breakdowns</li>
        <li><strong>Software comparisons:</strong> Side-by-side analysis built for real procurement decisions</li>
        <li><strong>Buying guides:</strong> Practical frameworks across CRM and Project Management</li>
        <li><strong>Independent research:</strong> Objective analysis free from vendor-paid rankings</li>
      </ul>
    </td>
  </tr>
</table>
${renderPrimaryButton('Explore Latest Research', SITE_HOME_URL)}
<p style="margin: 0 0 12px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; line-height: 1.6; font-weight: 600; color: #0F172A;">
  Better software decisions start with better research.
</p>
<p style="margin: 0 0 20px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #64748B;">
  You can manage your preferences or unsubscribe anytime using the one-click link in the footer below.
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
    preheader: 'Your SaaSInsights subscription is active — independent SaaS reviews, comparisons, and buying guides.',
    eyebrow: 'Welcome Briefing',
    heading: 'Welcome to SaaSInsights',
    bodyHtml,
    unsubscribeUrl: safeUnsubUrl,
    senderName,
    senderEmail,
    footerNoteHtml: safeUnsubUrl
      ? undefined
      : `Reply to <a href="mailto:${escapeEmailHtml(senderEmail)}" style="color: #2563EB; text-decoration: underline;">${escapeEmailHtml(senderEmail)}</a> to unsubscribe anytime.`,
  });

  const text = [
    'Welcome to SaaSInsights',
    '',
    "We're glad you're here.",
    '',
    'Thank you for subscribing to SaaSInsights, an independent SaaS research publication. Your subscription is now active.',
    '',
    'What you can expect:',
    '- SaaS reviews: Hands-on evaluations with transparent scoring and pricing breakdowns',
    '- Software comparisons: Side-by-side analysis built for real procurement decisions',
    '- Buying guides: Practical frameworks across CRM and Project Management',
    '- Independent research: Objective analysis free from vendor-paid rankings',
    '',
    `Explore latest research: ${SITE_HOME_URL}`,
    '',
    'Better software decisions start with better research.',
    '',
    'The SaaSInsights Editorial Team',
    'Independent Software Research & Editorial',
    '',
    ...(safeUnsubUrl
      ? ['Unsubscribe anytime with one click:', safeUnsubUrl, '']
      : [`To unsubscribe anytime, reply to ${senderEmail}.`, '']),
    `Privacy Policy: ${SITE_PRIVACY_URL}`,
    `Sender: ${senderName} (${senderEmail})`,
  ].join('\n');

  return { subject, html, text };
}
