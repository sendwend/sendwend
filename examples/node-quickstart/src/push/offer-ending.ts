import { strictObject, string } from 'zod/mini';
import { pushTemplate } from '../contract';

export default pushTemplate({
  id: 'offer_ending',
  topic: 'tips',
  title: 'Winback · Offer ending',
  description: 'The winback offer once more, before it ends.',
  props: strictObject({ name: string() }),
  preview: { name: 'Ada' },
  content: ({ name }) => ({
    title: '30% off ends tomorrow',
    body: `${name}, your projects are waiting. Come back now and the discount is applied for you.`,
  }),
});
