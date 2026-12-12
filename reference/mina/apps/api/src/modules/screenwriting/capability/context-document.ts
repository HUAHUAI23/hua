import type { ScriptDocumentType } from '@mina/contracts/modules/screenwriting'

export interface ScriptContextDocument {
  contentFormat?: 'freeform' | undefined
  bodySectionId?: string | undefined
  content: string
  docType: ScriptDocumentType
  episodeNumber?: number
  id?: string
}
