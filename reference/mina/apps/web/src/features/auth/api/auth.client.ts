import { AccountAuthMethodsSchema, AccountProfileResponseSchema, AuthConfigSchema, AuthResponseSchema, SendSmsCodeResponseSchema } from '@mina/contracts/modules/accounts'
import type { BindPhoneInput, SendPhoneBindingCodeInput, LoginInput, RegisterInput, SendSmsCodeInput, SmsLoginInput, SmsRegisterInput } from '@mina/contracts/modules/accounts'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const getAuthConfig = async () => {
  const response = await apiClient.api.auth.config.$get()
  return readJson(response, AuthConfigSchema)
}

export const loginWithPassword = async (input: LoginInput) => {
  const response = await apiClient.api.auth.login.$post({ json: input }, { init: { credentials: 'include' } })

  return readJson(response, AuthResponseSchema)
}

export const registerWithPassword = async (input: RegisterInput) => {
  const response = await apiClient.api.auth.register.$post({ json: input }, { init: { credentials: 'include' } })

  return readJson(response, AuthResponseSchema)
}

export const sendSmsCode = async (input: SendSmsCodeInput) => {
  const response = await apiClient.api.auth.sms.code.$post({ json: input })
  return readJson(response, SendSmsCodeResponseSchema)
}

export const loginWithSms = async (input: SmsLoginInput) => {
  const response = await apiClient.api.auth.sms.login.$post({ json: input }, { init: { credentials: 'include' } })
  return readJson(response, AuthResponseSchema)
}

export const registerWithSms = async (input: SmsRegisterInput) => {
  const response = await apiClient.api.auth.sms.register.$post({ json: input }, { init: { credentials: 'include' } })
  return readJson(response, AuthResponseSchema)
}

export const getAccountAuthMethods = async () => readJson(await apiClient.api.auth.methods.$get(), AccountAuthMethodsSchema)
export const sendPhoneBindingCode = async (input: SendPhoneBindingCodeInput) =>
  readJson(await apiClient.api.auth.phone.code.$post({ json: input }), SendSmsCodeResponseSchema)
export const bindPhone = async (input: BindPhoneInput) =>
  readJson(await apiClient.api.auth.phone.bind.$post({ json: input }), AccountProfileResponseSchema)

/**
 * Re-establish the `mina_session` cookie from the locally stored
 * token. The token rides in the Authorization header (added by
 * apiClient); the server validates it and re-sets the cookie that
 * browser `<img>` content and websocket requests depend on. Called on
 * boot so a restored session keeps cookie-only requests working.
 */
export const refreshSessionCookie = async () => {
  const response = await apiClient.api.auth.session.$get({}, { init: { credentials: 'include' } })

  return readJson(response, AuthResponseSchema)
}

export const logoutSession = async (): Promise<void> => {
  await apiClient.api.auth.logout.$post({}, { init: { credentials: 'include' } })
}
