import { semanticHash } from '../hash';
import {
  type GoalIR,
  IR_VERSION,
  type MetaIR,
  type NodeIR,
  type ReentryIR,
  type SourceLocIR,
  type WorkflowIR,
  WorkflowIR as WorkflowIRSchema,
} from '../ir';
import { captureLoc } from '../provenance';
import type { Duration } from './base';
import { type Condition, condIR, positiveDurationIR } from './condition';
import { type FlowBuilder, FlowBuilderImpl } from './flow';
import { type TriggerInternal, type TriggerRef, broadcastTrigger } from './trigger';

/**
 * The workflow — a named flow chain plus its configuration (options =
 * configuration, the chain = steps), and the compiler back half: `toIR()`
 * deep-clones the collected nodes, assigns structural-path ids, computes the
 * contentHash (metadata stripped, see hash.ts) and self-checks the result
 * against the authoritative IR schema.
 */

/** Full conversion-goal configuration (customer.io's Goal & Exit semantics). */
export interface GoalOptions {
  condition: Condition;
  /** Attribution window: how long after entry a match still counts as a conversion. Unbounded by default. */
  within?: Duration;
  /** Exit on conversion. Defaults to true — this is what absorbs all those True→Exit arms in a UI canvas. */
  exitOnMatch?: boolean;
}

/**
 * Re-entry policy: whether a user who already entered this workflow may enter it again (README
 * "Re-entry"). Required, with no default, and written one way only — an object naming its `mode`:
 *
 * - `{ mode: 'never' }` — a user enters once (onboarding).
 * - `{ mode: 'after_exit' }` — again, but only once their previous instance of this workflow has
 *   ended (completed, converted, exited or failed): at most one runs per user at a time.
 * - `{ mode: 'concurrent' }` — again even while a previous instance still runs.
 *
 * `cooldown` (positive) is the least time from the user's previous entry — not its exit — to the
 * next one; with `after_exit` both conditions must hold. `never` takes no cooldown. A
 * segment-triggered workflow re-enters a user only when they qualify afresh (left the segment and
 * matched again), never on every evaluation while they stay a member.
 *
 *   workflow({ id: 'checkout_recovery', trigger, reentry: { mode: 'after_exit', cooldown: '7 days' } })
 */
export type Reentry =
  | { mode: 'never' }
  | { mode: 'after_exit'; cooldown?: Duration }
  | { mode: 'concurrent'; cooldown?: Duration };

/**
 * Validate and compile the policy. The types already refuse a bad one; this is for a caller
 * without them (plain JS, a value cast through `any`), so the message names what is allowed.
 */
function reentryIR(value: unknown): ReentryIR {
  if (typeof value !== 'object' || value === null) {
    throw new Error(
      "workflow(): `reentry` is required — { mode: 'never' }, { mode: 'after_exit' } or { mode: 'concurrent' }"
    );
  }
  const { mode, cooldown, ...extra } = value as { mode?: unknown; cooldown?: unknown };
  if (mode !== 'never' && mode !== 'after_exit' && mode !== 'concurrent') {
    throw new Error(
      `workflow(): reentry.mode must be 'never', 'after_exit' or 'concurrent', got ${JSON.stringify(mode)}`
    );
  }
  const unknownKeys = Object.keys(extra);
  if (unknownKeys.length > 0) {
    throw new Error(
      `workflow(): reentry takes only \`mode\` and \`cooldown\`, got '${unknownKeys.join("', '")}'`
    );
  }
  if (mode === 'never') {
    if (cooldown !== undefined) {
      throw new Error(
        "workflow(): reentry { mode: 'never' } takes no cooldown — a user enters once"
      );
    }
    return { mode };
  }
  if (cooldown === undefined) return { mode };
  if (typeof cooldown !== 'string') {
    throw new TypeError(
      `workflow(): reentry.cooldown must be a duration such as '7 days', got ${JSON.stringify(cooldown)}`
    );
  }
  return { mode, cooldown: positiveDurationIR(cooldown as Duration, 'reentry.cooldown') };
}

/** `workflow({ status })`: whether a deployed workflow takes new entries. */
export type WorkflowStatus = 'draft' | 'running' | 'stopped' | 'archived';

export interface WorkflowDefinition {
  /**
   * Wire identity — engine instances, the entry ledger and stats keys are all
   * built on it (`WorkflowIR.id`), so it is not something to rename for
   * readability; `name` is.
   */
  id: string;

  /** Trigger: a trigger.xxx() asset. TODO: multiple triggers. */
  trigger: TriggerRef;

  /**
   * Re-entry policy, required: whether a user may enter again after their first entry
   * (`Reentry`). There is no default, so a recurring workflow cannot silently enter users once.
   */
  reentry: Reentry;

