import {
  DocBeat,
  DocCallout,
  DocCell,
  DocCellBody,
  DocCellTitle,
  DocField,
  DocGrid,
  DocMeter,
  DocSection,
  DocStack,
  DocStep,
  DocTable,
} from '../components/doc-blocks'
import type { WebMessages } from '../../../lib/i18n-messages'

/**
 * How Mina turns an idea into finished shots.
 *
 * Written for someone mid-project: every section answers a question they
 * would ask while working rather than describing the system. The page reads
 * top to bottom in one pass — principles first, because the rest of the
 * product only makes sense once those four ideas land.
 */

export interface DocOutlineEntry {
  id: string
  label: string
}

export const pipelineGuideOutline = (m: WebMessages): DocOutlineEntry[] => [
  { id: 'philosophy', label: m.help_guide_nav_philosophy() },
  { id: 'steps', label: m.help_guide_nav_steps() },
  { id: 'example', label: m.help_guide_nav_example() },
  { id: 'alignment', label: m.help_guide_nav_alignment() },
  { id: 'paths', label: m.help_guide_nav_paths() },
  { id: 'fixes', label: m.help_guide_nav_fixes() },
]

function Philosophy({ m }: { m: WebMessages }) {
  const principles = [
    { body: m.help_guide_philosophy_1_body(), title: m.help_guide_philosophy_1_title() },
    { body: m.help_guide_philosophy_2_body(), title: m.help_guide_philosophy_2_title() },
    { body: m.help_guide_philosophy_3_body(), title: m.help_guide_philosophy_3_title() },
    { body: m.help_guide_philosophy_4_body(), title: m.help_guide_philosophy_4_title() },
  ]
  return (
    <DocSection
      eyebrow={m.help_guide_philosophy_eyebrow()}
      id="philosophy"
      lede={m.help_guide_philosophy_lede()}
      title={m.help_guide_philosophy_heading()}
    >
      <DocGrid columns={2}>
        {principles.map((principle) => (
          <DocCell key={principle.title}>
            <DocCellTitle>{principle.title}</DocCellTitle>
            <DocCellBody>{principle.body}</DocCellBody>
          </DocCell>
        ))}
      </DocGrid>
    </DocSection>
  )
}

function Steps({ m }: { m: WebMessages }) {
  const steps = [
    {
      check: m.help_guide_step1_check(),
      do: m.help_guide_step1_do(),
      mina: m.help_guide_step1_mina(),
      title: m.help_guide_step1_title(),
    },
    {
      check: m.help_guide_step2_check(),
      do: m.help_guide_step2_do(),
      mina: m.help_guide_step2_mina(),
      title: m.help_guide_step2_title(),
    },
    {
      check: m.help_guide_step3_check(),
      do: m.help_guide_step3_do(),
      mina: m.help_guide_step3_mina(),
      title: m.help_guide_step3_title(),
    },
    {
      check: m.help_guide_step4_check(),
      do: m.help_guide_step4_do(),
      mina: m.help_guide_step4_mina(),
      title: m.help_guide_step4_title(),
    },
  ]
  // Step 3 is where markers get written into the storyboard. Every later step
  // reads them, so it is the one stage that repays extra attention.
  const pivotIndex = 2

  return (
    <DocSection
      eyebrow={m.help_guide_steps_eyebrow()}
      id="steps"
      lede={m.help_guide_steps_lede()}
      title={m.help_guide_steps_heading()}
    >
      <DocGrid columns={4}>
        {steps.map((step, index) => (
          <DocStep
            accent={index === pivotIndex}
            key={step.title}
            ordinal={
              index === pivotIndex
                ? `${String(index + 1).padStart(2, '0')} · ${m.help_guide_steps_pivot()}`
                : String(index + 1).padStart(2, '0')
            }
            title={step.title}
          >
            <DocField label={m.help_guide_steps_label_do()}>{step.do}</DocField>
            <DocField label={m.help_guide_steps_label_mina()}>{step.mina}</DocField>
            <DocField label={m.help_guide_steps_label_check()}>{step.check}</DocField>
          </DocStep>
        ))}
      </DocGrid>
    </DocSection>
  )
}

function Example({ m }: { m: WebMessages }) {
  const beats = [
    { body: m.help_guide_example_1_body(), label: m.help_guide_example_1_label() },
    { body: m.help_guide_example_2_body(), label: m.help_guide_example_2_label(), note: m.help_guide_example_2_note() },
    { body: m.help_guide_example_3_body(), label: m.help_guide_example_3_label(), note: m.help_guide_example_3_note() },
    { body: m.help_guide_example_4_body(), label: m.help_guide_example_4_label(), note: m.help_guide_example_4_note() },
    { body: m.help_guide_example_5_body(), label: m.help_guide_example_5_label(), note: m.help_guide_example_5_note() },
  ]
  return (
    <DocSection
      eyebrow={m.help_guide_example_eyebrow()}
      id="example"
      lede={m.help_guide_example_lede()}
      title={m.help_guide_example_heading()}
    >
      <DocStack>
        {beats.map((beat) => (
          <DocBeat body={beat.body} key={beat.label} label={beat.label} note={beat.note} />
        ))}
      </DocStack>
    </DocSection>
  )
}

