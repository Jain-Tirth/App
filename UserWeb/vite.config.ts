import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pwaPlugin } from './vite/pwaPlugin';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  plugins: [react(), pwaPlugin()],
  // The build's own version: sent with every API call so the server can ask an old build to update.
  define: { __APP_VERSION__: JSON.stringify(version) },
  // Logic shared with the mobile app lives in packages/core (see its README).
  resolve: { alias: { '@dhobi/core': fileURLToPath(new URL('../packages/core/src', import.meta.url)) } },
  server: {
    port: 5174,
    fs: { allow: ['..'] },
  },
});
