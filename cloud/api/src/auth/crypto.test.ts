import { describe, expect, it } from 'bun:test'
import { createOpaqueToken, createUserCode, hashOpaqueToken, matchesPkceChallenge, pkceS256 } from './crypto.ts'

describe('auth cryptography', () => {
  it('creates opaque high-entropy tokens and stores only a one-way digest', () => {
    const token = createOpaqueToken()
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(hashOpaqueToken(token)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashOpaqueToken(token)).not.toBe(token)
  })

  it('creates display codes in the documented unambiguous alphabet', () => {
    for (let index = 0; index < 100; index += 1) {
      expect(createUserCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
    }
  })

  it('matches the RFC 7636 S256 example', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
    expect(pkceS256(verifier)).toBe(challenge)
    expect(matchesPkceChallenge(verifier, challenge)).toBe(true)
    expect(matchesPkceChallenge(`${verifier}x`, challenge)).toBe(false)
  })
})
