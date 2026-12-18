CREATE TABLE "readings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"server_id" text NOT NULL,
	"reading_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"format_version" integer NOT NULL,
	"agent_name" text NOT NULL,
	"agent_version" text NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD COLUMN "token_prefix" text NOT NULL;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_token_id_agent_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."agent_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_project_id_server_id_servers_project_id_id_fk" FOREIGN KEY ("project_id","server_id") REFERENCES "public"."servers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "readings_server_reading_idx" ON "readings" USING btree ("project_id","server_id","reading_id");--> statement-breakpoint
CREATE INDEX "readings_server_collected_idx" ON "readings" USING btree ("project_id","server_id","collected_at");