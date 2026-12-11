// src/lib/schema.js
// Builds the zod argument shape V1 tools need from the JSON Schema in
// TOOL_SCHEMAS, so both runtimes describe a tool's arguments from one source.
// Supports only what TOOL_SCHEMAS uses: string, boolean, integer (min/max),
// array (items, minItems), object (properties, required) and anyOf.

/**
 * @param {object} z zod namespace (`tool.schema`)
 * @param {object} schema JSON Schema node
 */
export function zodFromSchema(z, schema) {
  let type
  if (schema.anyOf) {
    type = z.union(schema.anyOf.map((s) => zodFromSchema(z, s)))
  } else if (schema.type === 'string') {
    type = z.string()
  } else if (schema.type === 'boolean') {
    type = z.boolean()
  } else if (schema.type === 'integer') {
    type = z.number().int()
    if (schema.minimum !== undefined) type = type.min(schema.minimum)
    if (schema.maximum !== undefined) type = type.max(schema.maximum)
  } else if (schema.type === 'array') {
    type = z.array(zodFromSchema(z, schema.items))
    if (schema.minItems !== undefined) type = type.min(schema.minItems)
  } else if (schema.type === 'object') {
    type = z.object(zodShape(z, schema))
  } else {
    throw new Error(`unsupported schema node: ${JSON.stringify(schema)}`)
  }
  return schema.description ? type.describe(schema.description) : type
}

/** The `args` record of a tool: one zod type per top-level property, optional unless required. */
export function zodShape(z, schema) {
  const required = new Set(schema.required ?? [])
  return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([name, node]) => {
    const type = zodFromSchema(z, node)
    return [name, required.has(name) ? type : type.optional()]
  }))
}
