-- Current knowledge database rules installed after db:push.
-- Tables, columns, indexes and checks live in knowledge-schema.ts.
-- Reapplying these definitions preserves data and administrator settings.

CREATE OR REPLACE FUNCTION knowledge_deny_revision_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Knowledge history is append-only: %', TG_TABLE_NAME USING ERRCODE = '23514';
END $$;

CREATE OR REPLACE FUNCTION knowledge_validate_source_span() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_text text; BEGIN
  SELECT extracted_text INTO STRICT source_text FROM knowledge_document_versions WHERE id = NEW.document_version_id;
  IF substring(source_text FROM NEW.char_start + 1 FOR NEW.char_end - NEW.char_start) IS DISTINCT FROM NEW.quote
    OR encode(sha256(convert_to(NEW.quote, 'UTF8')), 'hex') <> NEW.quote_hash THEN
    RAISE EXCEPTION 'Source span does not match the original text' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_validate_document_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF encode(sha256(convert_to(NEW.extracted_text, 'UTF8')), 'hex') <> NEW.text_hash THEN
    RAISE EXCEPTION 'Document text hash mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_protect_binding_secret() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Binding history is protected' USING ERRCODE = '23514'; END IF;
  IF (to_jsonb(OLD) - 'revoked_at') IS DISTINCT FROM (to_jsonb(NEW) - 'revoked_at')
    OR OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'Only one-way binding revocation is allowed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_guard_manifest_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE release_key text; release_state text; BEGIN
  release_key := CASE WHEN TG_OP = 'DELETE' THEN OLD.release_id ELSE NEW.release_id END;
  IF TG_OP = 'UPDATE' AND OLD.release_id <> NEW.release_id THEN
    RAISE EXCEPTION 'Manifest ownership cannot change' USING ERRCODE = '23514';
  END IF;
  SELECT status INTO STRICT release_state FROM knowledge_releases WHERE id = release_key FOR UPDATE;
  IF release_state <> 'draft' THEN RAISE EXCEPTION 'Manifest is frozen' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_guard_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.manifest_hash IS DISTINCT FROM OLD.manifest_hash OR NEW.policy_version_id IS DISTINCT FROM OLD.policy_version_id OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.status = 'draft') THEN
    RAISE EXCEPTION 'Frozen release cannot be edited or unfrozen' USING ERRCODE = '23514';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.status <> 'revoked' OR NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'Revocation is irreversible' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_validate_manifest_endpoints() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE release_key text; BEGIN
  release_key := CASE WHEN TG_OP = 'DELETE' THEN OLD.release_id ELSE NEW.release_id END;
  IF EXISTS (
    SELECT 1 FROM knowledge_release_relations member
    JOIN knowledge_relation_versions rv ON rv.id = member.relation_version_id
    JOIN knowledge_relations relation ON relation.id = rv.relation_id
    LEFT JOIN knowledge_release_entities src ON src.release_id = member.release_id AND src.entity_version_id = rv.from_version_id
    LEFT JOIN knowledge_release_entities dst ON dst.release_id = member.release_id AND dst.entity_version_id = rv.to_version_id
    WHERE member.release_id = release_key AND (src.entity_id IS NULL OR dst.entity_id IS NULL OR relation.type = 'supersedes')
  ) THEN RAISE EXCEPTION 'Manifest relation endpoints must match release members' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION knowledge_validate_lab_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.planning_profile_version_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM knowledge_model_profile_versions v JOIN knowledge_model_profiles p ON p.id=v.profile_id
    WHERE v.id=NEW.planning_profile_version_id AND p.purpose='planning'
  ) OR NEW.reranking_profile_version_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM knowledge_model_profile_versions v JOIN knowledge_model_profiles p ON p.id=v.profile_id
    WHERE v.id=NEW.reranking_profile_version_id AND p.purpose='reranking'
  ) THEN
    RAISE EXCEPTION 'Retrieval model bindings require the matching purpose' USING ERRCODE = '23514';
  END IF;
  IF NEW.lab_run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM knowledge_evaluation_runs WHERE id = NEW.lab_run_id AND kind = 'lab') THEN
    RAISE EXCEPTION 'Lab binding requires a lab evaluation run' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_protect_job_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.kind, NEW.target_id, NEW.input_snapshot, NEW.idempotency_key, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.kind, OLD.target_id, OLD.input_snapshot, OLD.idempotency_key, OLD.created_at) THEN
    RAISE EXCEPTION 'Knowledge task inputs are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_protect_job_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.job_id, NEW.item_key, NEW.input_hash)
     IS DISTINCT FROM ROW(OLD.id, OLD.job_id, OLD.item_key, OLD.input_hash) THEN
    RAISE EXCEPTION 'Knowledge task unit identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'succeeded' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Completed knowledge task units are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_protect_platform_call() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.job_id, NEW.purpose, NEW.binding_version_id, NEW.request_key, NEW.model_profile_version_id, NEW.input_hash, NEW.reserved_usd)
     IS DISTINCT FROM ROW(OLD.id, OLD.job_id, OLD.purpose, OLD.binding_version_id, OLD.request_key, OLD.model_profile_version_id, OLD.input_hash, OLD.reserved_usd) THEN
    RAISE EXCEPTION 'Knowledge call identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'succeeded' AND ROW(NEW.state, NEW.result_json, NEW.input_tokens, NEW.output_tokens, NEW.cost_estimate, NEW.usage_source, NEW.provider_request_id, NEW.cost_reconciled_at, NEW.cost_reconciled_by, NEW.cost_reconciliation)
     IS DISTINCT FROM ROW(OLD.state, OLD.result_json, OLD.input_tokens, OLD.output_tokens, OLD.cost_estimate, OLD.usage_source, OLD.provider_request_id, OLD.cost_reconciled_at, OLD.cost_reconciled_by, OLD.cost_reconciliation) THEN
    RAISE EXCEPTION 'Completed knowledge call receipt is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_protect_import_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.document_version_id, NEW.job_id, NEW.extraction_profile_version_id, NEW.candidate_batch, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.document_version_id, OLD.job_id, OLD.extraction_profile_version_id, OLD.candidate_batch, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Knowledge import inputs are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_protect_candidate_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.import_id, NEW.temporary_key, NEW.kind)
     IS DISTINCT FROM ROW(OLD.id, OLD.import_id, OLD.temporary_key, OLD.kind) THEN
    RAISE EXCEPTION 'Knowledge candidate identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.decision = 'accepted' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Accepted knowledge candidates are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_protect_candidate_lineage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.created_by_restructure_id IS NOT NULL OR OLD.superseded_by_restructure_id IS NOT NULL THEN
      RAISE EXCEPTION 'Restructured knowledge candidate history is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.created_by_restructure_id IS DISTINCT FROM OLD.created_by_restructure_id OR (OLD.superseded_by_restructure_id IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
      RAISE EXCEPTION 'Restructured knowledge candidate history is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.created_by_restructure_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM knowledge_candidate_restructures op WHERE op.id=NEW.created_by_restructure_id AND NEW.id = ANY(op.output_candidate_ids)) THEN
    RAISE EXCEPTION 'Candidate is not an output of this restructure' USING ERRCODE = '23514';
  END IF;
  IF NEW.superseded_by_restructure_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM knowledge_candidate_restructures op WHERE op.id=NEW.superseded_by_restructure_id AND NEW.id = ANY(op.source_candidate_ids)) THEN
    RAISE EXCEPTION 'Candidate is not a source of this restructure' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION knowledge_validate_restructure_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM knowledge_import_candidates WHERE import_id=NEW.import_id AND id = ANY(NEW.source_candidate_ids) AND superseded_by_restructure_id=NEW.id) <> cardinality(NEW.source_candidate_ids)
    OR (SELECT count(*) FROM knowledge_import_candidates WHERE import_id=NEW.import_id AND id = ANY(NEW.output_candidate_ids) AND created_by_restructure_id=NEW.id) <> cardinality(NEW.output_candidate_ids) THEN
    RAISE EXCEPTION 'Candidate restructure must commit all sources and outputs atomically' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION knowledge_guard_manifest_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.manifest_json IS DISTINCT FROM OLD.manifest_json THEN
    RAISE EXCEPTION 'Release manifest snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DO $$ DECLARE target text; BEGIN
  FOREACH target IN ARRAY ARRAY[
    'knowledge_base_versions', 'knowledge_document_versions', 'knowledge_source_spans',
    'knowledge_entity_versions', 'knowledge_projections', 'knowledge_entity_sources',
    'knowledge_relation_versions', 'knowledge_relation_evidence', 'knowledge_review_events',
    'knowledge_audit_events', 'knowledge_model_profile_versions', 'knowledge_embedding_spaces',
    'knowledge_policy_versions', 'knowledge_release_events', 'knowledge_evaluation_case_versions'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS immutable_history ON %I', target);
    EXECUTE format('CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION knowledge_deny_revision_mutation()', target);
  END LOOP;
  FOREACH target IN ARRAY ARRAY['knowledge_context_snapshots', 'knowledge_run_bindings', 'knowledge_embeddings'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS immutable_snapshot ON %I', target);
    EXECUTE format('CREATE TRIGGER immutable_snapshot BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION knowledge_deny_revision_mutation()', target);
  END LOOP;
END $$;

DO $$ DECLARE target text; BEGIN
  FOREACH target IN ARRAY ARRAY['knowledge_release_bases', 'knowledge_release_entities', 'knowledge_release_relations'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS frozen_manifest ON %I', target);
    EXECUTE format('CREATE TRIGGER frozen_manifest BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION knowledge_guard_manifest_member()', target);
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS valid_source_span ON knowledge_source_spans;
CREATE TRIGGER valid_source_span BEFORE INSERT ON knowledge_source_spans FOR EACH ROW EXECUTE FUNCTION knowledge_validate_source_span();

DROP TRIGGER IF EXISTS valid_document_text ON knowledge_document_versions;
CREATE TRIGGER valid_document_text BEFORE INSERT ON knowledge_document_versions FOR EACH ROW EXECUTE FUNCTION knowledge_validate_document_text();

DROP TRIGGER IF EXISTS immutable_binding_secret ON knowledge_platform_binding_versions;
CREATE TRIGGER immutable_binding_secret BEFORE UPDATE OR DELETE ON knowledge_platform_binding_versions FOR EACH ROW EXECUTE FUNCTION knowledge_protect_binding_secret();

DROP TRIGGER IF EXISTS frozen_release ON knowledge_releases;
CREATE TRIGGER frozen_release BEFORE UPDATE ON knowledge_releases FOR EACH ROW EXECUTE FUNCTION knowledge_guard_release();

DROP TRIGGER IF EXISTS manifest_relation_endpoints ON knowledge_release_relations;
CREATE CONSTRAINT TRIGGER manifest_relation_endpoints AFTER INSERT OR UPDATE OR DELETE ON knowledge_release_relations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_validate_manifest_endpoints();

DROP TRIGGER IF EXISTS manifest_entity_endpoints ON knowledge_release_entities;
CREATE CONSTRAINT TRIGGER manifest_entity_endpoints AFTER INSERT OR UPDATE OR DELETE ON knowledge_release_entities DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_validate_manifest_endpoints();

DROP TRIGGER IF EXISTS valid_lab_binding ON knowledge_run_bindings;
CREATE TRIGGER valid_lab_binding BEFORE INSERT ON knowledge_run_bindings FOR EACH ROW EXECUTE FUNCTION knowledge_validate_lab_binding();

DROP TRIGGER IF EXISTS immutable_job_inputs ON knowledge_jobs;
CREATE TRIGGER immutable_job_inputs BEFORE UPDATE ON knowledge_jobs FOR EACH ROW EXECUTE FUNCTION knowledge_protect_job_inputs();

DROP TRIGGER IF EXISTS immutable_job_checkpoint ON knowledge_job_items;
CREATE TRIGGER immutable_job_checkpoint BEFORE UPDATE ON knowledge_job_items FOR EACH ROW EXECUTE FUNCTION knowledge_protect_job_checkpoint();

DROP TRIGGER IF EXISTS immutable_platform_call ON knowledge_platform_calls;
CREATE TRIGGER immutable_platform_call BEFORE UPDATE ON knowledge_platform_calls FOR EACH ROW EXECUTE FUNCTION knowledge_protect_platform_call();

DROP TRIGGER IF EXISTS immutable_import_inputs ON knowledge_imports;
CREATE TRIGGER immutable_import_inputs BEFORE UPDATE ON knowledge_imports FOR EACH ROW EXECUTE FUNCTION knowledge_protect_import_inputs();

DROP TRIGGER IF EXISTS immutable_candidate_identity ON knowledge_import_candidates;
CREATE TRIGGER immutable_candidate_identity BEFORE UPDATE ON knowledge_import_candidates FOR EACH ROW EXECUTE FUNCTION knowledge_protect_candidate_identity();

DROP TRIGGER IF EXISTS immutable_restructure ON knowledge_candidate_restructures;
CREATE TRIGGER immutable_restructure BEFORE UPDATE OR DELETE ON knowledge_candidate_restructures FOR EACH ROW EXECUTE FUNCTION knowledge_deny_revision_mutation();

DROP TRIGGER IF EXISTS immutable_candidate_lineage ON knowledge_import_candidates;
CREATE TRIGGER immutable_candidate_lineage BEFORE INSERT OR UPDATE OR DELETE ON knowledge_import_candidates FOR EACH ROW EXECUTE FUNCTION knowledge_protect_candidate_lineage();

DROP TRIGGER IF EXISTS complete_candidate_restructure ON knowledge_candidate_restructures;
CREATE CONSTRAINT TRIGGER complete_candidate_restructure AFTER INSERT ON knowledge_candidate_restructures DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION knowledge_validate_restructure_completion();

DROP TRIGGER IF EXISTS frozen_manifest_snapshot ON knowledge_releases;
CREATE TRIGGER frozen_manifest_snapshot BEFORE UPDATE ON knowledge_releases FOR EACH ROW EXECUTE FUNCTION knowledge_guard_manifest_snapshot();

INSERT INTO knowledge_graph_state(namespace, revision) VALUES ('platform', 0) ON CONFLICT DO NOTHING;
INSERT INTO knowledge_active_release(singleton_key, revision) VALUES ('platform', 0) ON CONFLICT DO NOTHING;
INSERT INTO knowledge_runtime_settings(singleton_key) VALUES ('platform') ON CONFLICT DO NOTHING;
INSERT INTO knowledge_retrieval_model_settings(singleton_key) VALUES ('platform') ON CONFLICT DO NOTHING;
