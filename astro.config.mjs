// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://immortals.dev',
  integrations: [sitemap({ filter: (page) => !page.endsWith('/robots/') })],
  // Pages that were merged into others; keeps old links working.
  redirects: {
    '/about': '/team/',
    '/achievements': '/results/',
    '/contact': '/#contact',
    '/gallery': '/results/',
    '/news': '/results/',
    '/news/robocup-2023': '/results/#robocup-2023',
  },
});
