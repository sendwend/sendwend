import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'cart_reminder',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Cart reminder',
  props: strictObject({ name: string() }),
  subject: 'You left something in your cart',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Your cart is saved"
      heading="You left something behind"
      cta={{ label: 'Return to checkout', href: 'https://sendwend.com/checkout' }}
    >
      <P>{`Hi ${name}, your cart is saved exactly as you left it.`}</P>
      <P>{`Pick up where you left off whenever you're ready. Nothing is charged until you confirm.`}</P>
    </Email>
  ),
});
