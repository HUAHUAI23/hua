/** 画廊版本键中的输出索引从 0 开始，Agent 回复从 1 开始。 */
export function expectedVersionReply(nodeId: string, key: string | null): string {
  const version = /^task:(.+):(\d+)$/.exec(key ?? '')
  if (!version) throw new Error(`Invalid task version key: ${key}`)
  return `已感知到第 2 镜（${nodeId}）的当前生效版本已切换为：Task ${version[1]}, output ${Number(version[2]) + 1}。`
}
