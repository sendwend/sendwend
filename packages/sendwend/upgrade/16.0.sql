-- sendwend 15.x -> 16.0: key every table by an internal subject id instead of user_id.
--
-- Run it once, in one go, between stopping the 15.x host and deploying 16.0 (see the
-- README, "Upgrading to 16.0"). It runs in one transaction: it changes everything or nothing.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f node_modules/sendwend/upgrade/16.0.sql
--
-- The engine's schema is "workflow". If your config sets `database: { schema }`, change the
-- search_path line below to that schema.
--
-- What it does:
-- - every user id, visitor and device owner found in the tables gets a subject, with a
--   UUIDv7 id dated from the first thing known about them;
-- - `identity` maps each user id (kind 'user') and visitor id (kind 'anonymous') to it; a
--   visitor who had signed in maps to their user's subject, as a merge in 16.0 leaves it;
-- - `user_id` becomes `subject_id` everywhere, with the ids rewritten and the indexes renamed;
-- - a device is owned by its user, else its visitor, else a new anonymous subject;
-- - the `visitor` table and the device's `user_id` / `visitor_id` go;
-- - a segment seed or date-trigger send under way starts its pass over again (their cursors
--   were user ids). Neither repeats anything: seeding starts nothing, and the ledger keeps a
--   date trigger from entering anyone twice.
--
-- Journeys in flight carry the 15.x parameters and cannot run on 16.0, so the script refuses
-- while any entry is running. Let them finish, or stop them (see the README).

BEGIN;

SET LOCAL search_path TO "workflow";

DO $$
DECLARE
  running bigint;
BEGIN
  IF to_regclass('visitor') IS NULL THEN
    RAISE EXCEPTION 'no "visitor" table in schema %: is this a 15.x schema, or is it already upgraded?',
      current_schema();
  END IF;
  SELECT count(*) INTO running FROM entry WHERE status = 'running';
  IF running > 0 THEN
    RAISE EXCEPTION '% journey(s) still running; finish or stop them before upgrading', running
      USING HINT = 'SELECT instance_id, workflow FROM entry WHERE status = ''running'' lists them.';
  END IF;
END $$;

-- UUIDv7 for a time (Postgres 18 has uuidv7(); this works on 15+)
CREATE FUNCTION pg_temp.uuidv7(at timestamptz) RETURNS uuid AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        placing substring(int8send(floor(extract(epoch FROM at) * 1000)::bigint) FROM 3)
        FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid
$$ LANGUAGE sql VOLATILE;

CREATE TABLE subject (
  "id" text NOT NULL,
  "kind" text NOT NULL,
  "created_at" timestamptz NOT NULL,
  "seen_at" timestamptz NOT NULL,
  PRIMARY KEY ("id")
);
CREATE INDEX "subject_kind_seen_at_index" ON subject ("kind", "seen_at");
CREATE TABLE identity (
  "kind" text NOT NULL,
  "value" text NOT NULL,
  "subject_id" text NOT NULL,
  "created_at" timestamptz NOT NULL,
  PRIMARY KEY ("kind", "value")
);
CREATE INDEX "identity_subject_id_index" ON identity ("subject_id");