function Alignment({ m }: { m: WebMessages }) {
  const tiers = [
    { body: m.help_guide_alignment_t3_body(), filled: 3, name: m.help_guide_alignment_t3_name(), tone: 'strong' },
    { body: m.help_guide_alignment_t2_body(), filled: 2, name: m.help_guide_alignment_t2_name(), tone: 'mid' },
    { body: m.help_guide_alignment_t1_body(), filled: 1, name: m.help_guide_alignment_t1_name(), tone: 'weak' },
  ] as const

  return (
    <DocSection
      eyebrow={m.help_guide_alignment_eyebrow()}
      id="alignment"
      lede={m.help_guide_alignment_lede()}
      title={m.help_guide_alignment_heading()}
    >
      <DocGrid columns={3}>
        {tiers.map((tier) => (
          <DocCell key={tier.name}>
            <DocMeter filled={tier.filled} tone={tier.tone} />
            <DocCellTitle>{tier.name}</DocCellTitle>
            <DocCellBody>{tier.body}</DocCellBody>
          </DocCell>
        ))}
      </DocGrid>
      <DocCallout label={m.help_guide_principle_label()}>{m.help_guide_principle_body()}</DocCallout>
    </DocSection>
  )
}

function Paths({ m }: { m: WebMessages }) {
  const rows = [
    { effect: m.help_guide_path1_effect(), filled: 1, fix: m.help_guide_path1_fix(), tone: 'weak', what: m.help_guide_path1_what() },
    { effect: m.help_guide_path2_effect(), filled: 2, fix: m.help_guide_path2_fix(), tone: 'mid', what: m.help_guide_path2_what() },
    { effect: m.help_guide_path3_effect(), filled: 1, fix: m.help_guide_path3_fix(), tone: 'weak', what: m.help_guide_path3_what() },
    { effect: m.help_guide_path4_effect(), filled: 2, fix: m.help_guide_path4_fix(), tone: 'mid', what: m.help_guide_path4_what() },
    { effect: m.help_guide_path5_effect(), filled: 3, fix: m.help_guide_path5_fix(), tone: 'strong', what: m.help_guide_path5_what() },
  ] as const

  return (
    <DocSection
      eyebrow={m.help_guide_paths_eyebrow()}
      id="paths"
      lede={m.help_guide_paths_lede()}
      title={m.help_guide_paths_heading()}
    >
      <DocTable
        headings={[
          m.help_guide_paths_col_what(),
          m.help_guide_paths_col_effect(),
          m.help_guide_paths_col_grade(),
          m.help_guide_paths_col_fix(),
        ]}
      >
        {rows.map((row) => (
          <tr className="border-b border-border last:border-b-0" key={row.what}>
            <th className="w-1/5 px-4 py-4 text-left align-top font-medium text-foreground" scope="row">
              {row.what}
            </th>
            <td className="w-1/3 px-4 py-4 align-top leading-relaxed text-foreground-secondary">{row.effect}</td>
            <td className="px-4 py-4 align-top">
              <DocMeter filled={row.filled} tone={row.tone} />
            </td>
            <td className="px-4 py-4 align-top leading-relaxed text-foreground-secondary">{row.fix}</td>
          </tr>
        ))}
      </DocTable>
    </DocSection>
  )
}

function Fixes({ m }: { m: WebMessages }) {
  const rows = [
    { cause: m.help_guide_fix1_cause(), symptom: m.help_guide_fix1_symptom() },
    { cause: m.help_guide_fix2_cause(), symptom: m.help_guide_fix2_symptom() },
    { cause: m.help_guide_fix3_cause(), symptom: m.help_guide_fix3_symptom() },
    { cause: m.help_guide_fix4_cause(), symptom: m.help_guide_fix4_symptom() },
    { cause: m.help_guide_fix5_cause(), symptom: m.help_guide_fix5_symptom() },
  ]
  return (
    <DocSection
      eyebrow={m.help_guide_fixes_eyebrow()}
      id="fixes"
      lede={m.help_guide_fixes_lede()}
      title={m.help_guide_fixes_heading()}
    >
      <DocStack>
        {rows.map((row) => (
          <div className="grid gap-1 bg-card p-5 md:grid-cols-[16rem_1fr] md:gap-6" key={row.symptom}>
            <p className="m-0 text-sm font-medium text-foreground">{row.symptom}</p>
            <p className="m-0 text-sm leading-relaxed text-foreground-secondary">{row.cause}</p>
          </div>
        ))}
      </DocStack>
    </DocSection>
  )
}

export function PipelineGuide({ m }: { m: WebMessages }) {
  return (
    <>
      <Philosophy m={m} />
      <Steps m={m} />
      <Example m={m} />
      <Alignment m={m} />
      <Paths m={m} />
      <Fixes m={m} />
    </>
  )
}
