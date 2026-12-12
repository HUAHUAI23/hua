/**
 * Strict provider shapes represent absent optional fields as null, and models often write null for
 * a field they mean to leave out. Null on an optional field that does not accept null is restored
 * to an omission; required values, and fields whose schema accepts null, stay as written.
 *
 * Unions are followed into the branch the value belongs to: the branch whose `const` properties
 * (a discriminator such as `op`) match, else the only object branch the value fits. A value that
 * fits no single branch is left alone, so validation still reports it.
 */
export function restoreOptionalJsonFields(value: any, shape: any): any {
  if (!shape || typeof shape !== 'object' || !value || typeof value !== 'object') return value
  const branches = unionBranches(shape)
  if (branches) {
    const branch = branchFor(value, branches)
    return branch ? restoreOptionalJsonFields(value, branch) : value
  }
  if (Array.isArray(value)) {
    return shape.items && !Array.isArray(shape.items) ? value.map(item => restoreOptionalJsonFields(item, shape.items)) : value
  }
  if (!shape.properties && (!shape.additionalProperties || typeof shape.additionalProperties !== 'object')) return value
  const properties: Record<string, any> = shape.properties ?? {}
  const required: string[] = shape.required ?? []
  const closed = shape.additionalProperties === false
  return Object.fromEntries(Object.entries(value)
    .filter(([key, item]) => item !== null || (key in properties
      ? acceptsNull(properties[key]) || required.includes(key)
      // Null says nothing, so on a closed object an unknown key holding it is an omission too.
      : !closed && !(shape.additionalProperties && typeof shape.additionalProperties === 'object' && !acceptsNull(shape.additionalProperties))))
    .map(([key, item]) => [key, restoreOptionalJsonFields(item, key in properties ? properties[key]
      : typeof shape.additionalProperties === 'object' ? shape.additionalProperties : undefined)]))
}

const acceptsNull = (schema: any): boolean =>
  schema?.type === 'null'
  || (Array.isArray(schema?.type) && schema.type.includes('null'))
  || schema?.nullable === true
  || (unionBranches(schema)?.some(acceptsNull) ?? false)

const unionBranches = (schema: any): any[] | undefined => {
  const branches = schema?.oneOf ?? schema?.anyOf
  return Array.isArray(branches) && branches.length ? branches.filter(branch => branch && typeof branch === 'object') : undefined
}

const isObjectBranch = (branch: any): boolean => Boolean(branch.properties) || branch.type === 'object'

function branchFor(value: any, branches: any[]): any {
  if (Array.isArray(value)) {
    const arrays = branches.filter(branch => branch.type === 'array')
    return arrays.length === 1 ? arrays[0] : undefined
  }
  const objects = branches.filter(isObjectBranch)
  if (objects.length === 1) return objects[0]
  // A discriminator decides outright: every `const` property of the branch matches the value.
  const discriminated = objects.filter((branch) => {
    const consts = Object.entries<any>(branch.properties ?? {}).filter(([, property]) => property && 'const' in property)
    return consts.length > 0 && consts.every(([key, property]) => value[key] === property.const)
  })
  if (discriminated.length === 1) return discriminated[0]
  const candidates = discriminated.length ? discriminated : objects
  const fitting = candidates.filter((branch) => {
    const properties = branch.properties ?? {}
    const keys = Object.keys(value).filter(key => value[key] !== null)
    return (branch.additionalProperties !== false || keys.every(key => key in properties))
      && (branch.required ?? []).every((key: string) => value[key] !== undefined && value[key] !== null)
  })
  return fitting.length === 1 ? fitting[0] : undefined
}
