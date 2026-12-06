import { Schema } from "effect"

/** Standard JSON Schema (Draft 2020-12) object stored in the hsync Registry. */
export interface JsonSchemaObject {
  /** JSON Schema dialect URI. */
  $schema?: string
  /** Optional human-readable title. */
  title?: string
  /** Optional human-readable description. */
  description?: string
  /** JSON Schema type. */
  type?: string | string[]
  /** Object property schemas. */
  properties?: Record<string, JsonSchemaObject>
  /** Required property names. */
  required?: string[]
  /** Additional properties policy. */
  additionalProperties?: boolean | JsonSchemaObject
  /** Referenced definitions. */
  $defs?: Record<string, JsonSchemaObject>
  /** Arbitrary JSON Schema keywords. */
  [key: string]: unknown
}

/** Violation found when comparing a new schema against an existing registered schema. */
export interface SchemaCompatibilityIssue {
  /** Property name or path that broke additive-only compatibility. */
  path: string
  /** Human-readable explanation of the breaking change. */
  message: string
}

/** Export an Effect Schema v4 schema to a standalone Draft 2020-12 JSON Schema object. */
export function exportJsonSchema<S extends Schema.Top>(
  /** Effect Schema to export (include `Schema.annotate({ description })` on fields). */
  schema: S,
): JsonSchemaObject {
  const doc = Schema.toJsonSchemaDocument(schema)
  const result: JsonSchemaObject = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...(structuredClone(doc.schema) as JsonSchemaObject),
  }
  const defs = doc.definitions as Record<string, JsonSchemaObject>
  if (defs && Object.keys(defs).length > 0) {
    result.$defs = structuredClone(defs)
  }
  return result
}

/**
 * Verify that `next` is an additive-only evolution of `previous`:
 * - No existing properties are removed.
 * - No new required properties are added.
 * - Existing property types are not changed incompatibly.
 */
export function checkAdditiveSchemaChange(
  /** Previously registered JSON Schema. */
  previous: JsonSchemaObject,
  /** Proposed replacement JSON Schema. */
  next: JsonSchemaObject,
): SchemaCompatibilityIssue[] {
  const issues: SchemaCompatibilityIssue[] = []
  const prevProps = previous.properties ?? {}
  const nextProps = next.properties ?? {}
  const prevRequired = new Set(previous.required ?? [])
  const nextRequired = new Set(next.required ?? [])

  for (const propName of Object.keys(prevProps)) {
    if (!(propName in nextProps)) {
      issues.push({
        path: propName,
        message: `Property "${propName}" was removed; schema changes must be additive only`,
      })
      continue
    }
    const prevType = prevProps[propName]?.type
    const nextType = nextProps[propName]?.type
    if (prevType !== undefined && nextType !== undefined && !typesCompatible(prevType, nextType)) {
      issues.push({
        path: propName,
        message: `Property "${propName}" changed type from ${JSON.stringify(prevType)} to ${JSON.stringify(nextType)}`,
      })
    }
  }

  for (const propName of nextRequired) {
    if (!prevRequired.has(propName)) {
      issues.push({
        path: propName,
        message: `Property "${propName}" became required; new fields must be optional`,
      })
    }
  }

  return issues
}

function typesCompatible(prev: string | string[], next: string | string[]): boolean {
  const prevSet = Array.isArray(prev) ? prev : [prev]
  const nextSet = new Set(Array.isArray(next) ? next : [next])
  return prevSet.every(t => nextSet.has(t))
}
