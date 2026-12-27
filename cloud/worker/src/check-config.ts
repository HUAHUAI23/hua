/**
 * Checks the environment of a deployment without starting or contacting anything.
 * `bun check-config.js [api|gateway|worker]...` checks the named processes, or all three.
 */
import { loadConfig, loadWorkerConfig } from '../../api/src/config.ts'
import { ConfigError } from '../../api/src/environment.ts'
import { loadListen } from '../../api/src/serve.ts'
import { loadGatewayConfig } from '../../gateway/src/config.ts'
import { loadTemporaryBucket } from '../../gateway/src/media/storage.ts'
import { loadMediaWorkerConfig } from './media-tasks.ts'

type Env = Record<string, string | undefined>

/** The loaders each process runs at startup. */
const LOADERS = {
  api: [loadConfig, (env: Env) => loadListen('API', 3100, env)],
  gateway: [loadGatewayConfig, (env: Env) => loadListen('GATEWAY', 3101, env)],
  worker: [loadWorkerConfig, loadMediaWorkerConfig, loadTemporaryBucket, (env: Env) => loadListen('WORKER', 3102, env)],
} satisfies Record<string, ((env: Env) => unknown)[]>

export type CloudService = keyof typeof LOADERS

export interface ConfigProblem {
  readonly service: CloudService
  /** Variable name, or `VARIABLE.field` for a member of a JSON document. */
  readonly variable: string
  readonly problem: 'missing' | 'invalid'
}

/**
 * Runs the startup validation of the given processes against one environment.
 * @param services Processes to check.
 * @param env Process environment.
 * @returns Every missing or invalid variable, without values.
 */
export function checkConfig(services: readonly CloudService[], env: Env): ConfigProblem[] {
  return services.flatMap(service => {
    const variables = new Set<string>()
    for (const load of LOADERS[service]) {
      try {
        load(env)
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error
        for (const variable of error.variables) variables.add(variable)
      }
    }
    return [...variables].map((variable): ConfigProblem => ({
      service, variable, problem: env[variable.split('.')[0]!] === undefined ? 'missing' : 'invalid',
    }))
  })
}

if (import.meta.main) {
  const all = Object.keys(LOADERS) as CloudService[]
  const named = process.argv.slice(2)
  const services = named.length ? all.filter(service => named.includes(service)) : all
  if (named.some(name => !all.some(service => service === name))) {
    console.error('Usage: check-config [api|gateway|worker]...')
    process.exit(2)
  }
  const problems = checkConfig(services, process.env)
  for (const service of services) {
    const found = problems.filter(problem => problem.service === service)
    if (!found.length) console.info(`${service}: ok`)
    for (const { variable, problem } of found) console.info(`${service}: ${variable} ${problem}`)
  }
  if (problems.length) process.exit(1)
}
