/** 凭据错误只公开稳定错误码和恢复指引。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-typert-protocol'

const KEYCHAIN_ERROR_MESSAGES = {
  HUA_KEYCHAIN_DESKTOP_DIRECTORY: '这个数据目录的密钥由桌面版保存，请在本版本使用单独的数据目录。',
  HUA_KEYCHAIN_WEB_DIRECTORY: '这个数据目录的密钥由浏览器版保存，请在本版本使用单独的数据目录。',
  HUA_KEYCHAIN_SETUP_REQUIRED: '尚未设置凭据保护。请登录浏览器版，在 /auth 查看主密钥设置后保存密钥。',
  HUA_KEYCHAIN_RECOVERY_REQUIRED: '凭据读写已停止。请恢复原钥匙串并授权，或恢复原主密钥文件和权限，再检查密文及来源记录。',
  HUA_KEYCHAIN_DESKTOP_CLI_UNAVAILABLE: '命令行目前不能使用桌面版保存的密钥。请使用桌面版安装的 dsh，在桌面版设置的 AI 服务中打开「允许命令行使用已保存的密钥」，解锁并授权系统钥匙串后退出桌面版再试。',
  HUA_KEYCHAIN_CLI_UNAVAILABLE: '命令行缺少可用凭据。请先在浏览器版配置密钥，并使用相同的数据目录和系统用户。',
  HUA_KEYCHAIN_STORAGE_UNAVAILABLE: 'System secure storage is unavailable.',
  HUA_KEYCHAIN_DOCUMENT_INVALID: 'The encrypted credential document is invalid.',
  HUA_KEYCHAIN_CIPHERTEXT_INVALID: 'The encrypted credential document cannot be decrypted.',
  HUA_KEYCHAIN_OPERATION_FAILED: 'The credential operation failed.',
} as const

/** Stable failures raised by `@hua/credentials-keychain`. */
export type HuaKeychainErrorCode = keyof typeof KEYCHAIN_ERROR_MESSAGES

/**
 * Failure messages exclude plaintext, ciphertext and native exception details. A Remote method that lets this error
 * propagate, such as `connections.upsert` saving a key, delivers its `code` to the Client unchanged.
 */
export class HuaKeychainError extends HarnessError {
  override readonly code: HuaKeychainErrorCode
  /** Lets the Typert Gateway carry `code` across the Remote wire instead of `gateway/internal`. */
  readonly isDSHRemoteError: true = true
  /** No details: the Client acts on `code` alone. */
  readonly details: Readonly<Record<string, never>> = {}

  constructor(code: HuaKeychainErrorCode) {
    super(KEYCHAIN_ERROR_MESSAGES[code], code)
    this.name = 'HuaKeychainError'
    this.code = code
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 浏览器和命令行不能操作桌面版的密文。 */
    HUA_KEYCHAIN_DESKTOP_DIRECTORY: {}
    /** 桌面版不能操作浏览器版的凭据目录。 */
    HUA_KEYCHAIN_WEB_DIRECTORY: {}
    /** 浏览器版尚未授权创建文件主密钥。 */
    HUA_KEYCHAIN_SETUP_REQUIRED: {}
    /** 已有密文、主密钥或来源不可用，必须恢复后才能继续。 */
    HUA_KEYCHAIN_RECOVERY_REQUIRED: {}
    /** 桌面版命令行未获授权或无法访问原密钥。 */
    HUA_KEYCHAIN_DESKTOP_CLI_UNAVAILABLE: {}
    /** 非交互命令行没有可用凭据。 */
    HUA_KEYCHAIN_CLI_UNAVAILABLE: {}
    /** Electron secure storage is unavailable, timed out or was denied, for example at a macOS keychain prompt. */
    HUA_KEYCHAIN_STORAGE_UNAVAILABLE: {}
    /** The encrypted credential document is invalid. */
    HUA_KEYCHAIN_DOCUMENT_INVALID: {}
    /** The encrypted credential document cannot be decrypted. */
    HUA_KEYCHAIN_CIPHERTEXT_INVALID: {}
    /** A credential read or write failed. */
    HUA_KEYCHAIN_OPERATION_FAILED: {}
  }
}
