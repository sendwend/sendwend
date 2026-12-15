import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'last_chance',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Last chance',
  props: strictObject({ name: string() }),
  subject: 'Your cart expires tomorrow',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Carts are held for two days"
      heading="Your cart expires tomorrow"
      cta={{ label: 'Complete your order', href: 'https://sendwend.com/checkout' }}
    >
      <P>{`Hi ${name}, we hold carts for two days so the prices you saw stay put.`}</P>
      <P>{`After tomorrow it starts over; finish now to keep everything as it is.`}</P>
    </Email>
  ),
});
