import type { Props, TemplateChannel } from '../../utils/template-content';
import type { LocalPush } from '../../utils/test-push';
import { EmailTest } from './email';
import { PushTest } from './push';
import { WebhookTest } from './webhook';

export interface TestSendButtonProps {
  channel: TemplateChannel;
  /** The template's key, as the templates page has it. */
  templateKey: string;
  /** The props the preview shows: the editor's, or absent for the template's own `preview`. */
  props: Props | undefined;
  /** The preview shows no render of these props (invalid JSON, a refused prop): nothing to send. */
  blocked?: boolean;
  /** A push as the preview shows it, for a browser that no push service reaches. */
  push?: LocalPush | undefined;
  /** The button's words in place of "Send test" (a test run says where it really goes). */
  label?: string | undefined;
  /** In a row of a test run's steps: smaller, its form opening in the row rather than over it. */
  inline?: boolean;
}

/**
 * "Send test" at the top right of a template, the way react-email's preview has it: a popover that
 * says where the copy goes and sends the preview's current props there (in a test run's step, the
 * same form opens in place of the button). The dev server renders the
 * template itself and sends it as the project would; the page never sees a credential.
 */
export function TestSendButton({ channel, ...props }: TestSendButtonProps) {
  switch (channel) {
    case 'email':
      return <EmailTest {...props} />;
    case 'push':
      return <PushTest {...props} />;
    case 'slack':
    case 'discord':
      return <WebhookTest channel={channel} {...props} />;
  }
}

export type TestProps = Omit<TestSendButtonProps, 'channel'>;
