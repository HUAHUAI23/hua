/**
 * Redaction for text an upstream wrote, before any of it is shown to a person or stored where they
 * can read it. Pure string work with no imports, so the fetch wrapper that scrubs error bodies and
 * the failure classifier can both use it. See `upstream-failure.ts` for what is kept and why.
 */

export const UPSTREAM_MESSAGE_MAX_CHARS = 500
export const REDACTION_MASK = '***'
const MASK = REDACTION_MASK

const MIN_SECRET_FRAGMENT = 8

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const CREDENTIAL_ASSIGNMENT = /((?<![\w-])(?:api[_-]?key|apikey|access[_-]?key(?:[_-]?id)?|secret(?:[_-]?access)?[_-]?key|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|authorization|password|passwd|signature|x-amz-[a-z-]+|x-goog-api-key|key)\s*["']?\s*[:=]\s*["']?)(?!\*\*\*)[^\s"'&,;)}\]]+/gi
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi
const PREFIXED_TOKEN = /\b(?:sk|pk|rk|ak|sess)-[A-Za-z0-9_-]{6,}[A-Za-z0-9_.*-]*|\bAKLT[A-Za-z0-9_-]{8,}|\bAKIA[A-Z0-9]{12,}|\bAIza[0-9A-Za-z_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abpr]-[A-Za-z0-9-]{10,}/g
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g
const DATA_URL = /\bdata:[\w.+-]+\/[\w.+-]+(?:;[\w=.+-]+)*,[^\s"'<>)]*/gi
const URL_QUERY = /(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi
/** Long runs mixing upper case, lower case and digits read as keys; hex request ids never mix cases. */
const MIXED_TOKEN = /[A-Za-z0-9_+/=-]{28,}/g
const looksLikeSecret = (token: string): boolean => /[A-Z]/.test(token) && /[a-z]/.test(token) && /\d/.test(token)
const WEB_PAGE = /<\s*(?:!doctype|html|head|body|script|div|title)\b/i

/**
 * Removes secrets from `text`. `secrets` are the values this call was made with (its API key, an
 * access key pair); any fragment of them at least {@link MIN_SECRET_FRAGMENT} characters long is
 * masked too, since upstreams like to echo a key's first and last characters.
 */
export function redactUpstreamText(text: string, secrets: readonly (string | undefined)[] = []): string {
  let result = text
  const known = secrets.filter((secret): secret is string => typeof secret === 'string' && secret.trim().length >= 6)
    .map(secret => secret.trim()).sort((left, right) => right.length - left.length)
  for (const secret of known) result = result.replace(new RegExp(escapeRegExp(secret), 'g'), MASK)
  if (known.length) {
    result = result.replace(/[A-Za-z0-9_.+/=-]{8,}/g, (token) => {
      const bare = token.replace(/^[._+/=-]+|[._+/=-]+$/g, '')
      return bare.length >= MIN_SECRET_FRAGMENT && known.some(secret => secret.includes(bare)) ? token.replace(bare, MASK) : token
    })
  }
  return result
    .replace(DATA_URL, (match) => `${match.slice(0, match.indexOf(',') + 1)}…`)
    .replace(URL_QUERY, '$1?…')
    .replace(BEARER, `$1 ${MASK}`)
    .replace(CREDENTIAL_ASSIGNMENT, `$1${MASK}`)
    .replace(PREFIXED_TOKEN, MASK)
    .replace(JWT, MASK)
    .replace(MIXED_TOKEN, (token) => looksLikeSecret(token) ? MASK : token)
}

/** One readable line: no control characters, no web page, bounded. */
export function safeUpstreamMessage(text: string | undefined, secrets: readonly (string | undefined)[] = []): string | undefined {
  if (!text?.trim() || WEB_PAGE.test(text)) return undefined
  // eslint-disable-next-line no-control-regex
  const line = redactUpstreamText(text, secrets).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!line) return undefined
  return line.length > UPSTREAM_MESSAGE_MAX_CHARS ? `${line.slice(0, UPSTREAM_MESSAGE_MAX_CHARS - 1)}…` : line
}

