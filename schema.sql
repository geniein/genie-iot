CREATE TABLE IF NOT EXISTS organizations(name text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS projects(
 team text REFERENCES organizations(name), name text, PRIMARY KEY(team,name));
CREATE TABLE IF NOT EXISTS device_groups(
 team text, project text, name text,
 PRIMARY KEY(team,project,name), FOREIGN KEY(team,project) REFERENCES projects(team,name));
CREATE TABLE IF NOT EXISTS instances(
 id text PRIMARY KEY, team text NOT NULL, project text NOT NULL, group_name text NOT NULL,
 name text NOT NULL, key_hash text NOT NULL UNIQUE, generation bigint NOT NULL,
 running boolean NOT NULL, env jsonb NOT NULL, settings jsonb NOT NULL,
 pos bigint GENERATED ALWAYS AS IDENTITY,
 FOREIGN KEY(team,project,group_name) REFERENCES device_groups(team,project,name));
CREATE TABLE IF NOT EXISTS releases(
 instance text REFERENCES instances(id) ON DELETE CASCADE, version int CHECK(version>0),
 flows jsonb NOT NULL, metadata jsonb NOT NULL, PRIMARY KEY(instance,version));
CREATE TABLE IF NOT EXISTS members(
 id text PRIMARY KEY,team text NOT NULL REFERENCES organizations(name),
 name text NOT NULL,role text NOT NULL CHECK(role IN ('operator','viewer')),
 key_hash text UNIQUE,login text UNIQUE,password_hash text,project text,
 FOREIGN KEY(team,project) REFERENCES projects(team,name));
CREATE TABLE IF NOT EXISTS migrations(version int PRIMARY KEY, installed_at timestamptz DEFAULT now());

ALTER TABLE members ADD COLUMN IF NOT EXISTS suspended boolean NOT NULL DEFAULT false;
ALTER TABLE members ADD COLUMN IF NOT EXISTS epoch integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS deployment_jobs (
 id text PRIMARY KEY, team text NOT NULL, project text NOT NULL, owner_id text,
 actor text NOT NULL, target_name text NOT NULL, due bigint NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','submitted','blocked','cancelled')),
 request jsonb, result text, completed bigint,
 FOREIGN KEY(team,project) REFERENCES projects(team,name)
);
CREATE INDEX IF NOT EXISTS deployment_due ON deployment_jobs(due) WHERE status='pending';
CREATE TABLE IF NOT EXISTS samples (
 instance text REFERENCES instances(id) ON DELETE CASCADE, taken bigint NOT NULL,
 cpu real, ram real, PRIMARY KEY(instance,taken)
);
CREATE INDEX IF NOT EXISTS samples_recent ON samples(taken);

CREATE TABLE IF NOT EXISTS monitor_rules (
 instance text PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
 cpu int NOT NULL DEFAULT 90, ram int NOT NULL DEFAULT 90,
 path text NOT NULL DEFAULT '', connected boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS incidents (
 id text PRIMARY KEY, instance text REFERENCES instances(id) ON DELETE CASCADE,
 kind text NOT NULL, message text NOT NULL, opened bigint NOT NULL,
 acknowledged bigint, actor text, resolved bigint
);
CREATE UNIQUE INDEX IF NOT EXISTS incident_open ON incidents(instance,kind) WHERE resolved IS NULL;
CREATE INDEX IF NOT EXISTS incident_history ON incidents(instance,opened DESC);

ALTER TABLE samples ADD COLUMN IF NOT EXISTS disk real;
ALTER TABLE monitor_rules ADD COLUMN IF NOT EXISTS disk int NOT NULL DEFAULT 90;
ALTER TABLE monitor_rules ADD COLUMN IF NOT EXISTS factory text NOT NULL DEFAULT '';
ALTER TABLE monitor_rules ADD COLUMN IF NOT EXISTS line text NOT NULL DEFAULT '';
ALTER TABLE monitor_rules ADD COLUMN IF NOT EXISTS equipment text NOT NULL DEFAULT '';
ALTER TABLE monitor_rules ADD COLUMN IF NOT EXISTS transport text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS notification_log (
 incident text REFERENCES incidents(id) ON DELETE CASCADE,
 phase text, channel text, attempts int NOT NULL DEFAULT 0,
 due bigint NOT NULL, sent bigint, PRIMARY KEY(incident,phase,channel)
);
CREATE INDEX IF NOT EXISTS notification_due ON notification_log(due) WHERE sent IS NULL AND attempts < 4;

CREATE TABLE IF NOT EXISTS encrypted_archives(
 id text PRIMARY KEY, sealed bytea NOT NULL, created bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_queues (
 instance text PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
 entries jsonb NOT NULL, updated bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS command_receipts (
 owner_id text NOT NULL, request_id text NOT NULL, digest text NOT NULL,
 result jsonb NOT NULL, expires bigint NOT NULL, PRIMARY KEY(owner_id,request_id)
);
CREATE INDEX IF NOT EXISTS command_receipts_expiry ON command_receipts(expires);

CREATE TABLE IF NOT EXISTS queue_leases(
 shard integer PRIMARY KEY, owner text NOT NULL, epoch bigint NOT NULL, expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS shared_sessions(
 key_hash text PRIMARY KEY, payload jsonb NOT NULL, expires bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_otp (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 last_step bigint NOT NULL
);

DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='members'::regclass AND conname='members_role_check' AND pg_get_constraintdef(oid) NOT LIKE '%admin%') THEN
   ALTER TABLE members DROP CONSTRAINT members_role_check;
   ALTER TABLE members ADD CONSTRAINT members_role_check CHECK(role IN ('admin','operator','viewer'));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_singleton ON members(role) WHERE role='admin';

CREATE TABLE IF NOT EXISTS runtime_logs (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 instance text NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
 source text NOT NULL, event_id text NOT NULL, occurred bigint NOT NULL,
 severity text NOT NULL, message text NOT NULL,
 UNIQUE (instance,source,event_id)
);
CREATE INDEX IF NOT EXISTS runtime_log_recent ON runtime_logs(instance,seq DESC);
CREATE INDEX IF NOT EXISTS runtime_log_dates ON runtime_logs(instance,occurred);
CREATE TABLE IF NOT EXISTS log_policy (
 instance text PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
 days integer NOT NULL CHECK(days BETWEEN 1 AND 365)
);

CREATE TABLE IF NOT EXISTS resource_minutes (
 instance text REFERENCES instances(id) ON DELETE CASCADE,
 taken bigint NOT NULL,
 cpu real,ram real,disk real,
 cpu_peak real,ram_peak real,disk_peak real,
 PRIMARY KEY(instance,taken)
);
CREATE INDEX IF NOT EXISTS resource_minutes_recent ON resource_minutes(taken);

CREATE TABLE IF NOT EXISTS software_cleanup (
 id uuid PRIMARY KEY, created bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS command_hooks (
 batch text NOT NULL, channel text NOT NULL, event jsonb NOT NULL,
 due bigint NOT NULL, attempts int NOT NULL DEFAULT 0, PRIMARY KEY(batch,channel)
);
CREATE INDEX IF NOT EXISTS command_hooks_due ON command_hooks(due) WHERE attempts<4;
