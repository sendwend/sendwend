/**
 * A small line over N points: no axes, no scales, no interaction. Same reasoning as the Metrics
 * tab chart: at this size a charting dependency would only add weight. The studio's own lists draw
 * it through `Spark`.
 */
export interface SparklineProps {
  values: readonly number[];
  width?: number;
  height?: number;
  /** Any CSS color. A flat line takes the border's unless this is set. */
  color?: string;
  /**
   * The least the height stands for, as a share of the largest value: at 0.1 a change of 1% is a
   * slight slope, not a climb from bottom to top. 0, the default, always fills the height.
   */
  minSpan?: number;
  /** Tints the area under the line in its color. */
  fill?: boolean;
  className?: string;
}

export function Sparkline({
  values,
  width = 76,
  height = 26,
  color,
  minSpan = 0,
  fill = false,
  className,
}: SparklineProps) {
  if (values.length < 2) {
    return (
      <svg width={width} height={height} className={className} aria-hidden>
        <line
          x1={0}
          y1={height - 1}
          x2={width}
          y2={height - 1}
          stroke="var(--color-border)"
          strokeWidth={1.5}
        />
      </svg>
    );
  }

  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = Math.max(max - min, Math.abs(max) * minSpan) || 1;
  /* A range short of the span sits in the middle of the height. */
  const floor = minSpan === 0 ? min : (max + min - span) / 2;
  const stepX = width / (values.length - 1);
  // 1px inset top and bottom so the stroke is never clipped
  const points = values
    .map((value, index) => {
      const x = index * stepX;
      const y = height - 1 - ((value - floor) / span) * (height - 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const flat = max === min;
  const stroke = color ?? (flat ? 'var(--color-border)' : 'var(--color-primary)');

  return (
    <svg width={width} height={height} className={className} aria-hidden>
      {fill && (
        <polygon
          points={`0,${height} ${points} ${width},${height}`}
          fill={stroke}
          fillOpacity={0.15}
        />
      )}
      <polyline
        points={points}
        fill="none"
        stroke={stroke}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
