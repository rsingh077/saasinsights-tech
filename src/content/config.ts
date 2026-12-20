import { defineCollection, z } from 'astro:content';

const reviews = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    category: z.object({
      slug: z.string(),
      name: z.string(),
    }),
    verdict: z.string(),
    score: z.number().min(0).max(10),
    publishedTime: z.string().datetime(),
    modifiedTime: z.string().datetime().optional(),
    author: z.string(),
    readingTime: z.string(),
    affiliateUrl: z.string().url().optional(),
    quickSummary: z.array(z.string()),
    toc: z.array(z.object({
      id: z.string(),
      text: z.string(),
      level: z.number().min(2).max(3),
    })),
    pros: z.array(z.string()),
    cons: z.array(z.string()),
    primaryKeyword: z.string().optional(),
    relatedArticles: z.array(z.string()).optional(),
    sources: z.array(z.string().url()).optional(),
    affiliateDisclosure: z.boolean().default(true),
    draft: z.boolean().default(false),
  }),
});

const comparisons = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    category: z.string(),
    toolA: z.object({
      name: z.string(),
      logo: z.string().nullable().optional(),
      score: z.number().min(0).max(10),
      tagline: z.string(),
      overview: z.string().optional(),
      pricing: z.object({
        startingPrice: z.union([z.number(), z.literal('free')]),
        period: z.enum(['month', 'year']),
        freePlan: z.boolean(),
        freeTrial: z.boolean(),
      }),
      affiliateUrl: z.string().url().optional(),
      cta: z.object({
        text: z.string(),
        href: z.string(),
        affiliate: z.boolean().default(false),
      }),
      pros: z.array(z.string()),
      cons: z.array(z.string()),
    }),
    toolB: z.object({
      name: z.string(),
      logo: z.string().nullable().optional(),
      score: z.number().min(0).max(10),
      tagline: z.string(),
      overview: z.string().optional(),
      pricing: z.object({
        startingPrice: z.union([z.number(), z.literal('free')]),
        period: z.enum(['month', 'year']),
        freePlan: z.boolean(),
        freeTrial: z.boolean(),
      }),
      affiliateUrl: z.string().url().optional(),
      cta: z.object({
        text: z.string(),
        href: z.string(),
        affiliate: z.boolean().default(false),
      }),
      pros: z.array(z.string()),
      cons: z.array(z.string()),
    }),
    verdict: z.string(),
    quickVerdict: z.string(),
    finalVerdictParagraphs: z.array(z.string()).optional(),
    alternativesCards: z.array(z.object({
      name: z.string(),
      tagline: z.string(),
      rating: z.number().min(0).max(10),
      verdict: z.string().optional(),
      features: z.array(z.string()),
      pricing: z.object({
        startingPrice: z.union([z.number(), z.literal('free')]),
        period: z.enum(['month', 'year']),
        freePlan: z.boolean(),
        freeTrial: z.boolean(),
      }),
      cta: z.object({
        text: z.string(),
        href: z.string(),
        affiliate: z.boolean().default(false),
      }),
    })).optional(),
    useCases: z.object({}).passthrough(),
    pricingTable: z.array(z.object({
      feature: z.string(),
      winner: z.string().optional(),
    }).passthrough()),
    featureTable: z.array(z.object({}).passthrough()),
    g2Summary: z.object({}).passthrough().optional(),
    publishedTime: z.string().datetime(),
    modifiedTime: z.string().datetime().optional(),
    primaryKeyword: z.string().optional(),
    relatedArticles: z.array(z.string()).optional(),
    sources: z.array(z.string().url()).optional(),
    affiliateDisclosure: z.boolean().default(true),
    draft: z.boolean().default(false),
  }),
});

const alternatives = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    targetTool: z.string(),
    targetCategory: z.string(),
    topPicks: z.array(z.object({
      name: z.string(),
      tagline: z.string(),
      rating: z.number().min(0).max(10),
      reviewCount: z.number().optional(),
      verdict: z.string(),
      features: z.array(z.string()),
      pricing: z.object({
        startingPrice: z.union([z.number(), z.literal('free')]),
        period: z.enum(['month', 'year']),
        freePlan: z.boolean(),
        freeTrial: z.boolean(),
      }),
      cta: z.object({
        text: z.string(),
        href: z.string().optional(),
        affiliate: z.boolean().default(false),
      }),
      pros: z.array(z.string()),
      cons: z.array(z.string()),
    })),
    allAlternatives: z.array(z.object({
      name: z.string(),
      rating: z.number().min(0).max(10),
      bestFor: z.string(),
      price: z.string(),
      freeTrial: z.string(),
      g2: z.string().optional(),
      cta: z.object({
        text: z.string(),
        href: z.string().optional(),
        affiliate: z.boolean().default(false),
      }),
    })),
    howToChoose: z.array(z.object({
      factor: z.string(),
      guidance: z.string(),
    })),
    publishedTime: z.string().datetime(),
    modifiedTime: z.string().datetime().optional(),
    primaryKeyword: z.string().optional(),
    relatedArticles: z.array(z.string()).optional(),
    sources: z.array(z.string().url()).optional(),
    affiliateDisclosure: z.boolean().default(true),
    draft: z.boolean().default(false),
  }),
});

const guides = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    category: z.string(),
    content: z.string(),
    publishedTime: z.string().datetime(),
    modifiedTime: z.string().datetime().optional(),
    author: z.string(),
    readingTime: z.string(),
    primaryKeyword: z.string().optional(),
    relatedArticles: z.array(z.string()).optional(),
    sources: z.array(z.string().url()).optional(),
    draft: z.boolean().default(false),
  }),
});

const categories = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    icon: z.string(),
    topPicks: z.array(z.object({}).passthrough()),
    allTools: z.array(z.object({}).passthrough()),
    methodology: z.array(z.string()),
    faqs: z.array(z.object({
      q: z.string(),
      a: z.string(),
    })),
    publishedTime: z.string().datetime(),
    modifiedTime: z.string().datetime().optional(),
    draft: z.boolean().default(false),
  }),
});

export const collections = { reviews, comparisons, alternatives, guides, categories };