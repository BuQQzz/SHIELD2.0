/**
 * A small checker for untrusted JSON: each field named with its type and
 * range, unknown fields refused. Used by profileSchema.ts for
 * profiles/models.json; no dependency, since the app has no schema library
 */

export type Spec = { optional?: boolean } & (
  | { kind: "string"; values?: readonly string[]; pattern?: RegExp }
  | { kind: "number"; min: number; max: number; integer?: boolean }
  | { kind: "boolean" }
  | { kind: "literal"; value: boolean | string }
  | { kind: "array"; of: Spec; minItems?: number }
  | { kind: "object"; fields: Record<string, Spec> }
);

export const str = (
  extra: Partial<Extract<Spec, { kind: "string" }>> = {}
): Spec => ({
  kind: "string",
  ...extra,
});
export const num = (
  min: number,
  max: number,
  extra: { integer?: boolean; optional?: boolean } = {}
): Spec => ({ kind: "number", min, max, ...extra });
export const bool = (optional = false): Spec => ({ kind: "boolean", optional });
export const optional = (spec: Spec): Spec => ({ ...spec, optional: true });
/**
 * Adds to `errors` one line per problem with `value`, each naming where it
 * is ("families[0].variants[1].contextSize: must be a number")
 */
export function check(
  value: unknown,
  spec: Spec,
  at: string,
  errors: string[]
) {
  const fail = (what: string) => errors.push(`${at || "file"}: ${what}`);
  switch (spec.kind) {
    case "string":
      if (typeof value !== "string" || value.length === 0) {
        return fail("must be a non-empty string");
      }
      if (spec.values && !spec.values.includes(value)) {
        return fail(`must be one of ${spec.values.join(", ")}`);
      }
      if (spec.pattern && !spec.pattern.test(value)) {
        return fail(`"${value}" is not in the expected form`);
      }
      return;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return fail("must be a number");
      }
      if (spec.integer && !Number.isInteger(value)) {
        return fail("must be a whole number");
      }
      if (value < spec.min || value > spec.max) {
        return fail(`must be from ${spec.min} to ${spec.max}`);
      }
      return;
    case "boolean":
      if (typeof value !== "boolean") fail("must be true or false");
      return;
    case "literal":
      if (value !== spec.value) fail(`must be ${JSON.stringify(spec.value)}`);
      return;
    case "array":
      if (!Array.isArray(value)) return fail("must be a list");
      if (value.length < (spec.minItems ?? 0)) {
        return fail(`needs at least ${spec.minItems} item(s)`);
      }
      value.forEach((item, i) => check(item, spec.of, `${at}[${i}]`, errors));
      return;
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return fail("must be an object");
      }
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (!(key in spec.fields)) fail(`unknown field "${key}"`);
      }
      for (const [key, field] of Object.entries(spec.fields)) {
        const path = at ? `${at}.${key}` : key;
        if (record[key] === undefined) {
          if (!field.optional) errors.push(`${path}: is missing`);
          continue;
        }
        check(record[key], field, path, errors);
      }
      return;
    }
  }
}
