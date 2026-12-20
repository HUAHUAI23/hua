import { authContract } from './auth-contract.ts'
import { createFakeCloud } from './fake.ts'

authContract('Cloud fake', () => createFakeCloud().app)
