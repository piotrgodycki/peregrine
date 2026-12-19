CREATE TABLE "events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"server_id" text NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"reading_id" uuid,
	"details" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_components" (
	"project_id" text NOT NULL,
	"server_id" text NOT NULL,
	"ecosystem" text NOT NULL,
	"name" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"version" text NOT NULL,
	"purl" text NOT NULL,
	"direct" boolean,
	"active" boolean,
	"first_seen_at" timestamp with time zone NOT NULL,
	"version_changed_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "inventory_components_project_id_server_id_ecosystem_name_location_pk" PRIMARY KEY("project_id","server_id","ecosystem","name","location")
);
--> statement-breakpoint
CREATE TABLE "server_status" (
	"project_id" text NOT NULL,
	"server_id" text NOT NULL,
	"last_reading_id" uuid NOT NULL,
	"last_collected_at" timestamp with time zone NOT NULL,
	"last_received_at" timestamp with time zone NOT NULL,
	"agent_name" text NOT NULL,
	"agent_version" text NOT NULL,
	"reported_hostname" text NOT NULL,
	"processes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"silent_since" timestamp with time zone,
	CONSTRAINT "server_status_project_id_server_id_pk" PRIMARY KEY("project_id","server_id")
);
--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_project_id_server_id_servers_project_id_id_fk" FOREIGN KEY ("project_id","server_id") REFERENCES "public"."servers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_components" ADD CONSTRAINT "inventory_components_project_id_server_id_servers_project_id_id_fk" FOREIGN KEY ("project_id","server_id") REFERENCES "public"."servers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_status" ADD CONSTRAINT "server_status_project_id_server_id_servers_project_id_id_fk" FOREIGN KEY ("project_id","server_id") REFERENCES "public"."servers"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_server_occurred_idx" ON "events" USING btree ("project_id","server_id","occurred_at");--> statement-breakpoint
CREATE INDEX "events_type_occurred_idx" ON "events" USING btree ("type","occurred_at");--> statement-breakpoint
CREATE INDEX "inventory_components_name_idx" ON "inventory_components" USING btree ("name");