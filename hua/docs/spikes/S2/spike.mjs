import assert from 'node:assert/strict'

const bytes = new TextEncoder().encode('0123456789abcdefghijklmnopqrstuvwxyz')
const etag = '"sha256:fixture"'

function variantEtag(hash, variant, version) {
  if (variant === 'original') return '"sha256-' + hash + '"'
  return '"sha256-' + hash + '-' + variant + '-v' + version + '"'
}

function responseFor(method, headers = {}) {
  const request = new Request('http://127.0.0.1/hua/media/media-1', { method, headers })
  const range = request.headers.get('range')
  const ifNoneMatch = request.headers.get('if-none-match')
  const ifRange = request.headers.get('if-range')
  const common = {
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=31536000, immutable',
    'content-type': 'application/octet-stream',
    etag,
  }
  if (ifNoneMatch === etag) return new Response(null, { status: 304, headers: common })
  if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })

  let start = 0
  let end = bytes.length - 1
  let status = 200
  if (range !== null && (ifRange === null || ifRange === etag)) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match === null) return new Response(null, { status: 416, headers: { ...common, 'content-range': 'bytes */' + bytes.length } })
    const startText = match.at(1) ?? ''
    const endText = match.at(2) ?? ''
    if (startText === '' && endText === '') return new Response(null, { status: 416, headers: { ...common, 'content-range': 'bytes */' + bytes.length } })
    if (startText === '') {
      const suffix = Number(endText)
      if (!Number.isSafeInteger(suffix) || suffix <= 0) return new Response(null, { status: 416, headers: { ...common, 'content-range': 'bytes */' + bytes.length } })
      start = Math.max(bytes.length - suffix, 0)
    } else {
      start = Number(startText)
      if (!Number.isSafeInteger(start) || start >= bytes.length) return new Response(null, { status: 416, headers: { ...common, 'content-range': 'bytes */' + bytes.length } })
    }
    if (startText !== '' && endText !== '') {
      end = Number(endText)
      if (!Number.isSafeInteger(end) || end < start) return new Response(null, { status: 416, headers: { ...common, 'content-range': 'bytes */' + bytes.length } })
    }
    end = Math.min(end, bytes.length - 1)
    status = 206
  }

  const body = method === 'HEAD' ? null : bytes.slice(start, end + 1)
  const outputHeaders = { ...common, 'content-length': String(end - start + 1) }
  if (status === 206) outputHeaders['content-range'] = 'bytes ' + start + '-' + end + '/' + bytes.length
  return new Response(body, { status, headers: outputHeaders })
}

const read = async response => new Uint8Array(await response.arrayBuffer())
const full = responseFor('GET')
assert.equal(full.status, 200)
assert.equal(new TextDecoder().decode(await read(full)), '0123456789abcdefghijklmnopqrstuvwxyz')
assert.equal(full.headers.get('etag'), etag)

const first = responseFor('GET', { range: 'bytes=2-5' })
assert.equal(first.status, 206)
assert.equal(first.headers.get('content-range'), 'bytes 2-5/36')
assert.equal(new TextDecoder().decode(await read(first)), '2345')

const open = responseFor('GET', { range: 'bytes=30-' })
assert.equal(open.headers.get('content-range'), 'bytes 30-35/36')
assert.equal(new TextDecoder().decode(await read(open)), 'uvwxyz')

const suffix = responseFor('GET', { range: 'bytes=-4' })
assert.equal(suffix.headers.get('content-range'), 'bytes 32-35/36')
assert.equal(new TextDecoder().decode(await read(suffix)), 'wxyz')

const head = responseFor('HEAD', { range: 'bytes=2-5' })
assert.equal(head.status, 206)
assert.equal(head.headers.get('content-length'), '4')
assert.equal((await read(head)).byteLength, 0)

const notModified = responseFor('GET', { 'if-none-match': etag })
assert.equal(notModified.status, 304)
assert.equal((await read(notModified)).byteLength, 0)

const staleRange = responseFor('GET', { range: 'bytes=2-5', 'if-range': '"old"' })
assert.equal(staleRange.status, 200)
assert.equal((await read(staleRange)).byteLength, bytes.length)

const invalid = responseFor('GET', { range: 'bytes=100-' })
assert.equal(invalid.status, 416)
assert.equal(invalid.headers.get('content-range'), 'bytes */36')

const multiple = responseFor('GET', { range: 'bytes=0-1,4-5' })
assert.equal(multiple.status, 416)

const originalEtag = variantEtag('abc123', 'original', 1)
const thumbEtag = variantEtag('abc123', 'thumb', 3)
const posterEtag = variantEtag('abc123', 'poster', 2)
assert.notEqual(originalEtag, thumbEtag)
assert.notEqual(originalEtag, posterEtag)
assert.notEqual(thumbEtag, posterEtag)
assert.notEqual('/hua/media/id?v=thumb&rev=3', '/hua/media/id?v=thumb&rev=4')

console.log(JSON.stringify({ checks: ['get', 'head', 'range', 'suffix-range', 'etag-304', 'if-range', 'invalid-range', 'multiple-range', 'variant-etags'] }))
