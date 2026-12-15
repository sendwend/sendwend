import { defineContract, templatesFor } from 'sendwend';
import { email, looseObject, enum as oneOf, optional, strictObject, string } from 'zod/mini';
import { LOCALES } from './email/locales';

/** The events journeys react to and the profile fields they read. Your api imports this too. */
export const contract = defineContract({
  events: {
    sign_up: looseObject({ method: string() }),
    activated: looseObject({}),
    checkout_started: looseObject({ plan: string() }),
    purchased: looseObject({}),
    login: looseObject({}),
    trial_started: looseObject({}),
    subscription_cancelled: looseObject({ reason: string() }),
  },
  profile: strictObject({
    email: optional(email()),
    name: string(),
    plan: optional(string()),
    /**
     * The language to write to them in; without one, the first of LOCALES. Map the app's language to
     * one of these, or leave it out: any other is refused, and the events sent with it too.
     */
    locale: optional(oneOf(LOCALES)),
  }),
  subscriptions: { topics: ['tips'] },
});

/** The DSL's reference tables: `e.sign_up`, `u.name`. */
export const e = contract.events;
export const u = contract.user;

/** Template factories whose `topic` is typed by the contract. */
export const { emailTemplate, pushTemplate } = templatesFor(contract);
