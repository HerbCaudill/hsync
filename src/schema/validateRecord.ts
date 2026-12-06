import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js"
import type { JsonSchemaObject } from "./exportJsonSchema.js"

/** A single validation error produced when checking a record against a JSON Schema. */
export interface ValidationIssue {
  /** JSON Pointer path to the offending field (or `/` for root). */
  path: string
  /** Human-readable error message. */
  message: string
  /** Optional field description from the registered JSON Schema. */
  description?: string
}

/** Result of validating a record against a JSON Schema. */
export type ValidationResult =
  | { valid: true }
  | { valid: false; issues: ValidationIssue[]; summary: string }

/** Error thrown when a record fails JSON Schema validation. */
export class RecordValidationError extends Error {
  /** Detailed validation issues. */
  readonly issues: ValidationIssue[]

  /** Create a validation error from a list of issues. */
  constructor(
    /** Validation issues describing what failed. */
    issues: ValidationIssue[],
  ) {
    super(formatValidationIssues(issues))
    this.name = "RecordValidationError"
    this.issues = issues
  }
}

const ajv = new Ajv2020({
  allErrors: true,
  strict: false,
})

const validatorCache = new Map<string, ValidateFunction>()

/** Validate `value` against a Draft 2020-12 JSON Schema object. */
export function validateRecord(
  /** JSON Schema describing valid records. */
  schema: JsonSchemaObject,
  /** Candidate record value to validate. */
  value: unknown,
): ValidationResult {
  const validate = compileSchema(schema)
  const ok = validate(value)
  if (ok) return { valid: true }

  const issues: ValidationIssue[] = (validate.errors ?? []).map(err => {
    const path = err.instancePath || "/"
    const missingProp =
      err.keyword === "required" && typeof err.params?.missingProperty === "string"
        ? err.params.missingProperty
        : undefined
    const fieldName = missingProp ?? path.replace(/^\//, "").split("/")[0]
    const description =
      fieldName && schema.properties?.[fieldName]?.description
        ? schema.properties[fieldName].description
        : undefined
    return {
      path: missingProp ? `/${missingProp}` : path,
      message: err.message ?? "validation failed",
      ...(description ? { description } : {}),
    }
  })

  return {
    valid: false,
    issues,
    summary: formatValidationIssues(issues),
  }
}

/** Validate `value` against `schema` and throw `RecordValidationError` if invalid. */
export function assertValidRecord(
  /** JSON Schema describing valid records. */
  schema: JsonSchemaObject,
  /** Candidate record value to validate. */
  value: unknown,
): void {
  const result = validateRecord(schema, value)
  if (!result.valid) throw new RecordValidationError(result.issues)
}

function compileSchema(schema: JsonSchemaObject): ValidateFunction {
  const key = JSON.stringify(schema)
  const cached = validatorCache.get(key)
  if (cached) return cached
  const compiled = ajv.compile(schema)
  validatorCache.set(key, compiled)
  return compiled
}

function formatValidationIssues(issues: ValidationIssue[]): string {
  return issues
    .map(issue => {
      const desc = issue.description ? ` (${issue.description})` : ""
      return `${issue.path}: ${issue.message}${desc}`
    })
    .join("; ")
}
