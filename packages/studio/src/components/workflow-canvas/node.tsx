import { Handle, type Node, type NodeProps, Position } from '@xyflow/react';
import {
  AlarmClock,
  AppWindow,
  BellRing,
  CalendarClock,
  ClipboardList,
  Filter,
  GitBranch,
  Hourglass,
  LogOut,
  type LucideIcon,
  Mail,
  MessageCircle,
  MessageSquareText,
  MessagesSquare,
  Send,
  Shuffle,
  SquareFunction,
  User,
  Zap,
} from 'lucide-react';
import { type CSSProperties, useContext } from 'react';
import { superellipse } from '../corner-shape';
import {
  CARD_SIZE,
  type CanvasNodeData,
  ICON_SIZE,
  type NodeCategory,
  type NodeIcon,
} from '../layout';
import { RunContext, type RunMarkTone, SelectedContext } from './context';

/** A step's card on the canvas, and the pill a test run marks it with. */

/**
 * One hue per category, not per icon: six colours make a message, a wait and a
 * branch tell themselves apart at a glance; fifteen would just be noise. Values
 * live in CSS so they shift with the theme.
 */
const CATEGORY_COLOR: Record<NodeCategory, string> = {
  trigger: 'var(--color-icon-trigger)',
  message: 'var(--color-icon-message)',
  delay: 'var(--color-icon-delay)',
  control: 'var(--color-icon-control)',
  data: 'var(--color-icon-data)',
  exit: 'var(--color-icon-exit)',
};

const ICONS: Record<NodeIcon, LucideIcon> = {
  trigger: Zap,
  email: Mail,
  sms: MessageSquareText,
  push: BellRing,
  /*
   * in_app moved off the speech bubble when discord arrived: the channel
   * pickers already spend it on discord (see channel-icon.ts), and two
   * identical glyphs on one canvas stop working as an index. A window is the
   * truer mark for an in-product surface anyway.
   */
  in_app: AppWindow,
  slack: MessagesSquare,
  discord: MessageCircle,
  survey: ClipboardList,
  delay: AlarmClock,
  time_window: CalendarClock,
  wait_until: Hourglass,
  branch: GitBranch,
  filter: Filter,
  cohort: Shuffle,
  exit: LogOut,
  send_event: Send,
  action: SquareFunction,
};

/**
 * A 1px border and nothing else — no drop shadow. It takes --color-canvas-edge rather
 * than --color-border, so a card's outline and the connectors between cards are
 * the same weight: on a canvas the wiring is as much a first-class line as the
 * boxes, and one darker step is what replaces the lift the shadow used to give.
 * boxSizing is border-box, so the border sits inside CARD_SIZE and the layout
 * stays on its 8px steps.
 */
const baseCard: CSSProperties = {
  boxSizing: 'border-box',
  background: 'var(--color-card)',
  // Longhand, not the `border` shorthand: selection overrides borderColor alone,
  // and React warns when a rerender mixes a shorthand with its longhand.
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'var(--color-canvas-edge)',
  fontFamily: "'Inter Variable', Inter, ui-sans-serif, system-ui, sans-serif",
  overflow: 'hidden',
  ...superellipse,
};

/** Flex column, centred: top and bottom whitespace stay equal without hand-balancing padding against line height. */
const cardStyle: CSSProperties = {
  ...baseCard,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'center',
  width: CARD_SIZE.w,
  height: CARD_SIZE.h,
  padding: '0 16px',
  borderRadius: 12,
};

/**
 * The pill sits in a card-width box and centres itself in it. react-flow anchors
 * handles at the measured box's midpoint, so letting the auto-width pill *be*
 * the box put its centre wherever the label happened to end — a couple of
 * pixels off the column the connectors run down.
 */
const iconWrapStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'center',
  width: ICON_SIZE.w,
  height: ICON_SIZE.h,
};

const iconStyle: CSSProperties = {
  ...baseCard,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  // Width follows content; 12 on the icon side, 16 on the text side — optical balance for icon+label
  width: 'fit-content',
  height: ICON_SIZE.h,
  padding: '0 16px 0 12px',
  // Stadium pill: radius = half the height, with round corners restored (superellipse would flatten the ends)
  borderRadius: 16,
  ...({ cornerShape: 'round' } as CSSProperties),
  fontSize: 12,
  lineHeight: '16px',
  fontWeight: 600,
  color: 'var(--color-secondary)',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
};

const titleStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontSize: 14,
  lineHeight: '20px',
  fontWeight: 600,
  color: 'var(--color-primary)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const countStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  fontSize: 14,
  lineHeight: '20px',
  fontWeight: 600,
  color: 'var(--color-primary)',
};

const subtitleStyle: CSSProperties = {
  marginTop: 4,
  fontSize: 12,
  lineHeight: '16px',
  color: 'var(--color-muted)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

/** A test run's pill on the card's top-right corner: when it got there, and how. */
const markStyle: CSSProperties = {
  position: 'absolute',
  top: -10,
  right: 12,
  height: 20,
  padding: '0 8px',
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  borderRadius: 10,
  fontFamily: "'Inter Variable', Inter, ui-sans-serif, system-ui, sans-serif",
  fontSize: 11,
  lineHeight: '16px',
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
};

const MARK_TONE: Record<RunMarkTone, CSSProperties> = {
  /* The path's own colour, so a run adds one colour, not two; the text reads on it in both themes. */
  done: { background: 'var(--color-accent-text)', color: 'var(--color-card)' },
  forced: { background: 'var(--color-amber-400, #fbbf24)', color: '#451a03' },
  skipped: {
    background: 'var(--color-card)',
    color: 'var(--color-secondary, inherit)',
    border: '1px dashed currentColor',
  },
  failed: { background: 'var(--color-red-500, #ef4444)', color: '#fff' },
};

const handleStyle: CSSProperties = { opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0 };

/** Open-template button: a borderless icon button in the card's top-right corner. */
type WfNode = Node<CanvasNodeData, 'wf'>;

function WorkflowNode({ id, data }: NodeProps<WfNode>) {
  const Icon = ICONS[data.icon];
  /*
   * Selection reads as a focused form control, on Input's own focus tokens: the card's
   * border takes the accent text color and a translucent halo sits outside it. A solid ring on top of the
   * existing border instead looked like two borders stacked.
   */
  const run = useContext(RunContext);
  const mark = run?.marks[id];
  const onPath = run?.path.includes(id) === true;
  /*
   * A test run lights its path, thicker and marked with a pill; what it never reached is drawn
   * just as without a run.
   */
  const runStyle: CSSProperties | undefined =
    run === undefined
      ? undefined
      : mark?.tone === 'failed'
        ? { borderColor: 'var(--color-red-500, #ef4444)', borderWidth: 2 }
        : onPath
          ? {
              borderColor:
                mark?.tone === 'forced'
                  ? 'var(--color-amber-500, #f59e0b)'
                  : 'var(--color-accent-text)',
              borderWidth: 2,
            }
          : undefined;
  const isSelected = useContext(SelectedContext) === id;
  const selected = isSelected
    ? {
        borderColor: 'var(--color-accent-text)',
        boxShadow: '0 0 0 3px var(--color-accent-badge)',
      }
    : undefined;
  const body =
    data.variant === 'icon' ? (
      // Small pill (exit): icon plus a short label, with reason in the tooltip
      <div style={iconWrapStyle}>
        <div
          style={{ ...iconStyle, ...runStyle, ...selected }}
          title={data.subtitle ? `${data.title} · ${data.subtitle}` : data.title}
        >
          <Icon size={16} color={CATEGORY_COLOR[data.category]} strokeWidth={2} aria-hidden />
          {data.title}
        </div>
      </div>
    ) : (
      <div style={{ ...cardStyle, ...runStyle, ...selected }}>
        <div style={headerStyle}>
          <Icon size={16} color={CATEGORY_COLOR[data.category]} strokeWidth={2} aria-hidden />
          <span style={titleStyle}>{data.title}</span>
          {data.count !== undefined && (
            <span style={countStyle}>
              <User size={16} color="var(--color-muted)" strokeWidth={2} aria-hidden />
              {data.count}
            </span>
          )}
        </div>
        {data.subtitle !== undefined && <div style={subtitleStyle}>{data.subtitle}</div>}
      </div>
    );

  return (
    <>
      <Handle type="target" position={Position.Top} style={handleStyle} isConnectable={false} />
      {body}
      {mark !== undefined && (
        <span style={{ ...markStyle, ...MARK_TONE[mark.tone] }} data-testid="run-mark">
          {mark.label}
        </span>
      )}
      <Handle type="source" position={Position.Bottom} style={handleStyle} isConnectable={false} />
    </>
  );
}

export const nodeTypes = { wf: WorkflowNode };
