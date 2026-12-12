import {
  StyleLibraryAdminInputSchema,
  StyleLibraryAdminListResponseSchema,
  StyleLibraryDeleteResponseSchema,
  StyleLibraryResponseSchema,
  StyleLibraryTagResponseSchema,
  StyleLibraryTagsResponseSchema,
  type StyleLibraryAdminInput,
  type StyleLibraryTagAdminInput,
} from '@mina/contracts/modules/style-library'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const listAdminStyleLibrary = async () => readJson(await apiClient.api['style-library'].admin.list.$get({}), StyleLibraryAdminListResponseSchema)
export const createAdminStyleTemplate = async (input: StyleLibraryAdminInput) => readJson(await apiClient.api['style-library'].admin.$post({ json: StyleLibraryAdminInputSchema.parse(input) }), StyleLibraryResponseSchema)
export const updateAdminStyleTemplate = async (templateId: string, input: StyleLibraryAdminInput) => readJson(await apiClient.api['style-library'].admin[':templateId'].$put({ param: { templateId }, json: StyleLibraryAdminInputSchema.parse(input) }), StyleLibraryResponseSchema)
export const archiveAdminStyleTemplate = async (templateId: string) => readJson(await apiClient.api['style-library'].admin[':templateId'].$delete({ param: { templateId } }), StyleLibraryDeleteResponseSchema)
export const permanentlyDeleteAdminStyleTemplate = async (templateId: string) => readJson(await apiClient.api['style-library'].admin[':templateId'].permanent.$delete({ param: { templateId } }), StyleLibraryDeleteResponseSchema)
export const listAdminStyleTags = async () => readJson(await apiClient.api['style-library'].admin.tags.$get({}), StyleLibraryTagsResponseSchema)
export const createAdminStyleTag = async (input: StyleLibraryTagAdminInput) => readJson(await apiClient.api['style-library'].admin.tags.$post({ json: input }), StyleLibraryTagResponseSchema)
export const updateAdminStyleTag = async (tagId: string, input: StyleLibraryTagAdminInput) => readJson(await apiClient.api['style-library'].admin.tags[':tagId'].$put({ param: { tagId }, json: input }), StyleLibraryTagResponseSchema)
export const deleteAdminStyleTag = async (tagId: string) => readJson(await apiClient.api['style-library'].admin.tags[':tagId'].$delete({ param: { tagId } }), StyleLibraryDeleteResponseSchema)
