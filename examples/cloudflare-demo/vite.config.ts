import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

// `cf dev` and `cf build` run Vite with the Cloudflare plugin, which reads `cloudflare.config.ts`.
// Port 8787 keeps the URLs in the docs working.
export default defineConfig({ plugins: [cloudflare()], server: { port: 8787 } });
