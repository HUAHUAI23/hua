"""Lexical table-reference inventory; absence of matches is a deletion candidate, not proof.
Run from the repository root: python3 scripts/performance/table-usage.py
"""
from pathlib import Path
import json
import re

schema = Path('apps/api/src/db/schema.ts').read_text()
tables = re.findall(r"export const (\w+) = pgTable\(\s*['\"]([^'\"]+)", schema)
sources = {
    str(path): path.read_text()
    for path in Path('apps/api/src').rglob('*.ts')
    if not any(part in ('test', 'db') for part in path.parts)
    and not re.search(r'\.(test|spec)\.ts$', path.name)
}
rows = []
for symbol, table in tables:
    pattern = re.compile(r'\b(?:' + re.escape(symbol) + '|' + re.escape(table) + r')\b')
    rows.append({'symbol': symbol, 'table': table,
                 'runtime_files': [path for path, text in sources.items() if pattern.search(text)]})
out = Path('docs/performance/evidence/table-usage-2026-09-26.json')
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + '\n')
print(json.dumps({'declared_tables': len(rows), 'no_runtime_references': [r['table'] for r in rows if not r['runtime_files']], 'output': str(out)}))
