import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  RecordValidationError,
  assertValidRecord,
  checkAdditiveSchemaChange,
  exportJsonSchema,
  validateRecord,
} from "../index.js"

const WatchItem = Schema.Struct({
  title: Schema.String.pipe(Schema.annotate({ description: "Movie or TV show title" })),
  year: Schema.optionalKey(Schema.Finite.pipe(Schema.annotate({ description: "Release year" }))),
  watchedBy: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.annotate({ description: "Watched flag per person" }),
  ),
}).pipe(Schema.annotate({ title: "WatchItem", description: "A title on the family watchlist" }))

describe("schema export, additive checks, and runtime validation", () => {
  it("exports Effect Schema v4 to JSON Schema 2020-12 with field descriptions", () => {
    const jsonSchema = exportJsonSchema(WatchItem)
    expect(jsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema")
    expect(jsonSchema.title).toBe("WatchItem")
    expect(jsonSchema.description).toBe("A title on the family watchlist")
    expect(jsonSchema.properties?.title?.description).toBe("Movie or TV show title")
    expect(jsonSchema.properties?.year?.description).toBe("Release year")
    expect(jsonSchema.required).toEqual(["title", "watchedBy"])
  })

  it("validates records against exported JSON Schema and includes field descriptions in errors", () => {
    const jsonSchema = exportJsonSchema(WatchItem)

    expect(
      validateRecord(jsonSchema, {
        title: "Arrival",
        year: 2016,
        watchedBy: { herb: true, lynne: false },
      }),
    ).toEqual({ valid: true })

    const invalid = validateRecord(jsonSchema, { watchedBy: { herb: true } })
    expect(invalid.valid).toBe(false)
    if (!invalid.valid) {
      expect(invalid.summary).toContain("title")
      expect(invalid.summary).toContain("Movie or TV show title")
    }

    expect(() =>
      assertValidRecord(jsonSchema, { title: "Dune", year: "not-a-number", watchedBy: {} }),
    ).toThrow(RecordValidationError)
  })

  it("enforces additive-only schema evolution", () => {
    const v1 = exportJsonSchema(WatchItem)

    const WatchItemV2Additive = Schema.Struct({
      title: Schema.String.pipe(Schema.annotate({ description: "Movie or TV show title" })),
      year: Schema.optionalKey(Schema.Finite),
      watchedBy: Schema.Record(Schema.String, Schema.Boolean),
      notes: Schema.optionalKey(
        Schema.String.pipe(Schema.annotate({ description: "Freeform notes" })),
      ),
    })
    expect(checkAdditiveSchemaChange(v1, exportJsonSchema(WatchItemV2Additive))).toEqual([])

    const WatchItemV2Breaking = Schema.Struct({
      name: Schema.String, // renamed `title` -> breaking removal + new required
      watchedBy: Schema.Record(Schema.String, Schema.Boolean),
    })
    const issues = checkAdditiveSchemaChange(v1, exportJsonSchema(WatchItemV2Breaking))
    expect(issues.length).toBeGreaterThanOrEqual(2)
    expect(issues.some(i => i.path === "title")).toBe(true)
    expect(issues.some(i => i.path === "name")).toBe(true)
  })
})
