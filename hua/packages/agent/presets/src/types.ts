/** 仅向设置返回名称、来源与操作标识，不传输本地路径和技能正文。 */
export interface InstalledSkill {
  id: string
  name: string
  source: 'hua' | 'user' | 'project'
  enabled: boolean
}

/** 密钥仅从设置发往 Host，服务配置只留引用。 */
export interface McpInstall {
  name: string
  transport: 'stdio' | 'streamable-http'
  endpoint: string
  args: string[]
  variable: string
  secret: string
}
