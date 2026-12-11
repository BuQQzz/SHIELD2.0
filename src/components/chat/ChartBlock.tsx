import { memo, useMemo } from "react";
import { BarChart3, Loader2 } from "lucide-react";
import {
  formatValue,
  niceMax,
  parseChart,
  type ChartSpec,
} from "@/lib/chartSpec";

/** Series colours, from the theme (shadcn's chart palette) */
const COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "currentColor",
];
const color = (i: number) => COLORS[i % COLORS.length];

/**
 * A ```chart block. While it streams the JSON is unfinished, so an
 * unparsable block that doesn't end in "}" yet reads as still coming.
 */
export const ChartBlock = memo(function ChartBlock({
  source,
}: {
  source: string;
}) {
  const spec = useMemo(() => parseChart(source), [source]);
  if (!spec) {
    const coming = !source.trim().endsWith("}");
    return (
      <div className="my-3 flex items-center gap-2 whitespace-normal font-sans rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        {coming ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <BarChart3 className="h-4 w-4" />
        )}
        {coming ? "Drawing chart…" : "This chart couldn't be drawn."}
      </div>
    );
  }
  return (
    <figure className="my-3 whitespace-normal font-sans rounded-xl border border-border bg-muted/30 p-4">
      {spec.title && (
        <figcaption className="text-sm font-semibold text-foreground">
          {spec.title}
        </figcaption>
      )}
      {spec.unit && (
        <div className="text-xs text-muted-foreground">{spec.unit}</div>
      )}
      <div className="mt-3">
        {spec.type === "pie" ? <Pie spec={spec} /> : <Axis spec={spec} />}
      </div>
      <Legend spec={spec} />
    </figure>
  );
});

function Legend({ spec }: { spec: ChartSpec }) {
  let entries: { name: string; i: number }[] = [];
  if (spec.type === "pie") {
    const values = spec.series[0]?.values ?? [];
    const total = values.filter((v) => v > 0).reduce((a, b) => a + b, 0);
    entries = spec.labels
      .map((label, i) => ({ v: values[i] ?? NaN, label, i }))
      .filter((e) => Number.isFinite(e.v) && e.v > 0)
      .map((e) => ({
        name: `${e.label} · ${Math.round((e.v / total) * 100)}%`,
        i: e.i,
      }));
  } else if (spec.series.length > 1) {
    entries = spec.series.map((s, i) => ({
      name: s.name ?? `Series ${i + 1}`,
      i,
    }));
  }
  if (entries.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {entries.map((e) => (
        <span key={e.i} className="inline-flex items-center gap-1.5">
          <span
            className="inline-block h-2.5 w-2.5 rounded-full"
            style={{ background: color(e.i) }}
          />
          {e.name}
        </span>
      ))}
    </div>
  );
}

const W = 560;
const H = 220;

function Axis({ spec }: { spec: ChartSpec }) {
  const finite = spec.series.flatMap((s) => s.values).filter(Number.isFinite);
  const { top, step } = niceMax(Math.max(0, ...finite));
  const min = Math.min(0, ...finite);
  const bottom = min < 0 ? -niceMax(-min).top : 0;
  const range = top - bottom || 1;
  const ticks: number[] = [];
  for (let v = bottom; v <= top + step / 2; v += step) ticks.push(v);

  const left = 8 + Math.max(...ticks.map((t) => formatValue(t).length)) * 7;
  const plotH = H - 24;
  const plotW = W - left;
  const y = (v: number) => plotH * (1 - (v - bottom) / range);
  const n = spec.labels.length;
  const slot = plotW / n;
  const every = Math.max(
    1,
    Math.ceil((Math.max(...spec.labels.map((l) => l.length)) * 7 + 8) / slot)
  );

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full text-muted-foreground"
      role="img"
      aria-label={spec.title ?? "Chart"}
    >
      {ticks.map((t) => (
        <g key={t}>
          <line
            x1={left}
            x2={W}
            y1={y(t)}
            y2={y(t)}
            stroke="currentColor"
            strokeOpacity={0.2}
          />
          <text
            x={left - 6}
            y={y(t)}
            textAnchor="end"
            dominantBaseline="middle"
            fontSize={11}
            fill="currentColor"
          >
            {formatValue(t)}
          </text>
        </g>
      ))}
      {spec.labels.map((label, i) =>
        i % every === 0 || i === n - 1 ? (
          <text
            key={i}
            x={left + slot * (i + 0.5)}
            y={H - 6}
            textAnchor="middle"
            fontSize={11}
            fill="currentColor"
          >
            {label.length > 14 ? label.slice(0, 13) + "…" : label}
          </text>
        ) : null
      )}
      {spec.type === "bar" ? (
        <Bars spec={spec} left={left} slot={slot} y={y} />
      ) : (
        <Lines spec={spec} left={left} slot={slot} y={y} />
      )}
    </svg>
  );
}

