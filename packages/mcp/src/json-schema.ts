import { createHash } from "node:crypto";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import { MCP_LIMITS } from "@robinhood-agent/config";

export type JsonSchema = Record<string, unknown>;

const ajv = new Ajv2020({
  allErrors: false,
  strict: false,
  validateFormats: false,
  addUsedSchema: false,
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
  unicodeRegExp: true,
});

const validators = new Map<string, ValidateFunction<unknown>>();
const MAX_CACHED_VALIDATORS = 1_000;

function serialized(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch (error) {
    throw new Error("Value is not JSON serializable", { cause: error });
  }
}

function validatorFor(schema: JsonSchema): ValidateFunction<unknown> {
  const schemaJson = serialized(schema);
  if (Buffer.byteLength(schemaJson) > MCP_LIMITS.toolDefinitionBytes) {
    throw new Error("JSON Schema exceeds the supported size");
  }
  const key = createHash("sha256").update(schemaJson).digest("hex");
  const existing = validators.get(key);
  if (existing) {
    validators.delete(key);
    validators.set(key, existing);
    return existing;
  }
  const compiled = ajv.compile<unknown>(schema);
  if (validators.size >= MAX_CACHED_VALIDATORS) {
    const oldest = validators.keys().next().value;
    if (typeof oldest === "string") validators.delete(oldest);
  }
  validators.set(key, compiled);
  return compiled;
}

function validationMessage(errors: ErrorObject[] | null | undefined): string {
  const first = errors?.[0];
  if (!first) return "Value does not match the approved JSON Schema";
  const path = first.instancePath || "$";
  return `${path}: ${first.message ?? "schema validation failed"}`.slice(0, 500);
}

/** Validate model arguments or structured MCP output against the exact
 * approved JSON Schema 2020-12 document. Validation never coerces, defaults,
 * removes, or otherwise mutates values supplied by the model or server. */
export function validateJsonSchemaInput(
  schema: JsonSchema,
  value: unknown,
  maximumBytes: number = MCP_LIMITS.toolInputBytes,
): { success: true; value: unknown } | { success: false; error: Error } {
  try {
    const valueJson = serialized(value);
    if (Buffer.byteLength(valueJson) > maximumBytes) {
      return { success: false, error: new Error("Value exceeds the supported JSON size") };
    }
    const validate = validatorFor(schema);
    return validate(value)
      ? { success: true, value }
      : { success: false, error: new Error(validationMessage(validate.errors)) };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error : new Error("JSON Schema validation failed"),
    };
  }
}
