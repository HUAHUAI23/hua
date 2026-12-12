import { useEffect, useRef } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import type { MembershipImportBatch, MembershipImportBatchList, MembershipImportPreview } from '@mina/contracts/modules/growth'
import { inspectMembershipWorkbook, previewMembershipImport, createMembershipImport, runMembershipImport, getMembershipImport, listMembershipImports } from '../api/membership-import.client'
import { growthKeys } from '../api/growth-keys'

const keys = {
  list: ['admin', 'growth', 'membership-imports'] as const,
  batch: (id: string) => ['admin', 'growth', 'membership-import', id] as const,
}

export function useMembershipImport(enabled: boolean, batchId: string | undefined, selectBatch: (id: string) => void) {
  const client = useQueryClient()
  const submissionKey = useRef(crypto.randomUUID())
  const running = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const inspect = useMutation({ mutationFn: inspectMembershipWorkbook })
  const preview = useMutation({
    mutationFn: ({ file, tierId, worksheet }: { file: File; tierId: string; worksheet: string }) => previewMembershipImport(file, tierId, worksheet),
    onSuccess: () => { submissionKey.current = crypto.randomUUID() },
  })
  const history = useInfiniteQuery({ queryKey: keys.list, queryFn: ({ pageParam, signal }) => listMembershipImports(pageParam, signal),
    initialPageParam: undefined as string | undefined, getNextPageParam: page => page.nextCursor, enabled, refetchOnWindowFocus: false })
  const batch = useQuery({ queryKey: keys.batch(batchId ?? ''), queryFn: ({ signal }) => getMembershipImport(batchId!, signal), enabled: enabled && Boolean(batchId), staleTime: 30_000, refetchOnWindowFocus: false })
  const writeBatch = (result: MembershipImportBatch) => {
    client.setQueryData(keys.batch(result.id), result)
    client.setQueryData<InfiniteData<MembershipImportBatchList>>(keys.list, current => current ? {
      ...current, pages: current.pages.map(page => ({ ...page, items: page.items.map(item => item.id === result.id ? { id: result.id, tierName: result.tierName, status: result.status, totalRows: result.totalRows, grantedRows: result.grantedRows, problemRows: result.problemRows, createdAt: result.createdAt } : item) })),
    } : current)
  }
  const execute = useMutation({
    mutationFn: async (input: MembershipImportPreview | string) => {
      if (running.current) return
      running.current = true
      try {
        let current = typeof input === 'string' ? await getMembershipImport(input) : await createMembershipImport({
          idempotencyKey: submissionKey.current, tierId: input.tierId,
          rows: input.rows.flatMap(row => !row.issue && row.months !== null ? [{ rowNumber: row.rowNumber, phone: row.phone, months: row.months }] : []),
        })
        writeBatch(current)
        if (mounted.current) selectBatch(current.id)
        while (current.status === 'processing' && mounted.current) {
          current = await runMembershipImport(current.id)
          writeBatch(current)
        }
        // Counts and membership screens are the only other views this action changes.
        await Promise.all([client.invalidateQueries({ queryKey: keys.list }), client.invalidateQueries({ queryKey: growthKeys.tiers() }), client.invalidateQueries({ queryKey: growthKeys.members() })])
        return current
      } finally { running.current = false }
    },
  })
  return { inspect, preview, history, batch, execute }
}
