import type { PasswordHasher } from './repository.ts'

/** Uses Bun's Argon2id password implementation for the dev account. */
export const bunPasswordHasher: PasswordHasher = {
  async verify(password, hash) {
    try {
      return await Bun.password.verify(password, hash)
    } catch (error) {
      if (error instanceof Error) return false
      return false
    }
  },
}

/** Hashes a password for the one-time local development account seeder. */
export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: 'argon2id', memoryCost: 65_536, timeCost: 3 })
}
