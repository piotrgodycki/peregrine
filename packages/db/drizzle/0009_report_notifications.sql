ALTER TABLE "notifications" ALTER COLUMN "incident_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "report_month" text;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_report_month_idx" ON "notifications" USING btree ("report_month") WHERE "notifications"."kind" = 'report';