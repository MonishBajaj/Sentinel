CREATE TABLE "pull_requests" (
	"finding_id" uuid PRIMARY KEY NOT NULL,
	"repo" text NOT NULL,
	"status" text NOT NULL,
	"number" integer,
	"url" text,
	"error" text,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_finding_id_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."findings"("id") ON DELETE cascade ON UPDATE no action;