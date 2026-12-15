import { slackTemplate } from 'sendwend';
import { strictObject, string } from 'zod/mini';

/** The team channel's incoming webhook: a secret, so the host's environment holds it. */
const webhook = (env: { WEBHOOK_SLACK_TEAM?: string }) => env.WEBHOOK_SLACK_TEAM;

const trialStarted = slackTemplate({
  id: 'team_trial_started',
  title: 'Team · Trial started',
  description: 'For the sales channel, the moment a trial begins.',
  props: strictObject({ name: string() }),
  preview: { name: 'Ada Lovelace' },
  webhook,
  content: ({ name }) => ({
    text: `${name} started a trial`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `🌱 *${name}* started a trial` } },
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: 'It ends in 14 days. We remind them on day 11.' }],
      },
    ],
  }),
});

const customerCancelled = slackTemplate({
  id: 'team_customer_cancelled',
  title: 'Team · Customer cancelled',
  description: 'Who left and why, while there is still time to write to them.',
  props: strictObject({ name: string(), reason: string() }),
  preview: { name: 'Ada Lovelace', reason: 'too expensive' },
  webhook,
  content: ({ name, reason }) => ({
    text: `${name} cancelled: ${reason}`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: 'Customer cancelled' } },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Customer*\n${name}` },
          { type: 'mrkdwn', text: `*Reason*\n${reason}` },
        ],
      },
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: 'The winback offer goes out in a week.' }],
      },
    ],
  }),
});

export const slack = { trialStarted, customerCancelled };
