CREATE TABLE "jira_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"incident_id" integer NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "jira_issues" (
	"incident_id" integer PRIMARY KEY NOT NULL,
	"issue_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fix_reported_at" timestamp with time zone,
	"fix_reported_by" text
);
--> statement-breakpoint
ALTER TABLE "jira_actions" ADD CONSTRAINT "jira_actions_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jira_actions_due_idx" ON "jira_actions" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "jira_actions_incident_idx" ON "jira_actions" USING btree ("incident_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "jira_issues_key_idx" ON "jira_issues" USING btree ("issue_key");