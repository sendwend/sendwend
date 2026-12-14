import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'nudge',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Nudge',
  props: strictObject({ name: string() }),
  subject: 'Need a hand getting started?',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Most teams start from a template"
      heading="Need a hand getting started?"
      cta={{ label: 'Browse templates', href: 'https://sendwend.com/templates' }}
    >
      <P>{`Hi ${name}, most teams don't start from a blank page. Pick a template, change what you need, and you're running.`}</P>
    </Email>
  ),
});