interface PlotProps {
  spec: ChartSpec;
  left: number;
  slot: number;
  y: (v: number) => number;
}

function Bars({ spec, left, slot, y }: PlotProps) {
  const gap = slot * 0.22;
  const barW = (slot - gap) / spec.series.length;
  const zero = y(0);
  return (
    <g>
      {spec.series.map((s, si) =>
        s.values.map((v, i) =>
          Number.isFinite(v) ? (
            <rect
              key={`${si}-${i}`}
              x={left + slot * i + gap / 2 + barW * si + 1}
              y={Math.min(y(v), zero)}
              width={Math.max(1, barW - 2)}
              height={Math.abs(zero - y(v))}
              rx={Math.min(barW / 2, 5)}
              fill={color(si)}
            >
              <title>{`${spec.labels[i]}${s.name ? ` · ${s.name}` : ""}: ${formatValue(v)}${spec.unit ? ` ${spec.unit}` : ""}`}</title>
            </rect>
          ) : null
        )
      )}
    </g>
  );
}

function Lines({ spec, left, slot, y }: PlotProps) {
  return (
    <g>
      {spec.series.map((s, si) => {
        // A gap in the data breaks the line
        let d = "";
        let pen = false;
        s.values.forEach((v, i) => {
          if (!Number.isFinite(v)) {
            pen = false;
            return;
          }
          d += `${pen ? "L" : "M"}${left + slot * (i + 0.5)},${y(v)} `;
          pen = true;
        });
        return (
          <g key={si}>
            <path
              d={d}
              fill="none"
              stroke={color(si)}
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {s.values.length <= 24 &&
              s.values.map((v, i) =>
                Number.isFinite(v) ? (
                  <circle
                    key={i}
                    cx={left + slot * (i + 0.5)}
                    cy={y(v)}
                    r={3.5}
                    fill={color(si)}
                  >
                    <title>{`${spec.labels[i]}: ${formatValue(v)}${spec.unit ? ` ${spec.unit}` : ""}`}</title>
                  </circle>
                ) : null
              )}
          </g>
        );
      })}
    </g>
  );
}

function Pie({ spec }: { spec: ChartSpec }) {
  const values = (spec.series[0]?.values ?? []).map((v) =>
    Number.isFinite(v) && v > 0 ? v : 0
  );
  const total = values.reduce((a, b) => a + b, 0) || 1;
  const r = 70;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <svg
      viewBox="0 0 200 200"
      className="mx-auto block h-48 w-48"
      role="img"
      aria-label={spec.title ?? "Pie chart"}
    >
      <g transform="rotate(-90 100 100)">
        {values.map((v, i) => {
          if (v <= 0) return null;
          const len = (v / total) * c;
          const el = (
            <circle
              key={i}
              cx={100}
              cy={100}
              r={r}
              fill="none"
              stroke={color(i)}
              strokeWidth={36}
              strokeDasharray={`${Math.max(0, len - 1.5)} ${c}`}
              strokeDashoffset={-offset}
            >
              <title>{`${spec.labels[i]}: ${formatValue(v)} (${Math.round((v / total) * 100)}%)`}</title>
            </circle>
          );
          offset += len;
          return el;
        })}
      </g>
    </svg>
  );
}
