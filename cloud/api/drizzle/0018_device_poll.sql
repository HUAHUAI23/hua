ALTER TABLE identity.device_authorizations
  ADD COLUMN flow varchar(8) NOT NULL DEFAULT 'callback' CHECK (flow IN ('callback', 'poll')),
  DROP CONSTRAINT device_authorizations_status_check,
  ADD CONSTRAINT device_authorizations_status_check CHECK (status IN ('pending', 'approved', 'denied', 'consumed', 'expired'));
