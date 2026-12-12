import type { Context } from 'hono'
import { getConnInfo } from 'hono/bun'
import { isIP } from 'node:net'

export interface RequestClientContext {
  city?: string
  country?: string
  ipAddress?: string
  region?: string
  userAgent?: string
}

const headerValue = (c: Context, name: string): string | undefined => {
  const value = c.req.header(name)?.trim()
  return value ? value : undefined
}

const forwardedClientIp = (value: string | undefined, trustedProxyHops: number): string | undefined => {
  const hops = value?.split(',').map((item) => item.trim()).filter(Boolean) ?? []
  if (hops.length === 0) {
    return undefined
  }
  // XFF excludes the directly connected proxy. Count trusted hops from the right.
  const candidateIndex = hops.length - trustedProxyHops
  if (candidateIndex < 0) return undefined
  return hops[candidateIndex]
}

export const normalizeClientIp = (input: string | undefined): string | undefined => {
  if (!input) return undefined
  const ip = input.trim().toLowerCase()
  if (!isIP(ip) || ip.includes('%')) return undefined
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7)
  if (isIP(ip) === 4) return ip
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1)
  const mapped = canonical.match(/^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/)
  if (mapped) {
    const high = parseInt(mapped[1]!, 16)
    const low = parseInt(mapped[2]!, 16)
    return [high >> 8, high & 255, low >> 8, low & 255].join('.')
  }
  return canonical
}

const peerIp = (c: Context): string | undefined => {
  try { return normalizeClientIp(getConnInfo(c).remote.address) } catch { return undefined }
}

export const getRequestClientContext = (c: Context): RequestClientContext => {
  const userAgent = headerValue(c, 'User-Agent')
  const remoteIp = peerIp(c)
  if (!c.get('trustProxyHeaders')) {
    return {
      ...(remoteIp ? { ipAddress: remoteIp } : {}),
      ...(userAgent ? { userAgent } : {}),
    }
  }

  const city = headerValue(c, 'CF-IPCity') ?? headerValue(c, 'X-Mina-Client-City')
  const country = headerValue(c, 'CF-IPCountry') ?? headerValue(c, 'X-Mina-Client-Country')
  const trustedProxyHops = c.get('trustedProxyHops')
  const forwarded = headerValue(c, 'X-Forwarded-For')
  const ipAddress = normalizeClientIp(forwarded
    ? forwardedClientIp(forwarded, trustedProxyHops)
    : headerValue(c, 'CF-Connecting-IP') ?? headerValue(c, 'X-Real-IP')) ?? remoteIp
  const region = headerValue(c, 'CF-Region') ?? headerValue(c, 'X-Mina-Client-Region')
  return {
    ...(city ? { city } : {}),
    ...(country ? { country } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    ...(region ? { region } : {}),
    ...(userAgent ? { userAgent } : {}),
  }
}
