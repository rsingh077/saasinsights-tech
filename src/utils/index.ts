import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(date: Date | string, options?: Intl.DateTimeFormatOptions): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    ...options,
  });
}

export function formatRelativeTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffMinutes = Math.floor(diffMs / (1000 * 60));

  if (diffMinutes < 1) return 'Just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return formatDate(d);
}

export function getScoreClass(score: number): string {
  if (score >= 9.0) return 'score-badge-excellent';
  if (score >= 8.0) return 'score-badge-great';
  if (score >= 7.0) return 'score-badge-good';
  if (score >= 6.0) return 'score-badge-fair';
  return 'score-badge-poor';
}

export function getScoreLabel(score: number): string {
  if (score >= 9.0) return 'Excellent';
  if (score >= 8.0) return 'Great';
  if (score >= 7.0) return 'Good';
  if (score >= 6.0) return 'Fair';
  return 'Poor';
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function truncate(text: string, length: number): string {
  if (text.length <= length) return text;
  return text.slice(0, length).trim() + '...';
}

export function generateId(): string {
  return Math.random().toString(36).substring(2, 11);
}

export function debounce<T extends (...args: unknown[]) => unknown>(
  fn: T,
  delay: number
): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout>;
  return (...args: Parameters<T>) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

export function classNames(...classes: (string | boolean | undefined | null)[]): string {
  return classes.filter(Boolean).join(' ');
}

export interface SocialProfile {
  id: 'x' | 'linkedin' | 'github';
  name: string;
  handle: string;
  url: string;
  ariaLabel: string;
}

export interface ContactEmail {
  id: 'hello' | 'editorial' | 'support' | 'partnerships' | 'newsletter';
  address: string;
  label: string;
  description: string;
  mailto: string;
}

export const SITE_CONFIG = {
  name: 'SaaSInsights',
  description: 'Independent SaaS tool comparisons, software reviews, and buying guides.',
  url: 'https://www.saasinsights.tech',
  ogImage: '/og-default.png',
  twitterHandle: '@SaaSInsights_',
  author: 'SaaSInsights Editorial Team',
  newsletterSender: 'SaaSInsights <newsletter@saasinsights.tech>',
  socialLinks: [
    {
      id: 'x',
      name: 'X',
      handle: '@SaaSInsights_',
      url: 'https://x.com/SaaSInsights_',
      ariaLabel: 'Follow SaaSInsights on X',
    },
    {
      id: 'linkedin',
      name: 'LinkedIn',
      handle: 'SaaSInsights',
      url: 'https://www.linkedin.com/company/saasinsights/',
      ariaLabel: 'Follow SaaSInsights on LinkedIn',
    },
    {
      id: 'github',
      name: 'GitHub',
      handle: 'rsingh077/saasinsights-tech',
      url: 'https://github.com/rsingh077/saasinsights-tech',
      ariaLabel: 'View SaaSInsights on GitHub',
    },
  ] as readonly SocialProfile[],
  contactEmails: {
    hello: {
      id: 'hello',
      address: 'hello@saasinsights.tech',
      label: 'General Inquiries',
      description: 'General questions, feedback, and site inquiries',
      mailto: 'mailto:hello@saasinsights.tech?subject=SaaSInsights%20General%20Inquiry',
    },
    editorial: {
      id: 'editorial',
      address: 'editorial@saasinsights.tech',
      label: 'Editorial Tips & Corrections',
      description: 'Product updates, factual corrections, and methodology questions',
      mailto: 'mailto:editorial@saasinsights.tech?subject=Editorial%20Tip%20or%20Correction',
    },
    support: {
      id: 'support',
      address: 'support@saasinsights.tech',
      label: 'Reader Support',
      description: 'Account, privacy, accessibility, and technical support',
      mailto: 'mailto:support@saasinsights.tech?subject=SaaSInsights%20Support%20Request',
    },
    partnerships: {
      id: 'partnerships',
      address: 'partnerships@saasinsights.tech',
      label: 'Partnerships & Business Development',
      description: 'Affiliate programs, data licensing, and co-marketing inquiries',
      mailto: 'mailto:partnerships@saasinsights.tech?subject=SaaSInsights%20Partnership%20Inquiry',
    },
    newsletter: {
      id: 'newsletter',
      address: 'newsletter@saasinsights.tech',
      label: 'Newsletter & Subscriber Updates',
      description: 'Newsletter delivery, subscription help, and editorial briefings',
      mailto: 'mailto:newsletter@saasinsights.tech?subject=SaaSInsights%20Newsletter%20Inquiry',
    },
  } satisfies Record<'hello' | 'editorial' | 'support' | 'partnerships' | 'newsletter', ContactEmail>,
  categories: [
    { slug: 'crm', name: 'CRM', icon: 'users' },
    { slug: 'project-management', name: 'Project Management', icon: 'kanban' },
  ],
  navItems: [
    { href: '/', label: 'Home' },
    { href: '/categories/', label: 'Categories' },
    { href: '/comparisons/', label: 'Comparisons' },
    { href: '/reviews/', label: 'Reviews' },
    { href: '/guides/', label: 'Guides' },
    { href: '/alternatives/', label: 'Alternatives' },
  ],
} as const;

export type Category = typeof SITE_CONFIG.categories[0];
export type NavItem = typeof SITE_CONFIG.navItems[0];