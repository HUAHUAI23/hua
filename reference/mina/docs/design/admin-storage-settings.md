# Administration storage settings

The storage screen uses the account and administration scale in `docs/ui-design.md`.
Its three peer views are Accounts, Media cleanup and Run data. Each settings view
mounts on its first visit and remains mounted while switching tabs, so an unsaved
policy is not lost to navigation within this page. The views use the shared Tabs
and TabsContent primitives, including keyboard navigation and labelled panels.

## Layout and interaction

- Policy content has a readable `max-w-4xl` width. SettingsSection and SettingsRow
  provide the same headings, hairlines, spacing and responsive layout as other
  administration settings. The screen adds no theme colors, CSS or nested cards.
- Duration fields use SelectField presets and an explicit custom option. Only a
  custom duration needs a NumberStepper. Permanent retention stays a distinct
  value; all existing numeric ranges and server defaults remain unchanged.
- Disabling overage cleanup also disables both its preset and custom inputs.
- Batch and scheduling parameters live in a Collapsible, keeping common settings
  visible without removing access to advanced controls.
- Each policy owns one save bar with a dirty indicator, discard action and save
  action. Its draft and base revision remain paired during background refetches;
  a newer server revision requires explicitly loading the latest settings.
- Cleanup previews and history follow the media policy. Preview or history errors
  display a retry action. A failed preview cannot enable manual cleanup. Deletion
  still requires the existing destructive confirmation dialog.

## Boundaries

`AdminStorageCleanupPanel` owns media queries and mutations. The extracted
`StorageRetentionPolicyEditor` owns its local draft. `RuntimeRetentionEditor`
owns the independent runtime draft. `storage-policy-controls.tsx` shares only
duration, disclosure and save-bar presentation. Both editors continue to save
through existing hooks, contracts and revision checks.

This is a frontend change: no migration, backfill, retention default change or
cleanup algorithm change is required. Existing runtime dependency protection,
activation delays and historical-data boundaries remain server responsibilities.

## Verification

The browser fixtures use the real components and production CSS with synthetic
data. They run through the network-isolated offline launcher; credentials are
masked and no application database is accessed.

```bash
bun --no-env-file run typecheck:web
python3 scripts/test-offline.py apps/web/src
python3 scripts/test-offline.py --script scripts/performance/storage-settings-browser.ts
python3 scripts/test-offline.py --script scripts/performance/runtime-retention-browser.ts --reuse-css
```

The storage regression covers both locales, both themes, 390px layouts, computed
type/control/icon styles, exact custom values, permanent retention, disabled
overage controls, drafts across tabs, both revision conflicts, scheduling edits,
cleanup cancellation and confirmation, empty previews and error states. Review
artifacts go to ignored `test-results/storage-settings/`; the focused runtime
regression writes to `test-results/runtime-retention/`, preserving archived audit
evidence.
