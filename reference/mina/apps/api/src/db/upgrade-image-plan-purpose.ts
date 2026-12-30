import type { Sql } from 'postgres'

/** One-time classification for pre-purpose graphs. Never replace an explicit choice or reorder plan history. */
export async function upgradeImagePlanPurpose(client: Sql) {
  const updated = await client`
    UPDATE agent_plans
    SET plan_graph = jsonb_set(plan_graph, '{imagePurpose}', (
      SELECT to_jsonb((CASE
        WHEN bool_or(entry @> '{"report":{"adjustments":[{"code":"image_planned","params":{"reason":"explicit_edit"}}]}}')
          OR bool_and(entry @> '{"report":{"adjustments":[{"code":"image_planned","params":{"reason":"explicit_remake"}}]}}')
          THEN 'edit'
        WHEN bool_and(coalesce(entry->'identity'->>'renderKey', '') NOT IN ('','identity_anchor','space_anchor','object_anchor'))
          THEN 'supplement'
        ELSE 'batch' END)::text)
      FROM jsonb_array_elements(plan_graph->'items') AS entry
      WHERE NOT (entry @> '{"report":{"adjustments":[{"code":"image_planned","params":{"reason":"missing_inheritance_reference"}}]}}')
    ))
    WHERE chain_key = 'assets.extract' AND jsonb_typeof(plan_graph->'items') = 'array'
      AND plan_graph->>'imagePurpose' IS NULL`
  return updated.count
}