-- Every old key (a user id, or 'visitor:<id>') and when it was first and last seen
CREATE TEMP TABLE old_key ON COMMIT DROP AS
SELECT key, min(first_at) AS first_at, max(last_at) AS last_at
FROM (
  SELECT user_id AS key, min(ts) AS first_at, max(ts) AS last_at FROM event GROUP BY user_id
  UNION ALL SELECT user_id, NULL, NULL FROM profile
  UNION ALL SELECT user_id, min(created_at), max(updated_at) FROM device
    WHERE user_id IS NOT NULL GROUP BY user_id
  UNION ALL SELECT 'visitor:' || visitor_id, min(created_at), max(updated_at) FROM device
    WHERE user_id IS NULL AND visitor_id IS NOT NULL GROUP BY visitor_id
  UNION ALL SELECT 'visitor:' || visitor_id, created_at, updated_at FROM visitor
    WHERE user_id IS NULL
  UNION ALL SELECT user_id, requested_at, NULL FROM erasure
  UNION ALL SELECT user_id, ts, ts FROM suppression
  UNION ALL SELECT user_id, NULL, NULL FROM segment_member
  UNION ALL SELECT user_id, NULL, NULL FROM segment_start
  UNION ALL SELECT user_id, NULL, NULL FROM segment_state
  UNION ALL SELECT user_id, NULL, NULL FROM segment_subject
  UNION ALL SELECT user_id, min(ts), max(ts) FROM entry GROUP BY user_id
  UNION ALL SELECT user_id, NULL, NULL FROM subscription
  UNION ALL SELECT user_id, NULL, NULL FROM execution
  UNION ALL SELECT user_id, min(entered_at), max(entered_at) FROM instance GROUP BY user_id
  UNION ALL SELECT user_id, NULL, NULL FROM message
) seen
GROUP BY key;

-- A visitor who signed in was merged into their user in 15.x: their key goes to the user.
-- Except one forgotten by its visitor id (15.x allowed that after sign-in): the tombstone is
-- the visitor's, not the user's, so it stays an anonymous subject of its own, erased (or still
-- being erased) as it was, and a later report of that visitor id is refused as before.
CREATE TEMP TABLE linked ON COMMIT DROP AS
SELECT 'visitor:' || v.visitor_id AS key, v.user_id, v.visitor_id, v.created_at
FROM visitor v
WHERE v.user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM erasure e WHERE e.user_id = 'visitor:' || v.visitor_id);
INSERT INTO old_key (key, first_at, last_at)
SELECT l.user_id, min(l.created_at), NULL FROM linked l
WHERE NOT EXISTS (SELECT 1 FROM old_key k WHERE k.key = l.user_id)
GROUP BY l.user_id;
DELETE FROM old_key k USING linked l WHERE k.key = l.key;

CREATE TEMP TABLE subject_map ON COMMIT DROP AS
SELECT key AS old,
  pg_temp.uuidv7(coalesce(first_at, now()))::text AS id,
  CASE WHEN key LIKE 'visitor:%' THEN 'anonymous' ELSE 'user' END AS kind,
  coalesce(first_at, now()) AS created_at,
  coalesce(last_at, first_at, now()) AS seen_at
FROM old_key;
INSERT INTO subject_map (old, id, kind, created_at, seen_at)
SELECT l.key, m.id, m.kind, m.created_at, m.seen_at FROM linked l JOIN subject_map m ON m.old = l.user_id;
CREATE UNIQUE INDEX ON subject_map (old);
ANALYZE subject_map;

INSERT INTO subject (id, kind, created_at, seen_at)
SELECT id, kind, created_at, seen_at FROM subject_map WHERE old NOT IN (SELECT key FROM linked);
INSERT INTO identity (kind, value, subject_id, created_at)
SELECT 'user', old, id, created_at FROM subject_map WHERE kind = 'user' AND old NOT LIKE 'visitor:%'
UNION ALL
SELECT 'anonymous', substr(old, 9), id, created_at FROM subject_map WHERE old LIKE 'visitor:%';

-- Rows a signed-in visitor left behind that would collide with their user's. 15.x moved
-- everything else on sign-in; segment rows are recomputed on the user's next write.
DELETE FROM segment_member WHERE user_id IN (SELECT key FROM linked);
DELETE FROM segment_start WHERE user_id IN (SELECT key FROM linked);
DELETE FROM segment_state WHERE user_id IN (SELECT key FROM linked);
DELETE FROM segment_subject WHERE user_id IN (SELECT key FROM linked);
DELETE FROM profile v USING linked l WHERE v.user_id = l.key
  AND EXISTS (SELECT 1 FROM profile u WHERE u.user_id = l.user_id);
