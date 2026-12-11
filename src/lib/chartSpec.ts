/**
 * A chart the model wrote in a ```chart block. The same format the phone
 * draws (android/.../ui/chart/ChartSpec.kt) and the system prompt teaches:
 *
 *   {"type":"line","title":"Papers per year","unit":"million",
 *    "labels":["1950","1980","2020"],
 *    "series":[{"name":"Papers","values":[0.3,1.1,3.3]}]}
 *
 * Read leniently, since small models drift: `x`/`categories` for labels,
 * `data`/`y` for values, numbers as strings ("1,200", "45%"), one series
 * as top-level `values`, unquoted keys, trailing commas. Null when it
 * can't be drawn.
 */
export type ChartType = "bar" | "line" | "pie";

export interface ChartSeries {
  name?: string;
  /** NaN where a series has no value for a label */
  values: number[];
}

export interface ChartSpec {
  type: ChartType;
  title?: string;
  unit?: string;
  labels: string[];
  series: ChartSeries[];
}

export const MAX_SERIES = 6;
export const MAX_POINTS = 60;

const TYPES: Record<string, ChartType> = {
  bar: "bar",
  bars: "bar",
  column: "bar",
  histogram: "bar",
  line: "line",
  lines: "line",
  area: "line",
  timeseries: "line",
  pie: "pie",
  donut: "pie",
  doughnut: "pie",
};

type Obj = Record<string, unknown>;

function looseJson(source: string): unknown {
  const text = source.trim();
  try {
    return JSON.parse(text);
  } catch {
    // Unquoted keys and trailing commas, the usual small-model slips
    const fixed = text
      .replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":')
      .replace(/,\s*([}\]])/g, "$1");
    try {
      return JSON.parse(fixed);
    } catch {
      return null;
    }
  }
}

function str(o: Obj, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" || typeof v === "number") return String(v);
  }
  return undefined;
}

function num(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const m = /-?\d+(\.\d+)?/.exec(v.replace(/,/g, ""));
  return m ? Number(m[0]) : NaN;
}

function toSeries(o: Obj): ChartSeries | null {
  const raw = o.values ?? o.data ?? o.y;
  if (!Array.isArray(raw)) return null;
  const name = str(o, "name", "label");
  return { ...(name ? { name } : {}), values: raw.map(num) };
}

const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function parseChart(source: string): ChartSpec | null {
  const root = looseJson(source);
  if (!isObj(root)) return null;
  const type =
    TYPES[(str(root, "type", "kind", "chart") ?? "").toLowerCase().trim()] ??
    "bar";
  const title = str(root, "title")?.trim() || undefined;
  const unit = str(root, "unit", "units")?.trim() || undefined;

  const rawSeries = root.series ?? root.datasets;
  const series = (
    Array.isArray(rawSeries)
      ? rawSeries
      : isObj(rawSeries)
        ? [rawSeries]
        : [root]
  )
    .filter(isObj)
    .map(toSeries)
    .filter((s): s is ChartSeries => s !== null && s.values.length > 0)
    .slice(0, MAX_SERIES);
  if (series.length === 0) return null;

  const longest = Math.min(
    Math.max(...series.map((s) => s.values.length)),
    MAX_POINTS
  );
  const givenRaw = [root.labels, root.x, root.categories, root.xLabels].find(
    Array.isArray
  ) as unknown[] | undefined;
  const given = (givenRaw ?? []).map((l) => (l == null ? "" : String(l)));
  const labels = Array.from(
    { length: longest },
    (_, i) => given[i] ?? String(i + 1)
  );
  const padded = series.map((s) => ({
    ...s,
    values: Array.from({ length: longest }, (_, i) => s.values[i] ?? NaN),
  }));
  if (
    type === "pie" &&
    !padded[0]?.values.some((v) => Number.isFinite(v) && v > 0)
  )
    return null;
  return {
    type,
    ...(title ? { title } : {}),
    ...(unit ? { unit } : {}),
    labels,
    series: padded,
  };
}

/** Round axis top and step: the smallest 1/2/2.5/5 step within ticks + 1 lines */
export function niceMax(max: number, ticks = 4): { top: number; step: number } {
  if (!Number.isFinite(max) || max <= 0) return { top: 1, step: 0.25 };
  const pow = 10 ** Math.floor(Math.log10(max / ticks));
  const step = [1, 2, 2.5, 5, 10, 20, 25, 50]
    .map((m) => m * pow)
    .find((s) => Math.ceil(max / s) <= ticks + 1)!;
  return { top: step * Math.ceil(max / step), step };
}

export function formatValue(v: number): string {
  const trim = (x: number) =>
    Number.isInteger(x) ? String(x) : x.toFixed(2).replace(/\.?0+$/, "");
  const a = Math.abs(v);
  if (v === 0) return "0";
  if (a >= 1e9) return trim(v / 1e9) + "B";
  if (a >= 1e6) return trim(v / 1e6) + "M";
  if (a >= 1e4) return trim(v / 1e3) + "k";
  return trim(v);
}
