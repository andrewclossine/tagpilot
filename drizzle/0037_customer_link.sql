CREATE TABLE "sales_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"number" text NOT NULL,
	"partner_id" uuid NOT NULL,
	"purchase_order_id" uuid,
	"date" date NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"value" numeric(18, 2) DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'in_transit' NOT NULL,
	"entry_id" uuid,
	"invoice_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sales_delivery_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_id" uuid NOT NULL,
	"order_line_id" uuid,
	"item_id" uuid NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit_cost" numeric(18, 4) DEFAULT 0 NOT NULL,
	"value" numeric(18, 2) DEFAULT 0 NOT NULL,
	"received" numeric(18, 3) DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transit_clearings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_line_id" uuid NOT NULL,
	"order_receipt_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"value" numeric(18, 2) DEFAULT 0 NOT NULL,
	"entry_id" uuid,
	"status" text DEFAULT 'done' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "from_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "delivery_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_deliveries" ADD CONSTRAINT "sales_deliveries_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_deliveries" ADD CONSTRAINT "sales_deliveries_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_deliveries" ADD CONSTRAINT "sales_deliveries_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_deliveries" ADD CONSTRAINT "sales_deliveries_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_deliveries" ADD CONSTRAINT "sales_deliveries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_delivery_lines" ADD CONSTRAINT "sales_delivery_lines_delivery_id_sales_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."sales_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_delivery_lines" ADD CONSTRAINT "sales_delivery_lines_order_line_id_purchase_order_lines_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."purchase_order_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_delivery_lines" ADD CONSTRAINT "sales_delivery_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transit_clearings" ADD CONSTRAINT "transit_clearings_delivery_line_id_sales_delivery_lines_id_fk" FOREIGN KEY ("delivery_line_id") REFERENCES "public"."sales_delivery_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transit_clearings" ADD CONSTRAINT "transit_clearings_order_receipt_id_order_receipts_id_fk" FOREIGN KEY ("order_receipt_id") REFERENCES "public"."order_receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transit_clearings" ADD CONSTRAINT "transit_clearings_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_deliveries_company_number" ON "sales_deliveries" USING btree ("company_id","number");--> statement-breakpoint
CREATE INDEX "sales_deliveries_order" ON "sales_deliveries" USING btree ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "sales_delivery_lines_delivery" ON "sales_delivery_lines" USING btree ("delivery_id");--> statement-breakpoint
CREATE INDEX "sales_delivery_lines_order_line" ON "sales_delivery_lines" USING btree ("order_line_id");--> statement-breakpoint
CREATE INDEX "transit_clearings_receipt" ON "transit_clearings" USING btree ("order_receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bills_company_from_invoice" ON "bills" USING btree ("company_id","from_invoice_id");