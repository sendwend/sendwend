import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'review_request',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Review request',
  props: strictObject({ name: string() }),
  subject: 'How is it going so far?',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Two minutes of feedback helps a lot"
      heading="How is it going so far?"
      cta={{ label: 'Share feedback', href: 'https://sendwend.com/feedback' }}
    >
      <P>{`Hi ${name}, thanks again for your purchase.`}</P>
      <P>{`How's it going? Two minutes of feedback tells us what to build next, and we read every answer.`}</P>
    </Email>
  ),
});
