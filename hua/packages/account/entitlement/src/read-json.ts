/** Host 读取云端 JSON 响应体，不向上传递底层异常或响应片段。 */

/**
 * @param response - 云端响应。
 * @returns 解析结果；`interrupted` 区分传输中断与非法 JSON。
 */
export async function readJsonSafe(response: Response): Promise<{ ok: true; value: unknown } | { ok: false; interrupted: boolean }> {
  let body: string
  try {
    body = await response.text()
  } catch {
    // 响应读取中断不暴露底层异常详情。
    return { ok: false, interrupted: true }
  }
  try {
    return { ok: true, value: JSON.parse(body) }
  } catch {
    // 非法 JSON 不向上传递响应片段。
    return { ok: false, interrupted: false }
  }
}