  /**
   * Conversion goal: feeds reporting (conversion rate / attribution) and by
   * default exits on match. Checked before each node runs. Pass a condition
   * for the shorthand, or GoalOptions for the full form.
   */
  goal?: Condition | GoalOptions;

  /** Plain exit condition: leaving without counting as a conversion (unsubscribed, no longer eligible). Coexists with goal. */
  exitWhen?: Condition;

  /**
   * Whether new users enter it, `'running'` by default. `'draft'` is one not live yet: the Studio
   * shows its graph and previews, and a deploy carries it without a trigger, so nobody enters.
   * `'stopped'` deploys it without its trigger too: nobody new enters, and the journeys already
   * in it run on to their end, on the version they entered on. Set it back (or remove it) and
   * deploy to start it again; nobody who qualified while it was stopped enters then.
   * `'archived'` retires it for good: stopped like `'stopped'`, and kept in the code for its
   * history, which the Studio lists only when asked.
   */
  status?: WorkflowStatus;

  /*
   * Everything below is human-facing metadata: it lands in IR's `meta` field
   * and is **excluded from contentHash**. Editing it neither invalidates the
   * version in-flight users are pinned to nor shows up as a change in plan.
   */

  /** Human label: what the studio shows instead of the id. */
  name?: string;

  /** One line on what this flow does (UI lists, plan output). */
  description?: string;
}

export interface WorkflowBuilder extends FlowBuilder {
  toIR(): WorkflowIR;
}

/**
 * Assign node ids from the structural path (rules in ir.ts's header). Written
 * in place into the tree toIR deep-cloned, never into the builder's own nodes.
 */
function assignIds(nodes: NodeIR[], prefix: string): void {
  nodes.forEach((node, i) => {
    const id = prefix === '' ? String(i) : `${prefix}.${i}`;
    node.id = id;
    switch (node.type) {
      case 'branch':
        node.cases.forEach((c, ci) => assignIds(c.flow, `${id}.c${ci}`));
        if (node.otherwise) assignIds(node.otherwise, `${id}.o`);
        break;
      case 'cohort':
        node.arms.forEach((arm) => assignIds(arm.flow, `${id}.${arm.name}`));
        break;
      case 'wait_until':
        if (Array.isArray(node.onTimeout)) assignIds(node.onTimeout, `${id}.t`);
        break;
      default:
        break;
    }
  });
}

/**
 * Ids are derived, never authored, so a duplicate is always a compiler bug —
 * and a silent one: assignIds writes in place, so the second write simply wins
 * and two nodes ship as one. What that costs is concrete, because an id is the
 * durable step name (`step.do('{id}:send')`), the message idempotency key
 * (`{instanceId}:{id}`) and the cohort bucket seed: the twins share a
 * checkpoint, and the second send is suppressed as a duplicate of the first.
 * Cheap to check once at the end of the compile, so it is checked.
 */
function assertUniqueIds(nodes: readonly NodeIR[], seen = new Set<string>()): void {
  for (const node of nodes) {
    if (seen.has(node.id)) {
      throw new Error(
        `toIR(): node id '${node.id}' is used twice — ids are durable step names and message idempotency keys, so they must be unique`
      );
    }
    seen.add(node.id);
    switch (node.type) {
      case 'branch':
        for (const branchCase of node.cases) assertUniqueIds(branchCase.flow, seen);
        if (node.otherwise) assertUniqueIds(node.otherwise, seen);
        break;
      case 'cohort':
        for (const arm of node.arms) assertUniqueIds(arm.flow, seen);
        break;
      case 'wait_until':
        if (Array.isArray(node.onTimeout)) assertUniqueIds(node.onTimeout, seen);
        break;
      default:
        break;
    }
  }
}

class WorkflowBuilderImpl extends FlowBuilderImpl implements WorkflowBuilder {
  constructor(
    private readonly options: WorkflowDefinition,
    /** Callsite of the workflow() call (provenance; lands in meta.loc). */
    private readonly loc: SourceLocIR | undefined
  ) {
    super();
  }

  private goalIR(): GoalIR | undefined {
    const goal = this.options.goal;
    if (goal === undefined) return undefined;
    if ('__condition' in goal) {
      return { condition: condIR(goal), exitOnMatch: true };
    }
    return {
      condition: condIR(goal.condition),
      ...(goal.within !== undefined
        ? { within: positiveDurationIR(goal.within, 'goal.within') }
        : {}),
      exitOnMatch: goal.exitOnMatch ?? true,
    };
  }

  private metaIR(): MetaIR | undefined {
    const { name, description } = this.options;
    if (name === undefined && description === undefined && this.loc === undefined) {
      return undefined;
    }
    return {
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(this.loc !== undefined ? { loc: this.loc } : {}),
    };
  }

