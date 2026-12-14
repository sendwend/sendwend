import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'trial_ending',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Trial ending',
  props: strictObject({ name: string() }),
  subject: 'Your trial ends in 3 days',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Three days left on your trial"
      heading="Your trial ends in 3 days"
      cta={{ label: 'Choose a plan', href: 'https://sendwend.com/billing' }}
    >
      <P>{`Hi ${name}, your Sendwend trial ends in three days.`}</P>
      <P>{`Pick a plan now to keep every project, doc and integration you've built. No interruption, nothing to set up again.`}</P>
    </Email>
  ),
});
