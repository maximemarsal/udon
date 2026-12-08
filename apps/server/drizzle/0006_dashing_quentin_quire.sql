DROP INDEX "pages_database_idx";--> statement-breakpoint
CREATE INDEX "pages_database_position_idx" ON "pages" USING btree ("database_id","position" collate "C","id");