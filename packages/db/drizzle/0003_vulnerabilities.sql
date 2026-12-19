CREATE TABLE "advisories" (
	"id" text PRIMARY KEY NOT NULL,
	"aliases" text[] NOT NULL,
	"summary" text NOT NULL,
	"severity" text NOT NULL,
	"cvss_score" double precision,
	"url" text NOT NULL,
	"modified" text NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"details" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "findings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"server_id" text NOT NULL,
	"ecosystem" text NOT NULL,
	"name" text NOT NULL,
	"location" text NOT NULL,
	"version" text NOT NULL,
	"purl" text NOT NULL,
	"advisory_id" text NOT NULL,
	"severity" text NOT NULL,
	"fixed_versions" text[] NOT NULL,
	"first_found_at" timestamp with time zone NOT NULL,
	"last_confirmed_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text
);
--> statement-breakpoint
CREATE TABLE "vulnerability_checks" (
	"purl" text PRIMARY KEY NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"advisory_ids" text[] NOT NULL
);
--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_advisory_id_advisories_id_fk" FOREIGN KEY ("advisory_id") REFERENCES "public"."advisories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_project_id_server_id_servers_project_id_id_fk" FOREIGN KEY ("project_id","server_id") REFERENCES "public"."servers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "findings_open_idx" ON "findings" USING btree ("project_id","server_id","ecosystem","name","location","advisory_id") WHERE "findings"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "findings_project_idx" ON "findings" USING btree ("project_id","resolved_at");