import { and, eq, flow, not, performed, segment, trigger, workflow } from 'sendwend';
import { e, u } from './contract';
import { discord } from './discord';
import { email } from './email';
import { push } from './push';
import { slack } from './slack';

/** People who activated: created their first project. */
export const activated = segment({
  id: 'activated',
  name: 'Activated',
  condition: performed(e.activated),
});

/** People on the Pro plan, from their profile. */
export const proUsers = segment({
  id: 'pro_users',
  name: 'Pro users',
  condition: eq(u.plan, 'pro'),
});

/** Signed up, but no login for 7 days: re-engagement starts when someone enters it. */
export const inactive7d = segment({
  id: 'inactive_7d',
  name: 'Inactive (7d)',
  // The old sign-up too: someone who just signed up has not logged in yet, and is not gone
  condition: and(
    performed(e.sign_up),
    not(performed(e.sign_up, { within: '7 days' })),
    not(performed(e.login, { within: '7 days' }))
  ),
});

/** Bought something in the last 30 days. */
export const purchasers = segment({
  id: 'purchasers',
  name: 'Purchased (30d)',
  condition: performed(e.purchased, { within: '30 days' }),
});

/** Welcome a new user, then nudge them if they have not activated within a few days. */
export const welcome = workflow({
  id: 'welcome',
  name: 'Welcome',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.sign_up),
  goal: performed(e.activated),
})
  .email(email.welcome, { name: u.name, locale: u.locale })
  .discord(discord.newMember)
  .delay('3 days')
  .email(email.nudge, { name: u.name });

/**
 * Bring an abandoned checkout back. An hour after it starts, Pro users get one reminder of their
 * upgrade; everyone else a cart reminder, then a push and a last call within the day. A purchase is the goal: it
 * ends the journey wherever it is and counts as a conversion.
 */
export const checkoutRecovery = workflow({
  id: 'checkout_recovery',
  name: 'Checkout Recovery',
  description: 'One hour after an abandoned checkout: a reminder, then a last call a day later.',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.checkout_started),
  goal: performed(e.purchased),
})
  .delay('1 hour')
  .branch(
    'plan_split',
    [proUsers, flow((w) => w.email(email.proReminder, { name: u.name }))],
    flow((w) =>
      w
        .email(email.cartReminder, { name: u.name })
        .delay('20 hours')
        .push(push.cartExpiring, { name: u.name })
        .delay('4 hours')
        .email(email.lastChance, { name: u.name })
    )
  );

/** Came back: logged in within the last 3 days. */
const cameBack = performed(e.login, { within: '3 days' });

/**
 * Re-engage someone who went quiet: a "we miss you" as they turn inactive, a few days to come
 * back, and a last check-in only for those who did not.
 */
export const reengagement = workflow({
  id: 'reengagement',
  name: 'Re-engagement',
  description: 'Starts when someone has not logged in for 7 days; stops as soon as they return.',
  reentry: { mode: 'never' },
  trigger: trigger.enters(inactive7d),
})
  .email(email.missYou, { name: u.name })
  .waitUntil(cameBack, { timeout: '3 days', onTimeout: 'continue' })
  .branch([cameBack, (w) => w.exit('came_back')])
  .email(email.stillThere, { name: u.name });

/**
 * A trial ends after 14 days: tell the team it began, then remind three days before and again on
 * the last day, unless they already bought.
 */
export const trialEnding = workflow({
  id: 'trial_ending',
  name: 'Trial Ending',
  description:
    'Tells the team a trial began; reminds three days before it ends, and on the last day.',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.trial_started),
  goal: performed(e.purchased),
})
  .slack(slack.trialStarted, { name: u.name })
  .delay('11 days')
  .email(email.trialEnding, { name: u.name })
  .delay('2 days')
  .push(push.trialLastDay, { name: u.name });

const cancelled = trigger.event(e.subscription_cancelled);

/**
 * Win back a cancelled subscription: the team hears why at once, the customer gets an offer a week
 * later and a last reminder of it. Buying again is the goal.
 */
export const winback = workflow({
  id: 'winback',
  name: 'Winback',
  description: 'Tells the team why someone left; a week later, an offer to come back.',
  reentry: { mode: 'never' },
  trigger: cancelled,
  goal: performed(e.purchased),
})
  .slack(slack.customerCancelled, { name: u.name, reason: cancelled.payload.reason })
  .delay('7 days')
  .email(email.winbackOffer, { name: u.name })
  .delay('5 days')
  .push(push.offerEnding, { name: u.name });

/** Celebrate a purchase with the community, then ask how it is going once they have had a couple of days with it. */
export const postPurchase = workflow({
  id: 'post_purchase',
  name: 'Post-purchase Review',
  description: 'Two days after a purchase, a short request for feedback.',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.purchased),
})
  .discord(discord.newCustomer)
  .delay('2 days')
  .email(email.reviewRequest, { name: u.name });
