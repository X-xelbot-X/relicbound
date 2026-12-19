import { defineConfig } from 'vite';

// Relative base so the build works from any GitHub Pages sub-path (https://user.github.io/relicbound/).
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
  server: {
    host: true,
  },
});
