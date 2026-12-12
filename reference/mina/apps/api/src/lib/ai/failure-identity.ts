/** Correlation comes only from locally generated IDs. Never trust an upstream
 * errorId property or retain an upstream body to carry identity across wrappers. */
const identities = new WeakMap<object, string>()

export function failureIdentity(error: unknown): string {
  const nodes: object[] = []
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 4 || nodes.length >= 32 || nodes.includes(node)) return
    nodes.push(node)
    const record = node as Record<string, unknown>
    for (const field of ['cause', 'error', 'response']) visit(record[field], depth + 1)
  }
  visit(error, 0)
  const id = nodes.map(node => identities.get(node)).find(Boolean) ?? crypto.randomUUID()
  for (const node of nodes) identities.set(node, id)
  return id
}

export function inheritFailureIdentity<T extends object>(source: unknown, target: T): T {
  identities.set(target, failureIdentity(source))
  return target
}
