DROP INDEX "views_form_token_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "views_form_token_idx" ON "views" USING btree (("config"->>'formToken'));