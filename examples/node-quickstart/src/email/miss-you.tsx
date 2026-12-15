import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'miss_you',
  topic: 'tips',
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'We miss you',
  props: strictObject({ name: string() }),
  subject: 'It has been a while',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Your projects are where you left them"
      heading={`We miss you, ${name}`}
      cta={{ label: 'See what’s new', href: 'https://sendwend.com/changelog' }}
    >
      <P>{`It's been a little while. Your projects are exactly where you left them.`}</P>
      <P>{`Since your last visit we shipped faster search, offline mode and a new mobile app.`}</P>
    </Email>
  ),
});
