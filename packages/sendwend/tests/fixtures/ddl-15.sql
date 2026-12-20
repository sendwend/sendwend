-- The engine's tables as sendwend 15.0 created them (renderPostgresDdl), for the 16.0 upgrade test.
CREATE SCHEMA IF NOT EXISTS "workflow";
CREATE TABLE IF NOT EXISTS "workflow"."event" (
  "id" uuid NOT NULL,
  "event_id" text NOT NULL,
  "user_id" text NOT NULL,
  "name" text NOT NULL,
  "ts" timestamptz NOT NULL,
  "payload" jsonb NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "event_uuid_v7" CHECK (substring("id"::text, 15, 1) = '7')
);
CREATE UNIQUE INDEX IF NOT EXISTS "event_user_id_event_id_index" ON "workflow"."event" ("user_id", "event_id");
CREATE INDEX IF NOT EXISTS "event_user_id_name_ts_index" ON "workflow"."event" ("user_id", "name", "ts");
CREATE TABLE IF NOT EXISTS "workflow"."profile" (
  "user_id" text NOT NULL,
  "props" jsonb NOT NULL,
  "props_at" jsonb,
  PRIMARY KEY ("user_id")
);
CREATE TABLE IF NOT EXISTS "workflow"."device" (
  "device_id" text,
  "user_id" text,
  "visitor_id" text,
  "token" text NOT NULL,
  "platform" text NOT NULL,
  "created_at" timestamptz NOT NULL,
  "updated_at" timestamptz NOT NULL,
  PRIMARY KEY ("token")
);
CREATE UNIQUE INDEX IF NOT EXISTS "device_device_id_index" ON "workflow"."device" ("device_id");
CREATE INDEX IF NOT EXISTS "device_user_id_index" ON "workflow"."device" ("user_id");
CREATE INDEX IF NOT EXISTS "device_visitor_id_index" ON "workflow"."device" ("visitor_id");
CREATE TABLE IF NOT EXISTS "workflow"."visitor" (
  "visitor_id" text NOT NULL,
  "user_id" text,
  "created_at" timestamptz NOT NULL,
  "updated_at" timestamptz NOT NULL,
  PRIMARY KEY ("visitor_id")
);
CREATE INDEX IF NOT EXISTS "visitor_user_id_index" ON "workflow"."visitor" ("user_id");
CREATE INDEX IF NOT EXISTS "visitor_updated_at_index" ON "workflow"."visitor" ("updated_at");
CREATE TABLE IF NOT EXISTS "workflow"."erasure" (
  "user_id" text NOT NULL,
  "requested_at" timestamptz NOT NULL,
  "erased_at" timestamptz,
  PRIMARY KEY ("user_id")
);
CREATE INDEX IF NOT EXISTS "erasure_erased_at_index" ON "workflow"."erasure" ("erased_at");
CREATE TABLE IF NOT EXISTS "workflow"."suppression" (
  "user_id" text NOT NULL,
  "channel" text NOT NULL,
  "topic" text,
  "ts" timestamptz NOT NULL,
  CONSTRAINT "suppression_user_id_channel_topic_unique" UNIQUE NULLS NOT DISTINCT ("user_id", "channel", "topic")
);
CREATE TABLE IF NOT EXISTS "workflow"."segment" (
  "id" text NOT NULL,
  "condition" jsonb NOT NULL,
  "hash" text NOT NULL,
  "seeding_since" timestamptz,
  "seed_cursor" text,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "workflow"."trigger" (
  "workflow" text NOT NULL,
  "hash" text NOT NULL,
  "reentry" jsonb NOT NULL,
  "event" text NOT NULL,
  "where" jsonb,
  "filter" jsonb,
  "visitors" boolean,
  "version" text,
  PRIMARY KEY ("workflow")
);
CREATE INDEX IF NOT EXISTS "trigger_event_index" ON "workflow"."trigger" ("event");
CREATE TABLE IF NOT EXISTS "workflow"."date_trigger" (
  "workflow" text NOT NULL,
  "hash" text NOT NULL,
  "reentry" jsonb NOT NULL,
  "at" timestamptz NOT NULL,
  "filter" jsonb,
  "version" text,
  PRIMARY KEY ("workflow")
);
CREATE TABLE IF NOT EXISTS "workflow"."date_run" (
  "workflow" text NOT NULL,
  "at" timestamptz NOT NULL,
  "cursor" text,
  "entered" integer NOT NULL,
  "finished_at" timestamptz,
  "skipped" text,
  PRIMARY KEY ("workflow", "at")
);
CREATE TABLE IF NOT EXISTS "workflow"."segment_trigger" (
  "workflow" text NOT NULL,
  "hash" text NOT NULL,
  "reentry" jsonb NOT NULL,
  "segment" text NOT NULL,
  "version" text,
  PRIMARY KEY ("workflow")
);
CREATE INDEX IF NOT EXISTS "segment_trigger_segment_index" ON "workflow"."segment_trigger" ("segment");
CREATE TABLE IF NOT EXISTS "workflow"."segment_member" (
  "segment" text NOT NULL,
  "user_id" text NOT NULL,
  "ts" timestamptz NOT NULL,
  "occurrence" text NOT NULL,
  PRIMARY KEY ("segment", "user_id")
);
CREATE INDEX IF NOT EXISTS "segment_member_user_id_index" ON "workflow"."segment_member" ("user_id");
CREATE TABLE IF NOT EXISTS "workflow"."segment_start" (
  "occurrence" text NOT NULL,
  "workflow" text NOT NULL,
  "segment" text NOT NULL,
  "user_id" text NOT NULL,
  "ts" timestamptz NOT NULL,
  "next_attempt_at" timestamptz NOT NULL,
  "attempts" integer NOT NULL,
  PRIMARY KEY ("occurrence", "workflow")
);
CREATE INDEX IF NOT EXISTS "segment_start_user_id_index" ON "workflow"."segment_start" ("user_id");
CREATE INDEX IF NOT EXISTS "segment_start_next_attempt_at_index" ON "workflow"."segment_start" ("next_attempt_at");
CREATE INDEX IF NOT EXISTS "segment_start_segment_workflow_index" ON "workflow"."segment_start" ("segment", "workflow");
CREATE TABLE IF NOT EXISTS "workflow"."segment_state" (
  "segment" text NOT NULL,
  "user_id" text NOT NULL,
  "recheck_at" timestamptz NOT NULL,
  PRIMARY KEY ("segment", "user_id")
);
CREATE INDEX IF NOT EXISTS "segment_state_recheck_at_index" ON "workflow"."segment_state" ("recheck_at");
CREATE INDEX IF NOT EXISTS "segment_state_user_id_index" ON "workflow"."segment_state" ("user_id");
CREATE TABLE IF NOT EXISTS "workflow"."segment_subject" (
  "user_id" text NOT NULL,
  "ts" timestamptz NOT NULL,
  PRIMARY KEY ("user_id")
);
CREATE TABLE IF NOT EXISTS "workflow"."segment_snapshot" (
  "segment" text NOT NULL,
  "taken_at" timestamptz NOT NULL,
  "size" integer NOT NULL,
  PRIMARY KEY ("segment", "taken_at")
);
CREATE TABLE IF NOT EXISTS "workflow"."entry" (
  "workflow" text NOT NULL,
  "user_id" text NOT NULL,
  "instance_id" text NOT NULL,
  "occurrence" text NOT NULL,
  "hash" text NOT NULL,
  "status" text NOT NULL,
  "ts" timestamptz NOT NULL,
  "admitted_at" timestamptz,
  "claimed_at" timestamptz,
  PRIMARY KEY ("instance_id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "entry_workflow_user_id_occurrence_index" ON "workflow"."entry" ("workflow", "user_id", "occurrence");
CREATE INDEX IF NOT EXISTS "entry_admitted_at_index" ON "workflow"."entry" ("admitted_at");
CREATE INDEX IF NOT EXISTS "entry_status_admitted_at_index" ON "workflow"."entry" ("status", "admitted_at");
CREATE INDEX IF NOT EXISTS "entry_user_id_index" ON "workflow"."entry" ("user_id");
CREATE TABLE IF NOT EXISTS "workflow"."subscription" (
  "user_id" text NOT NULL,
  "event" text NOT NULL,
  "wake_handle" text NOT NULL,
  "ts" timestamptz NOT NULL,
  PRIMARY KEY ("wake_handle", "event")
);
CREATE INDEX IF NOT EXISTS "subscription_user_id_event_index" ON "workflow"."subscription" ("user_id", "event");
CREATE TABLE IF NOT EXISTS "workflow"."execution" (
  "instance_id" text NOT NULL,
  "workflow" text NOT NULL,
  "user_id" text NOT NULL,
  "name" text NOT NULL,
  "target" text NOT NULL,
  "input" text NOT NULL,
  "created_at" timestamptz NOT NULL,
  "submitted_at" timestamptz,
  "arn" text,
  "unresolved_at" timestamptz,
  "callback_id" text,
  "generation" integer NOT NULL,
  "deadline_at" timestamptz,
  "checked_at" timestamptz,
  "stopped_at" timestamptz,
  PRIMARY KEY ("instance_id")
);
CREATE INDEX IF NOT EXISTS "execution_workflow_user_id_index" ON "workflow"."execution" ("workflow", "user_id");
CREATE INDEX IF NOT EXISTS "execution_submitted_at_index" ON "workflow"."execution" ("submitted_at");
CREATE INDEX IF NOT EXISTS "execution_checked_at_index" ON "workflow"."execution" ("checked_at");
CREATE INDEX IF NOT EXISTS "execution_user_id_index" ON "workflow"."execution" ("user_id");
CREATE TABLE IF NOT EXISTS "workflow"."run" (
  "instance_id" text NOT NULL,
  "params" jsonb NOT NULL,
  "entered_at" timestamptz NOT NULL,
  "status" text NOT NULL,
  "wake_at" timestamptz,
  "signals" integer NOT NULL,
  "lease_owner" text,
  "lease_until" timestamptz,
  "lease_gen" integer NOT NULL,
  "error" text,
  "created_at" timestamptz NOT NULL,
  "finished_at" timestamptz,
  PRIMARY KEY ("instance_id")
);
CREATE INDEX IF NOT EXISTS "run_wake_at_index" ON "workflow"."run" ("wake_at");
CREATE INDEX IF NOT EXISTS "run_finished_at_index" ON "workflow"."run" ("finished_at");
CREATE TABLE IF NOT EXISTS "workflow"."run_step" (
  "instance_id" text NOT NULL,
  "key" text NOT NULL,
  "kind" text NOT NULL,
  "done" boolean NOT NULL,
  "result" jsonb,
  "attempts" integer NOT NULL,
  "created_at" timestamptz NOT NULL,
  PRIMARY KEY ("instance_id", "key")
);
CREATE TABLE IF NOT EXISTS "workflow"."deployment" (
  "scope" text NOT NULL,
  "version_id" text NOT NULL,
  "version_created_at" timestamptz NOT NULL,
  "applied_at" timestamptz NOT NULL,
  PRIMARY KEY ("scope")
);
CREATE TABLE IF NOT EXISTS "workflow"."ir" (
  "content_hash" text NOT NULL,
  "ir" jsonb NOT NULL,
  PRIMARY KEY ("content_hash")
);
CREATE TABLE IF NOT EXISTS "workflow"."instance" (
  "instance_id" text NOT NULL,
  "workflow" text NOT NULL,
  "user_id" text NOT NULL,
  "entered_at" timestamptz NOT NULL,
  "node_id" text,
  "node_at" timestamptz,
  "status" text NOT NULL,
  "finished_at" timestamptz,
  "converted_at" timestamptz,
  PRIMARY KEY ("instance_id")
);
CREATE INDEX IF NOT EXISTS "instance_workflow_status_index" ON "workflow"."instance" ("workflow", "status");
CREATE INDEX IF NOT EXISTS "instance_workflow_finished_at_index" ON "workflow"."instance" ("workflow", "finished_at");
CREATE INDEX IF NOT EXISTS "instance_user_id_index" ON "workflow"."instance" ("user_id");
CREATE TABLE IF NOT EXISTS "workflow"."message" (
  "id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "workflow" text NOT NULL,
  "instance_id" text NOT NULL,
  "node_id" text NOT NULL,
  "template" text NOT NULL,
  "channel" text NOT NULL,
  "user_id" text NOT NULL,
  "topic" text,
  "sent_at" timestamptz NOT NULL,
  "claimed_at" timestamptz,
  "delivered_at" timestamptz,
  "provider_message_id" text,
  "device_delivered_at" timestamptz,
  "undelivered_reason" text,
  "opened_at" timestamptz,
  "human_opened_at" timestamptz,
  "clicked_at" timestamptz,
  "human_clicked_at" timestamptz,
  "unsubscribed_at" timestamptz,
  PRIMARY KEY ("id"),
  CONSTRAINT "message_uuid_v7" CHECK (substring("id"::text, 15, 1) = '7')
);
CREATE UNIQUE INDEX IF NOT EXISTS "message_idempotency_key_index" ON "workflow"."message" ("idempotency_key");
CREATE INDEX IF NOT EXISTS "message_workflow_sent_at_index" ON "workflow"."message" ("workflow", "sent_at");
CREATE INDEX IF NOT EXISTS "message_instance_id_index" ON "workflow"."message" ("instance_id");
CREATE INDEX IF NOT EXISTS "message_user_id_index" ON "workflow"."message" ("user_id");
CREATE TABLE IF NOT EXISTS "workflow"."message_link" (
  "message_id" uuid NOT NULL,
  "position" integer NOT NULL,
  "url" text NOT NULL,
  "purpose" text,
  PRIMARY KEY ("message_id", "position"),
  FOREIGN KEY ("message_id") REFERENCES "workflow"."message" ("id")
);
CREATE TABLE IF NOT EXISTS "workflow"."message_open" (
  "id" uuid NOT NULL,
  "message_id" uuid NOT NULL,
  "opened_at" timestamptz NOT NULL,
  "machine" boolean NOT NULL,
  "reason" text,
  "user_agent" text,
  "asn" integer,
  "as_organization" text,
  "country" text,
  PRIMARY KEY ("id"),
  CONSTRAINT "message_open_uuid_v7" CHECK (substring("id"::text, 15, 1) = '7'),
  FOREIGN KEY ("message_id") REFERENCES "workflow"."message" ("id")
);
CREATE INDEX IF NOT EXISTS "message_open_message_id_index" ON "workflow"."message_open" ("message_id");
CREATE TABLE IF NOT EXISTS "workflow"."message_click" (
  "id" uuid NOT NULL,
  "message_id" uuid NOT NULL,
  "position" integer NOT NULL,
  "url" text NOT NULL,
  "clicked_at" timestamptz NOT NULL,
  "machine" boolean NOT NULL,
  "reason" text,
  "user_agent" text,
  "asn" integer,
  "as_organization" text,
  "country" text,
  PRIMARY KEY ("id"),
  CONSTRAINT "message_click_uuid_v7" CHECK (substring("id"::text, 15, 1) = '7'),
  FOREIGN KEY ("message_id") REFERENCES "workflow"."message" ("id")
);
CREATE INDEX IF NOT EXISTS "message_click_message_id_index" ON "workflow"."message_click" ("message_id");
