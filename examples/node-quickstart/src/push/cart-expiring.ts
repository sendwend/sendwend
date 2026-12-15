import { strictObject, string } from 'zod/mini';
import { pushTemplate } from '../contract';

export default pushTemplate({
  id: 'cart_expiring',
  topic: 'tips',
  title: 'Cart expiring',
  description: 'Four hours before the last-call email.',
  props: strictObject({ name: string() }),
  preview: { name: 'Ada' },
  content: ({ name }) => ({
    title: 'Your cart expires soon',
    body: `${name}, everything is still in it. Finish checking out to keep today's price.`,
  }),
});
