// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://immortals-robotics.github.io',
  integrations: [sitemap()],
  // Pages that were merged into others; keeps old links working.
  redirects: {
    '/about': '/team/',
    '/achievements': '/results/',
    '/publications': '/robots/#papers',
  },
});
