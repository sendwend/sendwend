import { type SubFlow, and, event, not, performed, trigger, workflow } from 'sendwend';
import { describe, expect, test } from 'vitest';
import { CARD_SIZE, labelWidth, layout } from '../src/components/layout';

const e = event<{
  sign_up: Record<string, never>;
  used_masked_editing: Record<string, never>;
  used_reference_editing: Record<string, never>;
  done: Record<string, never>;
}>();

const base = () =>
  workflow({ id: 'w', reentry: { mode: 'never' }, trigger: trigger.event(e.sign_up) });

/** Each labelled edge's pill as an x-interval, where the canvas hangs it. */
function pills(ir: ReturnType<ReturnType<typeof base>['toIR']>) {
  const { nodes, edges } = layout(ir);
  const centre = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    if (node === undefined) throw new Error(`no node ${id}`);
    return node.position.x + CARD_SIZE.w / 2;
  };
  return edges
    .filter((edge) => edge.label !== undefined)
    .map((edge) => {
      const label = edge.label ?? '';
      const x =
        edge.data?.lane ??
        (edge.data?.anchor === 'source' ? centre(edge.source) : centre(edge.target));
      const half = labelWidth(label) / 2;
      return { label, left: x - half, right: x + half };
    })
    .sort((a, b) => a.left - b.left);
}

describe('branch labels', () => {
  test('a long condition is pushed clear of the else label on the centre line', () => {
    const ir = base()
      .branch([
        and(not(performed(e.used_masked_editing)), performed(e.used_reference_editing)),
        (w) => w.delay('7 days'),
      ])
      .sendEvent(e.done, {})
      .toIR();
    const [long, otherwise] = pills(ir);
    expect(otherwise.label).toBe('else');
    expect(long.label.length).toBeGreaterThan(40);
    expect(otherwise.left - long.right).toBeGreaterThanOrEqual(16);
    // The widened column is no reason to reroute else: it still runs straight down the middle
    const { edges } = layout(ir);
    expect(edges.find((edge) => edge.label === 'else')?.data).toEqual({ anchor: 'source' });
  });

  test('a short condition leaves the fork as it was', () => {
    const ir = base()
      .branch([performed(e.used_masked_editing), (w) => w.delay('7 days')])
      .sendEvent(e.done, {})
      .toIR();
    const { nodes } = layout(ir);
    const delay = nodes.find((n) => n.data.icon === 'delay');
    // Two card-wide columns 88 apart, centred on 0: the arm's card centre at -188
    expect((delay?.position.x ?? 0) + CARD_SIZE.w / 2).toBe(-188);
  });

  test('two empty arms each take their own column instead of stacking', () => {
    const ir = base()
      .branch([performed(e.used_masked_editing), (w) => w])
      .sendEvent(e.done, {})
      .toIR();
    const list = pills(ir);
    expect(list).toHaveLength(2);
    expect(list[1].left - list[0].right).toBeGreaterThan(0);
  });

  test('long labels on neighbouring arms never touch', () => {
    const long = (ev: typeof e.used_masked_editing) =>
      and(performed(ev), not(performed(e.used_reference_editing)), performed(e.done));
    const ir = base()
      .branch(
        [long(e.used_masked_editing), (w) => w.delay('1 day')],
        [long(e.sign_up), (w) => w.delay('2 days')]
      )
      .sendEvent(e.done, {})
      .toIR();
    const list = pills(ir);
    for (let i = 1; i < list.length; i++) {
      expect(list[i].left - list[i - 1].right).toBeGreaterThan(0);
    }
  });
});

test('deep nesting lays out in linear time', () => {
  // Twenty branches, each nested in the last one's only arm
  let flow: SubFlow = (w) => w.delay('1 day');
  for (let i = 0; i < 20; i++) {
    const inner: SubFlow = flow;
    flow = (w) => w.branch([performed(e.used_masked_editing), inner]);
  }
  const ir = base()
    .branch([performed(e.sign_up), flow])
    .toIR();
  const start = performance.now();
  layout(ir);
  expect(performance.now() - start).toBeLessThan(200);
});
