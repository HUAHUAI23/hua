-- Nullable so the previous release keeps working. An input without them is never accepted by a task.
ALTER TABLE gateway.gateway_temp_objects
  ADD COLUMN kind text CHECK (kind IN ('image', 'video')),
  ADD COLUMN model_key text,
  ADD COLUMN verified_at timestamptz;
