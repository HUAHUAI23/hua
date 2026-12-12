import { ChainCatalogResponseSchema, type ChainCatalogResponse } from '@mina/contracts/modules/agent/chain'

import { chainRegistry } from '../chains'

export class AgentChainsService {
  listCatalog(): ChainCatalogResponse {
    return ChainCatalogResponseSchema.parse({
      items: chainRegistry.catalog(),
    })
  }
}
