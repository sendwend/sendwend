import { Html, Text } from '@react-email/components';
import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';

export default emailTemplate({
  id: 'nudge',
  topic: 'tips',
  from: { email: 'hello@acme.test', name: 'Acme' },
  title: 'Nudge',
  props: strictObject({ name: string() }),
  subject: 'Need a hand getting started?',
  preview: { name: 'Ada' },
  component: ({ name }) => (
    <Html>
      <Text>{name}, most teams start from a template. Pick one and change what you need.</Text>
    </Html>
  ),
});
