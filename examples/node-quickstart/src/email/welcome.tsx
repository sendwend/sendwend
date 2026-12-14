import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';

export default emailTemplate({
  id: 'welcome',
  transactional: true,
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Welcome',
  props: strictObject({ name: string() }),
  subject: 'Welcome aboard',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Email
      preview="Welcome to Sendwend"
      heading={`Welcome aboard, ${name}`}
      cta={{ label: 'Write your first workflow', href: 'https://sendwend.com/projects/new' }}
    >
      <P>{`You're in. Sendwend runs your customer journeys from code: one workflow file, every email, push and chat message it sends.`}</P>
      <P>{`Start with your first workflow: it takes about a minute, and the Studio shows it as a canvas the moment you save.`}</P>
    </Email>
  ),
});
