# SaaSInsights.tech

Expert SaaS tool comparisons, reviews, and buying guides. Built with Astro 4, Tailwind CSS, and TypeScript.

## 🚀 Quick Start

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview
```

## 📁 Project Structure

```
src/
├── components/          # Reusable UI components
│   ├── Header.astro     # Navigation + mega menu
│   ├── Footer.astro     # Site footer
│   ├── Hero.astro       # Hero section with search
│   ├── ToolCard.astro   # Tool display card
│   ├── ComparisonTable.astro # Sortable comparison tables
│   └── Breadcrumb.astro # Schema.org breadcrumbs
├── layouts/
│   ├── BaseLayout.astro     # Base HTML + SEO meta
│   └── ArticleLayout.astro  # Review article template
├── pages/
│   ├── index.astro              # Homepage
│   ├── categories/
│   │   ├── index.astro          # Category index
│   │   └── [slug].astro         # Category hub (CRM, PM, etc.)
│   ├── comparisons/
│   │   ├── index.astro          # All comparisons
│   │   └── [slug].astro         # Head-to-head comparison
│   ├── reviews/
│   │   ├── index.astro          # All reviews
│   │   └── [slug].astro         # Deep review article
│   ├── alternatives/
│   │   ├── index.astro          # All alternative guides
│   │   └── [slug].astro         # Alternatives to X
│   └── guides/
│       └── index.astro          # Buying guides
├── styles/
│   └── global.css         # Design system + components
└── utils/
    └── index.ts           # Helpers, config, types
```

## 🎨 Design System

Defined in `tailwind.config.mjs` and `src/styles/global.css`:

- **Colors**: Brand blue, editorial red, neutral grays, semantic colors
- **Typography**: Inter Tight (display), Inter (body), Source Serif 4 (editorial), JetBrains Mono (code)
- **Spacing**: 4px base unit, fluid clamp-based type scale
- **Components**: Buttons (4 variants), cards, badges, score badges, tables, forms

## 🔧 Key Features

- **Static-first** with Astro for optimal SEO and performance
- **Dynamic routes** for categories, comparisons, reviews, alternatives
- **Schema.org markup** (Article, Review, Product, FAQPage, BreadcrumbList, ItemList)
- **Open Graph + Twitter Cards** on every page
- **Accessible** (WCAG 2.1 AA): focus states, skip links, semantic HTML, reduced motion
- **Responsive** mobile-first breakpoints (640/768/1024/1280/1440)
- **Affiliate-ready** with sponsored link markup and disclosure

## 📦 Deployment

### Vercel (Recommended)
```bash
# Push to GitHub, then import at vercel.com/new
# Framework: Astro (auto-detected)
# Build: npm run build | Output: dist
# Add domain: saasinsights.tech
```

### Other Platforms
- **Netlify**: `npm run build` → `dist`
- **Cloudflare Pages**: `npm run build` → `dist`
- **Static hosting**: Upload `dist/` folder

## 🗂 Content Strategy

Current structure uses mock data in page files. For production, migrate to:

1. **Contentlayer + MDX** (recommended)
   - `src/content/reviews/`, `src/content/comparisons/`, etc.
   - Type-safe, fast builds, Git-based CMS

2. **Headless CMS** (Sanity, Contentful, Strapi)
   - Visual editing, collaboration, preview

## 📝 Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start dev server at localhost:4321 |
| `npm run build` | Production build to `dist/` |
| `npm run preview` | Preview production build locally |
| `npm run lint` | ESLint check |
| `npm run format` | Prettier format |

## 🔗 Domain Setup

1. Register `saasinsights.tech` (Namecheap, Cloudflare, Porkbun)
2. Add domain in Vercel project settings
3. Configure DNS:
   - Type: `CNAME`, Name: `@`, Value: `cname.vercel-dns.com`
   - Type: `CNAME`, Name: `www`, Value: `cname.vercel-dns.com`
4. Vercel provisions SSL automatically

## 📊 SEO Checklist

- [ ] Submit `sitemap-index.xml` to Google Search Console
- [ ] Submit `sitemap-index.xml` to Bing Webmaster Tools
- [ ] Verify domain in GSC (DNS TXT record)
- [ ] Request indexing for homepage and key pages
- [ ] Set up Google Analytics 4 / Plausible
- [ ] Monitor Core Web Vitals in Vercel Analytics

## 🤝 Contributing

1. Fork the repo
2. Create feature branch (`git checkout -b feature/amazing-feature`)
3. Commit changes (`git commit -m 'Add amazing feature'`)
4. Push to branch (`git push origin feature/amazing-feature`)
5. Open Pull Request

## 📄 License

MIT License - feel free to use for your own projects.

## 🙋 Support

- Issues: GitHub Issues
- Email: hello@saasinsights.tech
- X: [@SaaSInsights_](https://x.com/SaaSInsights_)
- LinkedIn: [SaaSInsights](https://www.linkedin.com/company/saasinsights/)
- GitHub: [rsingh077/saasinsights-tech](https://github.com/rsingh077/saasinsights-tech)