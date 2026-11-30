import { createGetUrl } from 'fumadocs-core/source';

export const appName = 'Quicksilver';
export const siteUrl = 'https://quicksilver.visvesh.dev';
export const tagline = 'The database client that keeps up with your keyboard.';
export const description =
  'Quicksilver is a fast, native database client for PostgreSQL and SQLite: a million rows that scroll like ten, every action on a key, every change it writes shown to you before it runs, and AI agents that work through it in plain sight.';
export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';
export const docsContentRoute = '/llms.mdx/docs';

export const gitConfig = {
  user: 'visveshkhanna',
  repo: 'Quicksilver',
  branch: 'main',
  // where the pages live in the repository
  contentDir: 'apps/docs/content/docs',
};

export const githubUrl = `https://github.com/${gitConfig.user}/${gitConfig.repo}`;
export const releasesUrl = `${githubUrl}/releases`;

const getContentUrl = createGetUrl(docsContentRoute);

export function getPageMarkdownUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, 'content.md'];

  return { segments, url: getContentUrl(segments, page.locale) };
}

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, 'image.png'];

  return { segments, url: getImageUrl(segments, page.locale) };
}
