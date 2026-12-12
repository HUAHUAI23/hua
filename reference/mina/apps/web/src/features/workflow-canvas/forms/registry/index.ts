import { imageClientModelSpecs } from './image-specs'
import { replaceClientModels } from './client-model-registry'
import { videoClientModelSpecs } from './video-specs'

export const allClientModelSpecs = [...imageClientModelSpecs, ...videoClientModelSpecs] as const

replaceClientModels(allClientModelSpecs)
