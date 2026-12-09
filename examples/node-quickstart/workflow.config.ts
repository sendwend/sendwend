import { defineConfig } from 'sendwend';
import { contract } from './src/contract';
import { templates } from './src/templates';
import { welcome } from './src/workflows';

export default defineConfig({
  title: 'Workflow Studio · Node quickstart',
  contract,
  workflows: [welcome],
  templates,
  email: { unsubscribeUrl: 'https://acme.test/unsubscribe' },
  // One day of journey time takes 10 seconds locally: the 3-day delay passes in 30 seconds
  runtime: { development: { timeScale: 8640, logMessages: true } },
});
