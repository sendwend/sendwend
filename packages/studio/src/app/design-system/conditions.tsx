import type { ConditionIR } from 'sendwend';
import { ConditionLine, ConditionRules } from '../../components/condition';

type Property = Extract<ConditionIR, { type: 'property' }>;
type Performed = Extract<ConditionIR, { type: 'performed' }>;

const property = (
  path: string,
  op: Property['op'],
  ...values: NonNullable<Property['values']>
): ConditionIR => ({
  type: 'property',
  path,
  op,
  ...(values.length === 0 ? {} : values.length === 1 ? { value: values[0] } : { values }),
});
const performed = (event: string, more: Partial<Performed> = {}): ConditionIR => ({
  type: 'performed',
  event,
  ...more,
});
const days = (count: number) => ({ value: `${count} days`, ms: count * 86_400_000 });
const all = (...conditions: ConditionIR[]): ConditionIR => ({ type: 'and', conditions });
const any = (...conditions: ConditionIR[]): ConditionIR => ({ type: 'or', conditions });
const not = (condition: ConditionIR): ConditionIR => ({ type: 'not', condition });
const inSegment = (segment: string): ConditionIR => ({ type: 'segment', segment });
const amount: ConditionIR = { type: 'payload', path: 'amount', op: 'gte', value: 50 };
const currency: ConditionIR = {
  type: 'payload',
  path: 'currency',
  op: 'in_array',
  values: ['USD', 'EUR'],
};

/** What segments are mostly made of, then every way conditions combine. */
const SAMPLES: { description?: string; condition: ConditionIR }[] = [
  {
    description: 'People with a subscription that is active, or past due while payment is retried.',
    condition: property('subscription_status', 'in_array', 'ACTIVE', 'PAST_DUE'),
  },
  {
    description: 'An active subscription on a yearly plan.',
    condition: all(
      property('subscription_billing_period', 'eq', 'YEARLY'),
      inSegment('active_subscribers')
    ),
  },
  {
    description: 'Cancelled auto-renew but the subscription period has not ended yet.',
    condition: all(
      property('subscription_status', 'eq', 'ACTIVE'),
      property('auto_renew_enabled', 'eq', false)
    ),
  },
  {
    description: 'Started checkout but never paid.',
    condition: all(performed('begin_checkout'), property('last_purchase_at', 'not_exists')),
  },
  {
    description: 'Has not viewed a page in the last 30 days.',
    condition: not(performed('page_view', { within: days(30) })),
  },
  {
    description: 'Bought twice in a month, for 50 or more each time.',
    condition: performed('purchase', { count: 2, within: days(30), where: amount }),
  },
  {
    description: 'Any one of three.',
    condition: any(
      property('company_size', 'gte', 200),
      property('email', 'contains', '@acme.io'),
      inSegment('enterprise_trials')
    ),
  },
  {
    description:
      'A group inside a group: paying, engaged one way or the other, not seen this week.',
    condition: all(
      inSegment('active_subscribers'),
      any(
        performed('purchase', { within: days(30), where: all(amount, currency) }),
        all(performed('doc_created', { count: 5 }), performed('teammate_invited'))
      ),
      not(performed('login', { within: days(7) }))
    ),
  },
  {
    description: 'Neither of two, and reachable.',
    condition: all(
      { type: 'reachable', channel: 'push' },
      not(any(inSegment('employees'), property('email', 'contains', '@test.')))
    ),
  },
  {
    condition: property('trial_ends_at', 'between', '2026-12-01', '2026-12-31'),
  },
  {
    description: 'Any of three, the first of them a group.',
    condition: any(
      all(inSegment('active_subscribers'), not(inSegment('cancelling'))),
      property('subscription_status', 'eq', 'past_due'),
      property('subscription_status', 'eq', 'incomplete')
    ),
  },
];

const NAMES: Record<string, string> = {
  active_subscribers: 'Active subscribers',
  enterprise_trials: 'Enterprise trials',
  cancelling: 'Cancelling - Win-back Window',
};
const segmentName = (id: string) => NAMES[id] ?? id;

const CARD = 'min-w-0 rounded-2xl border border-transparent bg-card ring-1 ring-edge';

export function Conditions() {
  return (
    <div className="space-y-10">
      <section>
        <h2 className="mb-3 text-xs font-medium text-secondary uppercase">Rules</h2>
        <div className="grid items-start gap-3 md:grid-cols-2">
          {SAMPLES.map(({ description, condition }, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a fixed list
            <div key={index} className={`${CARD} px-5 py-4`}>
              {description !== undefined && <p className="mb-2 text-sm">{description}</p>}
              <ConditionRules condition={condition} segmentName={segmentName} />
            </div>
          ))}
        </div>
      </section>
      <section>
        <h2 className="mb-3 text-xs font-medium text-secondary uppercase">Line</h2>
        <ul className={`${CARD} divide-y`}>
          {SAMPLES.map(({ condition }, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a fixed list
            <li key={index} className="px-5 py-3 text-xs leading-5">
              <ConditionLine condition={condition} segmentName={segmentName} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
