#!/usr/bin/env python3
"""Run Bun tests with a disposable PostgreSQL and no external network or credentials.

Requires Linux, bubblewrap and PostgreSQL with pgvector. Fails closed if isolation is
unavailable. No production database, provider or credential is used.
Usage: python3 scripts/test-offline.py apps/api/src/modules/tasks
       python3 scripts/test-offline.py --script scripts/performance/websocket-microbench.ts
       python3 scripts/test-offline.py --agent-ui light -g 'A20|A21|A22'
"""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent


def run_inside(args):
    if os.readlink('/proc/self/ns/net') == os.environ.get('MINA_TEST_PARENT_NET'):
        raise SystemExit('Refusing tests: network namespace was not isolated')
    interfaces = {name for _, name in socket.if_nameindex()}
    if interfaces != {'lo'}:
        raise SystemExit(f'Refusing tests: unexpected network interfaces: {interfaces}')
    pg_bin = Path(os.environ['MINA_TEST_PG_BIN'])
    with tempfile.TemporaryDirectory(prefix='mina-offline-') as temporary:
        base = Path(temporary)
        data = base / 'postgres'
        subprocess.run([str(pg_bin / 'initdb'), '-D', str(data), '-A', 'trust', '-U', 'mina_test', '--no-locale', '--encoding=UTF8'],
                       check=True, stdout=subprocess.DEVNULL)
        subprocess.run([str(pg_bin / 'pg_ctl'), '-D', str(data), '-l', str(base / 'postgres.log'),
                        '-o', f'-p 55439 -h 127.0.0.1 -k {temporary}', '-w', 'start'],
                       check=True, stdout=subprocess.DEVNULL)
        try:
            url = 'postgres://mina_test@127.0.0.1:55439/postgres'
            # Match the UTF-8 + vector database used in CI. SQL_ASCII breaks
            # source-span code-point offsets even when all application code is correct.
            subprocess.run([str(pg_bin / 'psql'), url, '-v', 'ON_ERROR_STOP=1',
                            '-c', 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public'],
                           check=True, stdout=subprocess.DEVNULL)
            env = {**os.environ, 'MINA_DATABASE_URL': url, 'MINA_POSTGRES_TEST_DATABASE_URL': url,
                   'MINA_PERF_DATABASE_URL': url, 'BUN_RUNTIME_TRANSPILER_CACHE_PATH': str(base / 'bun-cache')}
            # Bun's loader and the application's explicit dotenv loader are both disabled.
            command = ['bun', '--no-env-file', 'test', *args]
            if args[:1] == ['--agent-ui']:
                if args[1:2] not in (['light'], ['dark']):
                    raise SystemExit('Specify light or dark for the Agent Plaza fixture suite.')
                env.update(MINA_UI_THEME=args[1], AGENT_PLAZA_WEB_PORT='3075', NODE_ENV='development', HOME=temporary)
                command = ['node', 'node_modules/@playwright/test/cli.js', 'test', '-c',
                           'scripts/offline-agent-execution.config.ts', '--workers=1', '--reporter=list', *args[2:]]
            elif args[:1] == ['--script']:
                if len(args) < 2:
                    raise SystemExit('Specify the local test script.')
                command = ['bun', '--no-env-file', *args[1:]]
            if args == ['--typecheck-api']:
                command = ['bun', '--no-env-file', 'apps/api/node_modules/typescript/bin/tsc',
                           '--noEmit', '-p', 'apps/api/tsconfig.json']
            result = subprocess.run(command, cwd=ROOT, env=env)
            return result.returncode
        finally:
            subprocess.run([str(pg_bin / 'pg_ctl'), '-D', str(data), '-m', 'immediate', '-w', 'stop'],
                           check=True, stdout=subprocess.DEVNULL)


def main():
    args = sys.argv[1:]
    if args and args[0] == '--inside':
        return run_inside(args[1:])
    if not args:
        raise SystemExit('Specify test files or directories; no implicit full/live test run.')
    if any('live' in arg.lower() or arg.startswith('--env-file') for arg in args):
        raise SystemExit('Live tests and environment-file overrides are not allowed.')
    bwrap, bun = shutil.which('bwrap'), shutil.which('bun')
    pg_dirs = sorted(Path('/usr/lib/postgresql').glob('*/bin'), reverse=True)
    pg_bin = next((p for p in pg_dirs if (p / 'initdb').exists()), None)
    if not bwrap or not bun or not pg_bin:
        raise SystemExit('Install bubblewrap, Bun and PostgreSQL; no unisolated fallback is permitted.')
    command = [bwrap, '--unshare-net', '--unshare-pid', '--die-with-parent', '--new-session',
               '--ro-bind', '/', '/', '--bind', str(ROOT), str(ROOT), '--tmpfs', '/tmp',
               '--proc', '/proc', '--dev', '/dev', '--clearenv',
               '--setenv', 'PATH', f'{Path(bun).parent}:/usr/bin:/bin',
               '--setenv', 'NODE_ENV', 'test', '--setenv', 'MINA_OFFLINE_TEST', 'true',
               '--setenv', 'MINA_STORAGE_DRIVER', 's3', '--setenv', 'MINA_SCHEDULER_ENABLED', 'false',
               '--setenv', 'MINA_TEST_PARENT_NET', os.readlink('/proc/self/ns/net'),
               '--setenv', 'MINA_TEST_PG_BIN', str(pg_bin), '--chdir', str(ROOT)]
    if args[:1] == ['--agent-ui']:
        node = shutil.which('node')
        if not node:
            raise SystemExit('Install Node.js and Playwright Chromium for the Agent Plaza fixture suite.')
        browsers = os.environ.get('PLAYWRIGHT_BROWSERS_PATH') or str(Path.home() / '.cache' / 'ms-playwright')
        command.extend(['--setenv', 'PATH', f'{Path(node).parent}:{Path(bun).parent}:/usr/bin:/bin',
                        '--setenv', 'PLAYWRIGHT_BROWSERS_PATH', browsers])
    # Also hide environment files from explicit readers, including child processes.
    for directory in [ROOT, *ROOT.glob('apps/*'), *ROOT.glob('packages/*')]:
        if directory.is_dir():
            for env_file in directory.glob('.env*'):
                if env_file.is_file():
                    command.extend(['--ro-bind', '/dev/null', str(env_file)])
    command.extend(['/usr/bin/python3', str(Path(__file__).resolve()), '--inside', *args])
    return subprocess.run(command, cwd=ROOT).returncode


if __name__ == '__main__':
    sys.exit(main())
