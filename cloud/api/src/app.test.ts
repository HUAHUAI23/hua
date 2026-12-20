import { authContract } from '../test/auth-contract.ts'
import { createAuthFixture } from '../test/auth-fixture.ts'

authContract('Cloud API routes', () => createAuthFixture().app)
