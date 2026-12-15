import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'pro_reminder',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Pro reminder',
  props: strictObject({ name: string() }),
  subject: 'Your Pro checkout is waiting',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Your Pro upgrade is one click away"
      heading="Your Pro checkout is waiting"
      cta={{ label: 'Finish upgrading', href: 'https://sendwend.com/checkout' }}
    >
      <P>{`Hi ${name}, your upgrade to Pro is ready to go, with everything you've already set up.`}</P>
      <P>{`Unlimited projects, version history and priority support, from the moment you confirm.`}</P>
    </Email>
  ),
});
