import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { FRAME_TYPES, type Frame } from "./protocol";

const root = path.resolve(__dirname, "../../protocol");
const read = (p: string) =>
  JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));

const schema = read("schema/v0.json");
const valid: { name: string; message: Frame }[] = read("examples/valid.json");
const invalid: { name: string; message: unknown }[] = read(
  "examples/invalid.json"
);

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  strictRequired: false,
});
addFormats(ajv);
const validate = ajv.compile(schema);

// Every frame type in the TypeScript union is listed in FRAME_TYPES
type Missing = Exclude<Frame["type"], (typeof FRAME_TYPES)[number]>;
const allListed: Missing extends never ? true : false = true;

describe("phone protocol v0", () => {
  it.each(valid.map((e) => [e.name, e.message] as const))(
    "accepts %s",
    (_name, message) => {
      expect(validate(message), JSON.stringify(validate.errors)).toBe(true);
    }
  );

  it.each(invalid.map((e) => [e.name, e.message] as const))(
    "rejects %s",
    (_name, message) => {
      expect(validate(message)).toBe(false);
    }
  );

  it("lists the same frame types as the schema", () => {
    const schemaTypes = Object.values(
      schema.$defs as Record<
        string,
        { properties?: { type?: { const?: string } } }
      >
    )
      .map((d) => d.properties?.type?.const)
      .filter((t): t is string => typeof t === "string");
    expect(allListed).toBe(true);
    expect([...schemaTypes].sort()).toEqual([...FRAME_TYPES].sort());
  });

  it("has an example of every frame type", () => {
    const seen = new Set(valid.map((e) => e.message.type));
    expect(FRAME_TYPES.filter((t) => !seen.has(t))).toEqual([]);
  });
});
