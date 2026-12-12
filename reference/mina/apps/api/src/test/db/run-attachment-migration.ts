/** Run only inside the offline launcher's namespaces, against an explicitly
 * scoped disposable database. Never inherits a normal shell's credentials. */
export async function runAttachmentMigrationCli(databaseUrl: string, ...args: string[]) {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('CLI test requires the isolated offline launcher')
  const target = new URL(databaseUrl)
  if (target.hostname !== '127.0.0.1' || target.port !== '55439' || !target.searchParams.get('search_path')) throw new Error('Expected a scoped disposable PostgreSQL database')
  const child = Bun.spawn(['bun', '--no-env-file', 'apps/api/scripts/db/upgrade-attachment-texts.ts', ...args], {
    env: { ...process.env, MINA_DATABASE_URL: databaseUrl }, stdout: 'pipe', stderr: 'pipe',
  })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 10000)
  try {
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    return { exitCode, stdout, stderr }
  } finally { clearTimeout(timeout) }
}
