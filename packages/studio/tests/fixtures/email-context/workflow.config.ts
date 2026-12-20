import { createElement } from 'react';
import { defineConfig, defineContract, templatesFor } from 'sendwend';
import { useEmailContext } from 'sendwend/email-context';
import * as z from 'zod/mini';

/* A layout that reads the email being rendered, as a shared footer does. */
function Footer() {
  const { unsubscribeUrl, preferencesUrl } = useEmailContext();
  return createElement('p', null, `${unsubscribeUrl} ${preferencesUrl}`);
}

const contract = defineContract({
  events: {},
  profile: z.strictObject({}),
  subscriptions: { topics: ['tips'] },
});
const { emailTemplate } = templatesFor(contract);

export default defineConfig({
  contract,
  workflows: [],
  templates: {
    email: {
      tips: emailTemplate({
        id: 'tips',
        topic: 'tips',
        from: 'hello@acme.test',
        title: 'Tips',
        props: z.strictObject({ name: z.string() }),
        subject: 'Tips',
        preview: { name: 'Ada' },
        component: ({ name }: { name: string }) =>
          createElement('div', null, `Hi ${name}`, createElement(Footer)),
      }),
    },
  },
  email: {
    unsubscribeUrl: 'https://acme.test/unsubscribe',
    preferencesUrl: 'https://acme.test/preferences',
  },
});
