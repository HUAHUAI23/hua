/** 桌面版保存的密钥只能由桌面主进程解密。#1119 提供读取方式之前，命令行在需要密钥时说明原因并停止。 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  CredentialProvider, type CredentialInfo, type CredentialRecordEntry, type CredentialRecordInfo,
} from '@deepseek-ai/dsh-credentials'
import { HarnessError } from '@deepseek-ai/dsh-error'

export const name = 'hua-run-credentials'

/** 需要读取或保存密钥，而命令行还不能使用桌面版的密钥存储。 */
export class HuaRunCredentialsError extends HarnessError {
  constructor() {
    super('命令行目前不能使用桌面版保存的密钥，这个模型需要在桌面版中使用。', 'HUA_RUN_CREDENTIALS_UNAVAILABLE')
  }
}

/** 不读取密文，也不改用其他来源或另存密钥。 */
export class UnavailableCredentials extends CredentialProvider {
  /** 桌面版从未保存过密钥时视为没有配置，由调用方按自己的规则提示。 */
  private read(): Promise<undefined> {
    return existsSync(join(process.env.HUA_HOME ?? '', 'credentials.enc')) ? this.refuse() : Promise.resolve(undefined)
  }

  private refuse(): Promise<never> { return Promise.reject(new HuaRunCredentialsError()) }

  resolve(): Promise<undefined> { return this.read() }
  readRecord(): Promise<undefined> { return this.read() }
  describe(): Promise<CredentialInfo> { return Promise.resolve({ configured: false, writable: false }) }
  describeRecord(): Promise<CredentialRecordInfo> { return Promise.resolve({ configured: false, writable: false }) }
  listRecords(): Promise<readonly CredentialRecordEntry[]> { return Promise.resolve([]) }
  set(): Promise<void> { return this.refuse() }
  unset(): Promise<void> { return this.refuse() }
  modifyRecord(): Promise<undefined> { return this.refuse() }
  deleteRecord(): Promise<void> { return this.refuse() }
}

/**
 * 提供 `credentials` 服务，使依赖它的 Host 插件正常启动。
 * @param ctx - Host 上下文。
 */
export function apply(ctx: Context): void {
  new UnavailableCredentials(ctx)
}