  private statusIR(): 'draft' | 'stopped' | 'archived' | undefined {
    // Unknown to the types, not to a caller without them (plain JS, a value cast through `any`)
    const status: unknown = this.options.status;
    if (status === undefined || status === 'running') return undefined;
    if (status === 'draft' || status === 'stopped' || status === 'archived') return status;
    throw new Error(
      `workflow(): status must be 'draft', 'running', 'stopped' or 'archived', got ${JSON.stringify(status)}`
    );
  }

  toIR(): WorkflowIR {
    const flowNodes = structuredClone(this.nodes);
    assignIds(flowNodes, '');
    assertUniqueIds(flowNodes);
    const reentry = reentryIR(this.options.reentry);
    const goal = this.goalIR();
    const meta = this.metaIR();
    const status = this.statusIR();
    const body = {
      irVersion: IR_VERSION,
      id: this.options.id,
      ...(meta !== undefined ? { meta } : {}),
      ...(status !== undefined ? { status } : {}),
      trigger: (this.options.trigger as TriggerInternal).ir,
      reentry,
      ...(goal !== undefined ? { goal } : {}),
      ...(this.options.exitWhen !== undefined ? { exitWhen: condIR(this.options.exitWhen) } : {}),
      flow: flowNodes,
    };
    // semanticHash strips meta / label / reason, so metadata edits leave contentHash alone
    // Self-check: the compiler's output must pass IR's authoritative schema
    return WorkflowIRSchema.parse({ ...body, contentHash: semanticHash(body) });
  }
}

/**
 * Workflow definition: an id, configuration (trigger / reentry / goal / exitWhen),
 * optional labels, and chained steps.
 *
 *   export const onboarding = workflow({
 *     id: 'onboarding',
 *     name: 'Onboarding',
 *     trigger: trigger.event(e.sign_up),
 *     reentry: { mode: 'never' },
 *   }).email(email.welcome);
 */
export function workflow(definition: WorkflowDefinition): WorkflowBuilder {
  return new WorkflowBuilderImpl(definition, captureLoc(workflow));
}

/**
 * A broadcast: a send to everyone its `audience` holds for, started by a person rather than by
 * the code. It is defined like a workflow (the same steps after it) and listed under the config's
 * `broadcasts`. Deploying it sends nothing; each launch (`broadcasts.launch` on the client,
 * `POST /broadcasts/:id/launch`, `journeys.broadcasts.launch`) names a time, now or later, and
 * from then on the scheduled sweep starts a journey for every user the audience holds for, page
 * by page, as at a `trigger.date` time. A launch must confirm the audience size a preview gave,
 * so a mistaken audience cannot reach far more people than meant. One launch runs at a time; one
 * that is still scheduled or sending can be cancelled.
 *
 *   export const xmasSale = broadcast({ id: 'xmas_sale', audience: purchaser })
 *     .email(email.xmas_sale, { code: 'XMAS25' });
 */
export interface BroadcastDefinition {
  /** Wire identity, as a workflow's: unique across workflows and broadcasts. */
  id: string;
  /** Who a launch reaches: every known user it holds for then. Every known user without one. */
  audience?: Condition;
  /**
   * Whether a person enters again at the next launch. `{ mode: 'after_exit' }` by default: each
   * launch reaches everyone again, except someone still on the journey of an earlier one.
   * `{ mode: 'never' }` sends each person one launch ever.
   */
  reentry?: Reentry;
  goal?: Condition | GoalOptions;
  exitWhen?: Condition;
  /** As a workflow's: `'draft'`, `'stopped'` and `'archived'` cannot be launched. */
  status?: WorkflowStatus;
  name?: string;
  description?: string;
}

export interface BroadcastBuilder extends WorkflowBuilder {
  readonly kind: 'broadcast';
}

class BroadcastBuilderImpl extends WorkflowBuilderImpl implements BroadcastBuilder {
  readonly kind = 'broadcast';
}

export function broadcast(definition: BroadcastDefinition): BroadcastBuilder {
  const { audience, reentry, ...rest } = definition;
  return new BroadcastBuilderImpl(
    { ...rest, reentry: reentry ?? { mode: 'after_exit' }, trigger: broadcastTrigger(audience) },
    captureLoc(broadcast)
  );
}

/**
 * Whether `value` was built by `broadcast()`. By its `kind`, not `instanceof`: the config and the
 * tool reading it (the Studio's dev server, a bundler) may each load their own copy of this module.
 */
export function isBroadcast(value: unknown): value is BroadcastBuilder {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'broadcast' &&
    typeof (value as { toIR?: unknown }).toIR === 'function'
  );
}
