/**
 * Checks a Volcengine relay against what this repository actually sends: every registered model id,
 * plus the request fields the relay's documentation does not list. Dry by default because each live
 * probe submits a real billable generation.
 *
 *   bun run scripts/probe-volcengine-gateway.ts                 # print the payloads, send nothing
 *   VOLCENGINE_PROBE_KEY=... bun run scripts/probe-volcengine-gateway.ts --live
 *   ... --live --only=seedream-5-0-pro                          # one probe
 *
 * Video probes stop at task creation and never poll: a created task still bills, so the cheapest
 * shape (480p, 4s, no audio) is used throughout.
 */
const baseUrl = (process.env.VOLCENGINE_PROBE_BASE_URL ?? 'https://aigw.telecomjs.com/api/v3').replace(/\/+$/, '')
const apiKey = process.env.VOLCENGINE_PROBE_KEY ?? ''
const live = process.argv.includes('--live')
const only = process.argv.find((argument) => argument.startsWith('--only='))?.slice('--only='.length)

interface Probe {
  /** What a failure would tell us, so a red line in the output is actionable on its own. */
  answers: string
  body: Record<string, unknown>
  name: string
  path: string
}

const video = (name: string, model: string, extra: Record<string, unknown> = {}, answers = 'model id accepted'): Probe => ({
  answers,
  body: {
    model,
    content: [{ type: 'text', text: '一只橘猫在窗台上打盹' }],
    duration: 4,
    ratio: '16:9',
    resolution: '480p',
    generate_audio: false,
    return_last_frame: false,
    watermark: false,
    ...extra,
  },
  name,
  path: '/contents/generations/tasks',
})

const image = (name: string, model: string, extra: Record<string, unknown> = {}, answers = 'model id accepted'): Probe => ({
  answers,
  body: { model, prompt: '一只白色猫咪坐在书桌上', response_format: 'url', size: '2K', ...extra },
  name,
  path: '/images/generations',
})

const probes: Probe[] = [
  video('seedance-2-0', 'doubao-seedance-2-0-260128'),
  video('seedance-2-0-fast', 'doubao-seedance-2-0-fast-260128'),
  video('seedance-1-5-pro', 'doubao-seedance-1-5-pro-251215', {}, 'whether the relay still serves 1.5 pro, which its model table omits'),
  video('seedance-2-5', 'doubao-seedance-2-5-260628', { ratio: 'adaptive' }),
  video('seedance-2-5-omni-param', 'doubao-seedance-2-5-260628', {
    ratio: 'adaptive',
    duration: -1,
    omni_reference_task_type: 'extend',
    content: [
      { type: 'text', text: '延长这段视频' },
      { type: 'video_url', video_url: { url: 'https://ark-project.tos-cn-beijing.volces.com/doc_video/r2v_extend_video2.mp4' }, role: 'reference_video' },
    ],
  }, 'whether omni_reference_task_type is accepted or rejected; a pass does not prove it is honoured'),
  video('seedance-1-5-pro-service-tier', 'doubao-seedance-1-5-pro-251215', { service_tier: 'default', camera_fixed: false }, 'whether service_tier and camera_fixed survive the relay'),
  image('seedream-5-0-pro', 'doubao-seedream-5.0-pro-0724', { size: '2K' }, 'the relay-side id for Seedream 5.0 Pro'),
  image('seedream-5-0-pro-1k', 'doubao-seedream-5.0-pro-0724', { size: '1024x1024' }, 'whether 1K survives the documented 3,686,400 pixel floor'),
  image('seedream-5-0-pro-layers', 'doubao-seedream-5.0-pro-0724', {
    size: '2K',
    layer_decomposition: true,
    image: 'https://ark-project.tos-cn-beijing.volces.com/doc_image/i2v_foxrgirl.png',
  }, 'whether layer_decomposition survives the relay'),
]

const selected = only ? probes.filter((probe) => probe.name === only) : probes
if (selected.length === 0) {
  console.error(`No probe named ${only}. Known: ${probes.map((probe) => probe.name).join(', ')}`)
  process.exit(1)
}

if (!live) {
  console.log(`Dry run against ${baseUrl}. Nothing is sent. Re-run with --live and VOLCENGINE_PROBE_KEY to submit.\n`)
  for (const probe of selected) {
    console.log(`# ${probe.name} -> POST ${baseUrl}${probe.path}\n  answers: ${probe.answers}\n  ${JSON.stringify(probe.body)}\n`)
  }
  console.log(`${selected.length} probe(s). Live mode submits ${selected.length} billable generation(s).`)
  process.exit(0)
}

if (!apiKey) {
  console.error('VOLCENGINE_PROBE_KEY is required for --live.')
  process.exit(1)
}

console.log(`Live run against ${baseUrl}: ${selected.length} billable submission(s).\n`)
let failed = 0
for (const probe of selected) {
  const response = await fetch(`${baseUrl}${probe.path}`, {
    body: JSON.stringify(probe.body),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(120_000),
  }).catch((error: unknown) => error as Error)

  if (response instanceof Error) {
    failed += 1
    console.log(`✗ ${probe.name}: transport error ${response.message}\n  answers: ${probe.answers}\n`)
    continue
  }
  const body = await response.text()
  const summary = body.trim().replace(/\s+/g, ' ').slice(0, 240)
  if (response.ok) {
    console.log(`✓ ${probe.name}: ${response.status} ${summary}\n`)
    continue
  }
  failed += 1
  console.log(`✗ ${probe.name}: ${response.status} ${summary}\n  answers: ${probe.answers}\n`)
}
console.log(`${selected.length - failed}/${selected.length} probes passed.`)
