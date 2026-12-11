import { describe, expect, it } from "vitest";
import { formatValue, niceMax, parseChart } from "./chartSpec";

describe("parseChart", () => {
  it("reads the documented shape", () => {
    const spec = parseChart(
      '{"type":"line","title":"Papers","unit":"million","labels":["1950","2020"],"series":[{"name":"Papers","values":[0.3,3.3]}]}'
    );
    expect(spec).toEqual({
      type: "line",
      title: "Papers",
      unit: "million",
      labels: ["1950", "2020"],
      series: [{ name: "Papers", values: [0.3, 3.3] }],
    });
  });

  it("tolerates what small models write", () => {
    const spec = parseChart(
      '{type:"column", x:["a","b","c"], data:["1,200","45%","$3.5"],}'
    );
    expect(spec?.type).toBe("bar");
    expect(spec?.series[0]?.values).toEqual([1200, 45, 3.5]);
  });

  it("pads short series and missing labels", () => {
    const spec = parseChart('{"series":[{"values":[1,2,3]},{"values":[4]}]}')!;
    expect(spec.labels).toEqual(["1", "2", "3"]);
    expect(spec.series[1]?.values[2]).toBeNaN();
  });

  it("rejects what cannot be drawn", () => {
    expect(parseChart("not json")).toBeNull();
    expect(parseChart('{"type":"bar","series":[]}')).toBeNull();
    expect(parseChart('{"type":"pie","labels":["a"],"values":[0]}')).toBeNull();
    expect(parseChart('{"type":"bar","values":[1,2')).toBeNull();
  });
});

describe("axis", () => {
  it("picks round steps with little headroom", () => {
    expect(niceMax(3.3)).toEqual({ top: 4, step: 1 });
    expect(niceMax(212)).toEqual({ top: 250, step: 50 });
    expect(niceMax(41)).toEqual({ top: 50, step: 10 });
    expect(formatValue(1_500_000)).toBe("1.5M");
  });
});