DELETE FROM suppression v USING linked l WHERE v.user_id = l.key
  AND EXISTS (SELECT 1 FROM suppression u WHERE u.user_id = l.user_id
    AND u.channel = v.channel AND u.topic IS NOT DISTINCT FROM v.topic);
DELETE FROM erasure v USING linked l WHERE v.user_id = l.key
  AND EXISTS (SELECT 1 FROM erasure u WHERE u.user_id = l.user_id);
DELETE FROM event v USING linked l WHERE v.user_id = l.key
  AND EXISTS (SELECT 1 FROM event u WHERE u.user_id = l.user_id AND u.event_id = v.event_id);
DELETE FROM entry v USING linked l WHERE v.user_id = l.key
  AND EXISTS (SELECT 1 FROM entry u WHERE u.user_id = l.user_id
    AND u.workflow = v.workflow AND u.occurrence = v.occurrence);

-- Devices: the user, else the visitor, else a subject of its own
ALTER TABLE device ADD COLUMN subject_id text;
UPDATE device d SET subject_id = m.id FROM subject_map m
WHERE m.old = coalesce(d.user_id, 'visitor:' || d.visitor_id);
CREATE TEMP TABLE orphan ON COMMIT DROP AS
SELECT token, pg_temp.uuidv7(created_at)::text AS id, created_at, updated_at
FROM device WHERE subject_id IS NULL;
INSERT INTO subject (id, kind, created_at, seen_at)
SELECT id, 'anonymous', created_at, updated_at FROM orphan;
UPDATE device d SET subject_id = o.id FROM orphan o WHERE o.token = d.token;
ALTER TABLE device ALTER COLUMN subject_id SET NOT NULL;
DROP INDEX device_user_id_index;
DROP INDEX device_visitor_id_index;
ALTER TABLE device DROP COLUMN user_id, DROP COLUMN visitor_id;
CREATE INDEX "device_subject_id_index" ON device ("subject_id");

DROP TABLE visitor;

-- Every other table: rewrite the ids, rename the column
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['event', 'profile', 'erasure', 'suppression', 'segment_member',
    'segment_start', 'segment_state', 'segment_subject', 'entry', 'subscription', 'execution',
    'instance', 'message']
  LOOP
    EXECUTE format('UPDATE %I r SET user_id = m.id FROM subject_map m WHERE r.user_id = m.old', t);
    EXECUTE format('ALTER TABLE %I RENAME COLUMN user_id TO subject_id', t);
  END LOOP;
END $$;

ALTER INDEX event_user_id_event_id_index RENAME TO event_subject_id_event_id_index;
ALTER INDEX event_user_id_name_ts_index RENAME TO event_subject_id_name_ts_index;
ALTER TABLE suppression RENAME CONSTRAINT suppression_user_id_channel_topic_unique
  TO suppression_subject_id_channel_topic_unique;
ALTER INDEX segment_member_user_id_index RENAME TO segment_member_subject_id_index;
ALTER INDEX segment_start_user_id_index RENAME TO segment_start_subject_id_index;
ALTER INDEX segment_state_user_id_index RENAME TO segment_state_subject_id_index;
ALTER INDEX entry_workflow_user_id_occurrence_index RENAME TO entry_workflow_subject_id_occurrence_index;
ALTER INDEX entry_user_id_index RENAME TO entry_subject_id_index;
ALTER INDEX subscription_user_id_event_index RENAME TO subscription_subject_id_event_index;
ALTER INDEX execution_workflow_user_id_index RENAME TO execution_workflow_subject_id_index;
ALTER INDEX execution_user_id_index RENAME TO execution_subject_id_index;
ALTER INDEX instance_user_id_index RENAME TO instance_subject_id_index;
ALTER INDEX message_user_id_index RENAME TO message_subject_id_index;

-- Passes that walked the users by id start again
UPDATE segment SET seed_cursor = NULL WHERE seed_cursor IS NOT NULL;
UPDATE date_run SET cursor = NULL WHERE finished_at IS NULL AND cursor IS NOT NULL;

COMMIT;
