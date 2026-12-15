import { strictObject, string } from 'zod/mini';
import { pushTemplate } from '../contract';

export default pushTemplate({
  id: 'trial_last_day',
  topic: 'tips',
  title: 'Trial · Last day',
  description: 'Two days after the email, for those who have not chosen a plan.',
  props: strictObject({ name: string() }),
  preview: { name: 'Ada' },
  content: ({ name }) => ({
    title: `Last day of your trial, ${name}`,
    body: 'Choose a plan today and everything you built stays exactly as it is.',
  }),
});
