ALTER TABLE "proformas" ADD COLUMN "signed_by" uuid;--> statement-breakpoint
ALTER TABLE "proformas" ADD COLUMN "signed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "proformas" ADD COLUMN "signer_title" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "proformas" ADD COLUMN "signature" text;--> statement-breakpoint
ALTER TABLE "proformas" ADD CONSTRAINT "proformas_signed_by_users_id_fk" FOREIGN KEY ("signed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;