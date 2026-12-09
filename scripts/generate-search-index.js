// This script generates a search index from content collections
// Run with: node scripts/generate-search-index.js

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONTENT_DIR = path.join(__dirname, '..', 'src', 'content');
const OUTPUT_FILE = path.join(__dirname, '..', 'public', 'search-index.json');

function slugify(text) {
  return text.toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '');
}

function extractFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const yaml = match[1];
  const data = {};
  const lines = yaml.split('\n');
  let currentKey = null;
  let currentArray = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('- ')) {
      if (currentArray) {
        currentArray.push(trimmed.substring(2).trim().replace(/^['"]|['"]$/g, ''));
      }
      continue;
    }

    const colonIndex = trimmed.indexOf(':');
    if (colonIndex > 0) {
      const key = trimmed.substring(0, colonIndex).trim();
      let value = trimmed.substring(colonIndex + 1).trim();

      // Handle arrays
      if (value.startsWith('[')) {
        try {
          value = JSON.parse(value);
        } catch {
          value = value.replace(/[\[\]'"]/g, '').split(',').map(v => v.trim());
        }
      } else if (value.startsWith('{')) {
        try {
          value = JSON.parse(value);
        } catch {}
      } else {
        value = value.replace(/^['"]|['"]$/g, '');
      }

      if (Array.isArray(value)) {
        currentKey = key;
        currentArray = value;
      } else {
        currentArray = null;
        data[key] = value;
      }
    }
  }

  return data;
}

async function generateSearchIndex() {
  const index = [];

  // Process reviews
  const reviewsDir = path.join(CONTENT_DIR, 'reviews');
  if (fs.existsSync(reviewsDir)) {
    const files = fs.readdirSync(reviewsDir).filter(f => f.endsWith('.md') || f.endsWith('.mdx'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(reviewsDir, file), 'utf-8');
      const fm = extractFrontmatter(content);
      if (fm && !fm.draft) {
        index.push({
          type: 'review',
          title: fm.title,
          description: fm.description,
          category: fm.category?.name || fm.category,
          score: fm.score,
          url: `/reviews/${file.replace(/\.mdx?$/, '')}`,
          tags: fm.tags || [],
        });
      }
    }
  }

  // Process comparisons
  const comparisonsDir = path.join(CONTENT_DIR, 'comparisons');
  if (fs.existsSync(comparisonsDir)) {
    const files = fs.readdirSync(comparisonsDir).filter(f => f.endsWith('.md') || f.endsWith('.mdx'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(comparisonsDir, file), 'utf-8');
      const fm = extractFrontmatter(content);
      if (fm && !fm.draft) {
        index.push({
          type: 'comparison',
          title: fm.title,
          description: fm.description,
          category: fm.category,
          url: `/comparisons/${file.replace(/\.mdx?$/, '')}`,
          tags: fm.tags || [],
        });
      }
    }
  }

  // Process alternatives
  const alternativesDir = path.join(CONTENT_DIR, 'alternatives');
  if (fs.existsSync(alternativesDir)) {
    const files = fs.readdirSync(alternativesDir).filter(f => f.endsWith('.md') || f.endsWith('.mdx'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(alternativesDir, file), 'utf-8');
      const fm = extractFrontmatter(content);
      if (fm && !fm.draft) {
        index.push({
          type: 'alternative',
          title: fm.title,
          description: fm.description,
          category: fm.targetCategory,
          url: `/alternatives/${file.replace(/\.mdx?$/, '')}`,
          tags: fm.tags || [],
        });
      }
    }
  }

  // Process guides
  const guidesDir = path.join(CONTENT_DIR, 'guides');
  if (fs.existsSync(guidesDir)) {
    const files = fs.readdirSync(guidesDir).filter(f => f.endsWith('.md') || f.endsWith('.mdx'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(guidesDir, file), 'utf-8');
      const fm = extractFrontmatter(content);
      if (fm && !fm.draft) {
        index.push({
          type: 'guide',
          title: fm.title,
          description: fm.description,
          category: fm.category,
          url: `/guides/${file.replace(/\.mdx?$/, '')}`,
          tags: fm.tags || [],
        });
      }
    }
  }

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(index, null, 2));
  console.log(`Generated search index with ${index.length} items`);
  console.log(`Output: ${OUTPUT_FILE}`);
}

generateSearchIndex().catch(console.error);