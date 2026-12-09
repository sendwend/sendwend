import { performed, trigger, workflow } from 'sendwend';
import { e, u } from './contract';
import { email } from './email';

/** Welcome a new user, then nudge them if they have not activated within a few days. */
export const welcome = workflow({
  id: 'welcome',
  name: 'Welcome',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.sign_up),
  goal: performed(e.activated),
})
  .email(email.welcome, { name: u.name })
  .delay('3 days')
  .email(email.nudge, { name: u.name });
