/**
 * Assign values to an Automerge draft object, touching only what differs at any depth.
 * Replacing a whole nested object would discard another device's concurrent edits inside it.
 */
export function assignChanges(
  /** The draft object to update. */
  target: Record<string, unknown>,
  /** The values its keys should end up with. Keys left out are untouched. */
  values: Record<string, unknown>,
): void {
  for (const [key, value] of Object.entries(values)) {
    const current = target[key]
    if (isPlainObject(current) && isPlainObject(value)) replaceContents(current, value)
    else if (!isSame(current, value)) target[key] = structuredClone(value)
  }
}

/** Make an Automerge draft object equal to `values`, touching only what differs. */
export function replaceContents(
  /** The draft object to update. */
  target: Record<string, unknown>,
  /** Everything the object should contain. */
  values: Record<string, unknown>,
): void {
  for (const key of Object.keys(target)) if (!(key in values)) delete target[key]
  assignChanges(target, values)
}

/** Whether a value is an object with named keys, as opposed to an array, date or binary value. */
function isPlainObject(
  /** The value to check. */
  value: unknown,
): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]"
}

/** Whether two JSON values are equal. */
function isSame(
  /** One value. */
  a: unknown,
  /** The other value. */
  b: unknown,
) {
  return (
    a === b || (Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b))
  )
}
