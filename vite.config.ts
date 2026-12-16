import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { chunkSizeWarningLimit: 1000 }, // three.js is most of the bundle
  server: {
    // the slicer server (npm run server)
    proxy: { '/api': { target: 'http://127.0.0.1:8787', timeout: 0, proxyTimeout: 0 } },
  },
});
