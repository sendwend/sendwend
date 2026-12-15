import { useEffect, useState } from 'react';
import { cn } from '../../utils/cn';
import { TYPE_ROLES, TYPE_SCALE, WEIGHTS, type Weight } from './data';
import { useTextMetrics } from './measure';
import { Group, Mono } from './ui';

const SAMPLE = 'Welcome series, day 3';

const px = (value: string) => {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? String(Math.round(number * 10) / 10) : value;
};

/** One step: its class and the size / line height the browser computed, beside a one-line sample. */
function ScaleRow({ step, weight }: { step: (typeof TYPE_SCALE)[number]; weight: Weight }) {
  const [ref, metrics] = useTextMetrics();
  return (
    <div className="grid grid-cols-[10rem_minmax(0,1fr)] items-center gap-x-3 border-b py-2">
      <div className="min-w-0">
        <Mono className="block">
          {step.cls} · {metrics ? `${px(metrics.size)} / ${px(metrics.lineHeight)}` : '…'}
        </Mono>
        {step.fluid && <Mono className="block text-secondary">fluid {step.fluid}</Mono>}
      </div>
      <p ref={ref} className={cn('truncate', step.cls)} style={{ fontWeight: weight }}>
        {SAMPLE}
      </p>
    </div>
  );
}

/**
 * Which weights the current font actually draws differently: each weight is drawn on a canvas
 * and its pixels compared, and a weight
 * whose drawing is identical to another's is one the browser substituted. Within such a group,
 * 400 or 700 (else the weight nearest 400) is taken as the face that exists; the others borrow it.
 */
function useWeightSupport() {
  const [support, setSupport] = useState<Map<Weight, Weight> | null>(null);
  useEffect(() => {
    let active = true;
    void document.fonts.ready.then(() => {
      if (!active) return;
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 48;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const family = getComputedStyle(document.body).fontFamily;
      const signature = (weight: Weight) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.font = `${weight} 28px ${family}`;
        ctx.fillStyle = '#000';
        ctx.textBaseline = 'middle';
        ctx.fillText(SAMPLE, 4, 24);
        // FNV-1a over the alpha channel: equal drawings give equal hashes.
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let hash = 2_166_136_261;
        for (let i = 3; i < data.length; i += 4) {
          hash = Math.imul(hash ^ (data[i] ?? 0), 16_777_619);
        }
        return hash;
      };
      const groups = new Map<number, Weight[]>();
      for (const weight of WEIGHTS) {
        const key = signature(weight);
        groups.set(key, [...(groups.get(key) ?? []), weight]);
      }
      // Each weight maps to the weight whose face it renders with.
      const result = new Map<Weight, Weight>();
      for (const members of groups.values()) {
        // Regular and bold are the faces a family most often has; otherwise the one nearest 400.
        const real =
          members.find((weight) => weight === 400 || weight === 700) ??
          members.reduce((best, weight) =>
            Math.abs(weight - 400) < Math.abs(best - 400) ? weight : best
          );
        for (const weight of members) result.set(weight, real);
      }
      setSupport(result);
    });
    return () => {
      active = false;
    };
  }, []);
  return support;
}

function WeightPills({ weight, onChange }: { weight: Weight; onChange: (weight: Weight) => void }) {
  const support = useWeightSupport();
  return (
    <div role="radiogroup" aria-label="Sample weight" className="flex flex-wrap gap-1">
      {WEIGHTS.map((option) => {
        const renders = support?.get(option);
        const substituted = renders !== undefined && renders !== option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={weight === option}
            title={
              substituted
                ? `${option} draws exactly like ${renders} with this font: it has no ${option} face, so the browser substitutes ${renders}.`
                : `font-weight ${option}`
            }
            onClick={() => onChange(option)}
            className={cn(
              'h-6 rounded-full px-2 font-mono text-xs transition',
              weight === option
                ? 'bg-primary text-primary-reverse'
                : 'text-secondary ring-1 ring-edge hover:text-primary',
              substituted && 'opacity-40'
            )}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
}

/** What the browser actually uses: the computed sans and mono stacks, and the loaded faces. */
function useFontReport() {
  const [report, setReport] = useState<{ sans: string; mono: string; faces: string[] } | null>(
    null
  );
  useEffect(() => {
    let active = true;
    void document.fonts.ready.then(() => {
      if (!active) return;
      const probe = document.createElement('code');
      probe.className = 'font-mono';
      document.body.append(probe);
      const mono = getComputedStyle(probe).fontFamily;
      probe.remove();
      const faces = new Set(
        [...document.fonts]
          .filter((face) => face.status === 'loaded')
          .map((face) => `${face.family} ${face.weight}`)
      );
      setReport({ sans: getComputedStyle(document.body).fontFamily, mono, faces: [...faces] });
    });
    return () => {
      active = false;
    };
  }, []);
  return report;
}

function FontNote() {
  const report = useFontReport();
  if (!report) return <p className="text-xs text-secondary">…</p>;
  return (
    <ul className="list-disc space-y-1.5 pl-4 text-xs text-secondary">
      <li>
        The studio bundles Inter Variable (@fontsource-variable/inter), so every weight from 100 to
        900 is a real face. Sans stack: <Mono className="text-primary">{report.sans}</Mono>
      </li>
      <li>
        Loaded faces:{' '}
        <span className="font-medium text-primary">
          {report.faces.length === 0 ? 'none' : report.faces.join(', ')}
        </span>
      </li>
      <li>
        Mono stack (no webfont): <Mono className="text-primary">{report.mono}</Mono>
      </li>
    </ul>
  );
}

export default function TypographySection() {
  const [weight, setWeight] = useState<Weight>(400);
  return (
    <>
      <Group
        title="Scale"
        note="Class · size / line height in px, read from each sample's computed style."
        aside={<WeightPills weight={weight} onChange={setWeight} />}
      >
        <div className="border-t">
          {TYPE_SCALE.map((step) => (
            <ScaleRow key={step.cls} step={step} weight={weight} />
          ))}
        </div>
      </Group>
      <Group title="Fonts">
        <FontNote />
      </Group>
      <Group title="Headings by role" note="The exact classes the studio writes.">
        <div className="divide-y border-y">
          {TYPE_ROLES.map((role) => (
            <div key={role.role} className="min-w-0 py-3">
              <div className="text-xs font-medium">{role.role}</div>
              <Mono className="block text-secondary">{role.cls}</Mono>
              <Mono className="block text-secondary">{role.file}</Mono>
              <div className={cn('mt-2 truncate', role.cls)}>Onboarding · 12,480 entered</div>
            </div>
          ))}
        </div>
      </Group>
    </>
  );
}
