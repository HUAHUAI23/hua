import { cloudContract } from './cloud-contract.ts'
import { authContract } from './auth-contract.ts'
import { createFakeCloud } from './fake.ts'

authContract('Cloud fake', () => createFakeCloud().app)
cloudContract('Cloud fake', createFakeCloud)
