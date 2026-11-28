import { createElement } from 'react';
import { defineConfig, emailTemplate } from 'sendwend';
import * as z from 'zod/mini';

/** The registry exists only inside the config: the studio cannot import it without the config. */
export default defineConfig({
  workflows: [],
  templates: {
    email: {
      welcome: emailTemplate({
        id: 'welcome',
        transactional: true,
        from: 'hello@acme.test',
        title: 'Welcome',
        props: z.strictObject({}),
        subject: 'Welcome',
        preview: {},
        component: () => createElement('p', null, 'Welcome'),
      }),
    },
  },
});
