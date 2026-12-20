import {
  assertSafeEmailUrl,
  DEFAULT_SENDER_EMAIL,
  DEFAULT_SENDER_NAME,
  EMAIL_UNSUB_PLACEHOLDER,
  escapeEmailHtml,
  renderPrimaryButton,
  renderSharedEmailLayout,
  SITE_HOME_URL,
  SITE_PRIVACY_URL,
} from './shared-layout.js';

export interface NewsletterArticleSection {
  title: string;
  excerpt: string;
  ctaLabel: string;
  ctaUrl: string;
  category?: string;
}

export function renderEditorialNewsletterEmail(params: {
  subject: string;
  preheader?: string;
  introSummary?: string;
  articles?: NewsletterArticleSection[];
  bodyHtml?: string;
  bodyText?: string;
  unsubscribeUrl?: string;
  senderName?: string;
  senderEmail?: string;
}): { htmlBody: string; textBody: string } {
  const senderName = params.senderName || DEFAULT_SENDER_NAME;
  const senderEmail = params.senderEmail || DEFAULT_SENDER_EMAIL;
  const unsubUrl = params.unsubscribeUrl
    ? assertSafeEmailUrl(params.unsubscribeUrl, 'unsubscribeUrl', { allowUnsubPlaceholder: true })
    : EMAIL_UNSUB_PLACEHOLDER;

  const htmlParts: string[] = [];
  const textParts: string[] = [];

  if (params.introSummary) {
    htmlParts.push(
      `<p style="margin: 0 0 20px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 16px; line-height: 1.65; color: #334155;">${escapeEmailHtml(params.introSummary)}</p>`
    );
    textParts.push(params.introSummary, '');
  }

  if (params.articles && params.articles.length > 0) {
    for (const article of params.articles) {
      const safeUrl = assertSafeEmailUrl(article.ctaUrl, 'article.ctaUrl');
      const catBadge = article.category
        ? `<p style="margin: 0 0 6px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #7C3AED;">${escapeEmailHtml(article.category)}</p>`
        : '';
      htmlParts.push(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 0 0 18px 0; background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 10px;">
  <tr>
    <td style="padding: 20px;">
      ${catBadge}
      <h2 style="margin: 0 0 8px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 18px; line-height: 1.35; font-weight: 700; color: #0F172A;">${escapeEmailHtml(article.title)}</h2>
      <p style="margin: 0 0 14px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; line-height: 1.6; color: #334155;">${escapeEmailHtml(article.excerpt)}</p>
      ${renderPrimaryButton(article.ctaLabel, safeUrl, { margin: '16px 0 4px 0' })}
    </td>
  </tr>
</table>`);
      textParts.push(
        ...(article.category ? [`[${article.category.toUpperCase()}]`] : []),
        `## ${article.title}`,
        article.excerpt,
        `${article.ctaLabel}: ${safeUrl}`,
        ''
      );
    }
  }

  if (params.bodyHtml) {
    htmlParts.push(params.bodyHtml);
  }
  if (params.bodyText) {
    textParts.push(params.bodyText);
  }

  htmlParts.push(
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 24px 0 16px 0;"><tr><td height="1" bgcolor="#E2E8F0" style="background-color: #E2E8F0; font-size: 0; line-height: 0;">&nbsp;</td></tr></table><p style="margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.5; color: #0F172A;"><strong>The SaaSInsights Editorial Team</strong><br /><span style="color: #64748B; font-size: 13px;">Independent Software Research &amp; Editorial</span></p>`
  );

  const htmlBody = renderSharedEmailLayout({
    title: params.subject,
    preheader: params.preheader,
    eyebrow: 'Editorial Briefing',
    heading: params.subject,
    bodyHtml: htmlParts.join('\n'),
    unsubscribeUrl: unsubUrl,
    senderName,
    senderEmail,
    footerNoteHtml: `You received this editorial briefing because you subscribed to ${escapeEmailHtml(senderName)}.`,
  });

  const textBody = [
    params.subject,
    ...(params.preheader ? [params.preheader] : []),
    '',
    ...textParts,
    '---',
    `Website: ${SITE_HOME_URL}`,
    `Sender: ${senderName} (${senderEmail})`,
    `Unsubscribe with one click: ${unsubUrl}`,
    `Privacy Policy: ${SITE_PRIVACY_URL}`,
  ].join('\n');

  return { htmlBody, textBody };
}
