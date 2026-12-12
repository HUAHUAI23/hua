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
import { createPlatePlugin, ParagraphPlugin, PlateLeaf } from 'platejs/react'

import {
  ScriptParagraphElement, ScriptHeadingElement, ScriptQuoteElement,
  ScriptMarkerElement,
  ScriptMetaElement,
  ScriptMetaEntryElement,
  ScriptRecordElement,
  ScriptSectionElement,
} from './elements/script-elements'
import { ScriptBehaviorPlugin } from './script-transforms'
import { SCRIPT_MARKER, SCRIPT_META, SCRIPT_META_ENTRY, SCRIPT_RECORD, SCRIPT_SECTION } from './script-value'

/**
 * 剧本编辑器的插件装配。只装剧本用得上的东西——没有表格、媒体、数学公式，
 * 因为剧本文档的协议里没有它们，装进来只会给序列化增加无法回写的节点类型。
 */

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

/** 标记是内联 void：它有语义、没有可编辑的正文，删就整枚删掉。 */
const ScriptMarkerPlugin = createPlatePlugin({
  key: SCRIPT_MARKER,
  node: { isElement: true, isInline: true, isVoid: true },
}).withComponent(ScriptMarkerElement)

const headingPlugins = [H1Plugin, H2Plugin, H3Plugin, H4Plugin, H5Plugin, H6Plugin].map((plugin) =>
  plugin.withComponent(ScriptHeadingElement).configure({
    inputRules: [HeadingRules.markdown()],
    rules: { break: { empty: 'reset' } },
  }))

/**
 * 输入即转换：敲 `## ` 出标题、`- ` 出列表、`**x**` 变粗体——markdown 在这里是
 * 输入法，不是留在正文里的字符。这正是自研 textarea 做不到的那一半。
 */
export const ScriptEditorKit = [
  createPlatePlugin({ key: 'scriptAssistantSelection', node: { isLeaf: true, isDecoration: true } }).withComponent((props) =>
    <PlateLeaf {...props} attributes={{ ...props.attributes, 'data-script-ai-selection': true }} className="rounded-xs bg-primary/20" />),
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
