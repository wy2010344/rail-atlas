import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // Relative asset/data URLs so the built site works both locally and under
  // a GitHub Pages project path (https://<user>.github.io/<repo>/).
  base: './',
  plugins: [
    react(),
    VitePWA({
      // Standard PWA plumbing: Workbox precaches the hashed app shell and
      // injects the manifest into our own typed service worker.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: null, // registration is controlled in src/main.tsx
      registerType: 'autoUpdate',
      manifest: false, // public/manifest.webmanifest is authored by hand
      includeAssets: ['icons/*.png', 'manifest.webmanifest'],
      injectManifest: {
        // Data files (23MB shapes / 3MB trips) are deliberately NOT precached;
        // they use stale-while-revalidate at runtime instead.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
  build: {
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // maplibre-gl is intentionally left in the lazy MapView chunk so it
          // is never modulepreloaded by the entry HTML.
          if (id.includes('node_modules/react-dom/') || id.includes('node_modules/react/')) return 'react';
        },
      },
    },
  },
});
