import { Mark, mergeAttributes } from "@tiptap/core";

/**
 * Text a discussion is about. The mark only carries the id of the discussion; whether it is
 * resolved is known from the discussions themselves, which is why nothing else is stored here.
 */
export const Comment = Mark.create({
  name: "comment",
  // Typing right after a commented passage is not part of the comment.
  inclusive: false,
  // Two discussions may be about overlapping passages.
  excludes: "",

  addAttributes() {
    return {
      threadId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-comment"),
        renderHTML: (attributes) => (attributes.threadId ? { "data-comment": attributes.threadId as string } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-comment]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },
});

/** The discussion of the commented text under a click, innermost first. */
export function commentAt(target: EventTarget | null): string | null {
  return target instanceof Element ? (target.closest("[data-comment]")?.getAttribute("data-comment") ?? null) : null;
}
