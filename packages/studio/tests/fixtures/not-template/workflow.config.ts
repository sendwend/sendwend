import { defineConfig } from 'sendwend';
import { push } from './registry';

export default defineConfig({
  workflows: [],
  templates: { push: push as never },
});
