/** Plate plugin kit for Hua script, storyboard, and text documents. */
import {
  BlockquoteRules,
  BoldRules,
  CodeRules,
  HeadingRules,
  ItalicRules,
} from '@platejs/basic-nodes'
import {
  BlockquotePlugin,
  BoldPlugin,
  CodePlugin,
  H1Plugin,
  H2Plugin,
  H3Plugin,
  H4Plugin,
  H5Plugin,
  H6Plugin,
  ItalicPlugin,
} from '@platejs/basic-nodes/react'
import { IndentPlugin } from '@platejs/indent/react'
import { BulletedListRules, OrderedListRules } from '@platejs/list'
import { ListPlugin } from '@platejs/list/react'
import { KEYS } from 'platejs'
import { createPlatePlugin, ParagraphPlugin } from 'platejs/react'
import {
  ScriptHeadingElement,
  ScriptMarkerElement,
  ScriptMetaElement,
  ScriptMetaEntryElement,
  ScriptParagraphElement,
  ScriptQuoteElement,
  ScriptRecordElement,
  ScriptSectionElement,
} from './elements.tsx'
import { SCRIPT_MARKER, SCRIPT_META, SCRIPT_META_ENTRY, SCRIPT_RECORD, SCRIPT_SECTION } from './plate-value.ts'
import { ScriptBehaviorPlugin } from './transforms.ts'

const ScriptSectionPlugin = createPlatePlugin({
  key: SCRIPT_SECTION,
  node: { isElement: true },
}).withComponent(ScriptSectionElement)

const ScriptRecordPlugin = createPlatePlugin({
  key: SCRIPT_RECORD,
  node: { isElement: true },
}).withComponent(ScriptRecordElement)

const ScriptMetaPlugin = createPlatePlugin({
  key: SCRIPT_META,
  node: { isElement: true },
}).withComponent(ScriptMetaElement)

const ScriptMetaEntryPlugin = createPlatePlugin({
  key: SCRIPT_META_ENTRY,
  node: { isElement: true },
}).withComponent(ScriptMetaEntryElement)

const ScriptMarkerPlugin = createPlatePlugin({
  key: SCRIPT_MARKER,
  node: { isElement: true, isInline: true, isVoid: true },
}).withComponent(ScriptMarkerElement)

const headingPlugins = [H1Plugin, H2Plugin, H3Plugin, H4Plugin, H5Plugin, H6Plugin].map(plugin =>
  plugin.withComponent(ScriptHeadingElement).configure({
    inputRules: [HeadingRules.markdown()],
    rules: { break: { empty: 'reset' } },
  }),
)

/** Shared Plate plugin kit supporting markdown input rules and protocol script blocks. */
export const DocumentEditorKit = [
  ParagraphPlugin.withComponent(ScriptParagraphElement),
  ScriptSectionPlugin,
  ScriptRecordPlugin,
  ScriptMetaPlugin,
  ScriptMetaEntryPlugin,
  ScriptMarkerPlugin,
  ...headingPlugins,
  BlockquotePlugin.withComponent(ScriptQuoteElement).configure({ inputRules: [BlockquoteRules.markdown()] }),
  BoldPlugin.configure({ inputRules: [BoldRules.markdown()] }),
  ItalicPlugin.configure({ inputRules: [ItalicRules.markdown()] }),
  CodePlugin.configure({ inputRules: [CodeRules.markdown()] }),
  IndentPlugin.configure({
    inject: { targetPlugins: [...KEYS.heading, KEYS.p, KEYS.blockquote] },
    options: { offset: 24 },
  }),
  ListPlugin.configure({
    inputRules: [
      BulletedListRules.markdown({ variant: '-' }),
      BulletedListRules.markdown({ variant: '*' }),
      OrderedListRules.markdown({ variant: '.' }),
    ],
  }),
  ScriptBehaviorPlugin,
]
