import { discordTemplate } from 'sendwend';
import { strictObject } from 'zod/mini';

/** The community server's webhook. Its channel is public, so no template here names anyone. */
const webhook = (env: { WEBHOOK_DISCORD_COMMUNITY?: string }) => env.WEBHOOK_DISCORD_COMMUNITY;

const newMember = discordTemplate({
  id: 'community_new_member',
  title: 'Community · New member',
  description: 'Posted with the welcome email.',
  props: strictObject({}),
  preview: {},
  webhook,
  content: () => ({ content: 'Someone new just signed up 👋 Say hi in **#introductions**.' }),
});

const newCustomer = discordTemplate({
  id: 'community_new_customer',
  title: 'Community · New customer',
  description: 'A small celebration for every purchase.',
  props: strictObject({}),
  preview: {},
  webhook,
  content: () => ({
    embeds: [
      {
        title: 'Another team is building on Sendwend 🎉',
        url: 'https://sendwend.com',
        description: 'Share what you are working on in **#show-and-tell**.',
        color: 0xa3e635,
      },
    ],
  }),
});

export const discord = { newMember, newCustomer };
