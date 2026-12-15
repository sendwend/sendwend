import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'still_there',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Still there?',
  props: strictObject({ name: string() }),
  subject: 'Should we keep your workspace?',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="One click brings you back"
      heading="Should we keep your workspace?"
      cta={{ label: 'Open my workspace', href: 'https://sendwend.com' }}
    >
      <P>{`Hi ${name}, we haven't seen you in a couple of weeks.`}</P>
      <P>{`Your workspace is still here and nothing is lost: one click brings you back to your work.`}</P>
    </Email>
  ),
});
