import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'winback_offer',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Winback offer',
  props: strictObject({ name: string() }),
  subject: 'Come back for 30% off',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="30% off your first three months"
      heading="Come back for 30% off"
      cta={{ label: 'Claim 30% off', href: 'https://sendwend.com/billing?offer=WINBACK30' }}
    >
      <P>{`Hi ${name}, we're sorry to see you go, and we'd love to have you back.`}</P>
      <P>{`Here's 30% off your first three months if you return this month. Your old projects are waiting.`}</P>
    </Email>
  ),
});
