/** Rewrite an Electron ASAR header to remove one packaged module without repacking the payload. */

import { createReadStream, createWriteStream } from 'node:fs'
import { open, rename, unlink } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'

function align4(length) {
  return length + ((4 - (length % 4)) % 4)
}

function encodeStringPickle(text) {
  const utf8 = Buffer.from(text, 'utf8')
  const alignedUtf8 = align4(utf8.length)
  const payloadSize = 4 + alignedUtf8
  const buffer = Buffer.alloc(4 + payloadSize)
  buffer.writeUInt32LE(payloadSize, 0)
  buffer.writeUInt32LE(utf8.length, 4)
  utf8.copy(buffer, 8)
  return buffer
}

function encodeUInt32Pickle(value) {
  const buffer = Buffer.alloc(8)
  buffer.writeUInt32LE(4, 0)
  buffer.writeUInt32LE(value, 4)
  return buffer
}

async function readAsarHeader(archivePath) {
  const handle = await open(archivePath, 'r')
  try {
    const sizeBuf = Buffer.alloc(8)
    const sizeRead = await handle.read(sizeBuf, 0, 8, 0)
    if (sizeRead.bytesRead !== 8) throw new Error(`asar: unable to read header size from ${archivePath}`)
    const headerSize = sizeBuf.readUInt32LE(4)
    const headerBuf = Buffer.alloc(headerSize)
    const headerRead = await handle.read(headerBuf, 0, headerSize, 8)
    if (headerRead.bytesRead !== headerSize) throw new Error(`asar: unable to read header from ${archivePath}`)
    const stringLength = headerBuf.readUInt32LE(4)
    const headerJson = headerBuf.subarray(8, 8 + stringLength).toString('utf8')
    return { header: JSON.parse(headerJson), payloadOffset: 8 + headerSize }
  } finally {
    await handle.close()
  }
}

function deletePackageNode(rootFiles, segments) {
  let cursor = rootFiles
  for (let index = 0; index < segments.length - 1; index += 1) {
    const next = cursor?.[segments[index]]
    if (!next || typeof next !== 'object' || !next.files) return false
    cursor = next.files
  }
  const leaf = segments.at(-1)
  if (!leaf || !cursor || !Object.hasOwn(cursor, leaf)) return false
  delete cursor[leaf]
  return true
}

/**
 * Remove a package directory entry from a disposable ASAR archive's header while preserving all other payload offsets.
 * @param {string} archivePath Absolute path to the disposable `app.asar` file.
 * @param {string} packageName Bare npm package name (for example `@hua/hua-base`).
 * @returns {Promise<number>} Number of matching package entries removed across `dsh/node_modules` and `node_modules`.
 */
export async function removePackageFromAsar(archivePath, packageName) {
  const { header, payloadOffset } = await readAsarHeader(archivePath)
  const packageSegments = packageName.split('/')
  let removed = 0
  for (const prefix of [['dsh', 'node_modules'], ['node_modules']]) {
    if (deletePackageNode(header.files, [...prefix, ...packageSegments])) removed += 1
  }
  if (removed === 0) {
    throw new Error(`asar: ${archivePath} does not contain ${packageName} under dsh/node_modules or node_modules`)
  }
  const headerBuf = encodeStringPickle(JSON.stringify(header))
  const sizeBuf = encodeUInt32Pickle(headerBuf.length)
  const tempPath = `${archivePath}.tmp-${String(process.pid)}`
  try {
    const output = createWriteStream(tempPath)
    output.write(sizeBuf)
    output.write(headerBuf)
    await pipeline(createReadStream(archivePath, { start: payloadOffset }), output)
    await rename(tempPath, archivePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
  return removed
}
