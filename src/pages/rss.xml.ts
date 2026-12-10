import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';
import type { APIContext } from 'astro';
import { SITE_CONFIG } from '@/utils';

export async function GET(context: APIContext) {
  const [reviews, comparisons, alternatives, categories] = await Promise.all([
    getCollection('reviews', ({ data }) => !data.draft),
    getCollection('comparisons', ({ data }) => !data.draft),
    getCollection('alternatives', ({ data }) => !data.draft),
    getCollection('categories', ({ data }) => !data.draft),
  ]);

  const items = [
    ...reviews.map((entry) => ({
      title: entry.data.title,
      description: entry.data.description,
      pubDate: new Date(entry.data.publishedTime),
      link: `/reviews/${entry.slug}/`,
    })),
    ...comparisons.map((entry) => ({
      title: entry.data.title,
      description: entry.data.description,
      pubDate: new Date(entry.data.publishedTime),
      link: `/comparisons/${entry.slug}/`,
    })),
    ...alternatives.map((entry) => ({
      title: entry.data.title,
      description: entry.data.description,
      pubDate: new Date(entry.data.publishedTime),
      link: `/alternatives/${entry.slug}/`,
    })),
    ...categories.map((entry) => ({
      title: `${entry.data.title} Software Guide`,
      description: entry.data.description,
      pubDate: new Date(entry.data.publishedTime),
      link: `/categories/${entry.slug}/`,
    })),
  ].sort((a, b) => b.pubDate.getTime() - a.pubDate.getTime());

  return rss({
    title: SITE_CONFIG.name,
    description: SITE_CONFIG.description,
    site: context.site ?? SITE_CONFIG.url,
    items,
    customData: '<language>en-us</language>',
  });
}
