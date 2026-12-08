-- Replies left without their discussion, and notifications about comments that are gone, could exist before these constraints.
DELETE FROM "comments" c WHERE NOT EXISTS (SELECT 1 FROM "comments" root WHERE root."id" = c."thread_id");--> statement-breakpoint
DELETE FROM "notifications" n WHERE n."comment_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "comments" c WHERE c."id" = n."comment_id");--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_thread_id_comments_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_comment_id_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_comment_idx" ON "notifications" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "notifications_page_idx" ON "notifications" USING btree ("page_id");