import { defineConfig } from 'sendwend';

export default defineConfig({ workflows: [], push: { web: { subject: 'mailto:ops@acme.test' } } });
