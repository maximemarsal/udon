import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { AppWindow, ExternalLink } from "lucide-react";
import { useRef, useState } from "react";
import { t } from "../../../i18n";
import { fillBlock, useJustInserted } from "../blocks";
import { useEditable } from "../context";
import { EmptyBlock, UrlForm } from "../fields";
import { useResize } from "../resize";
import { hostOf, isSameSite, normalizeUrl, toEmbed } from "../urls";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

/**
 * What a framed page may do. It runs its scripts and keeps its own storage, but it is another site:
 * it cannot read this one, nor take the tab elsewhere.
 */
export const FRAME_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-forms allow-presentation";

const DEFAULT_HEIGHT = 420;

/** Another site shown inside the page: a video, a map, a prototype, a form… */
export const Embed = Node.create({
  name: "embed",
  group: "block",
  atom: true,
  draggable: false,

  addAttributes() {
    return {
      url: dataAttr("url"),
      /** Height in pixels of pages that have no natural proportions. */
      height: dataAttr("height", { numeric: true }),
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="embed"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "embed" }, HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(EmbedView));
  },
});

function EmbedView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const url = normalizeUrl(textOf(node.attrs.url));
  const inserted = useJustInserted(node);
  const [open, setOpen] = useState(inserted);
  const frame = useRef<HTMLIFrameElement>(null);
  const saved = typeof node.attrs.height === "number" ? node.attrs.height : null;
  const resize = useResize(saved);
  const editable = useEditable(editor);

  if (!url) {
    if (editable && open) {
      return (
        <NodeViewWrapper className="block-source">
          <div className="flex items-center gap-2 text-muted">
            <AppWindow className="size-4 flex-none" /> {t("Intégrer une page")}
          </div>
          <UrlForm autoFocus={inserted} placeholder={t("Collez un lien : YouTube, Vimeo, Loom, Figma, Google Maps…")} submitLabel={t("Intégrer")} onSubmit={(next) => fillBlock(editor, updateAttributes, { url: next })} />
        </NodeViewWrapper>
      );
    }
    return (
      <NodeViewWrapper>
        <EmptyBlock icon={<AppWindow className="size-4" />} onClick={editable ? () => setOpen(true) : undefined}>
          {t("Intégrer une page")}
        </EmptyBlock>
      </NodeViewWrapper>
    );
  }

  // A page of this very site, framed with its scripts, would act with the reader's own session.
  if (isSameSite(url)) {
    return (
      <NodeViewWrapper>
        <a href={url} className="block-file" onClick={(event) => event.stopPropagation()}>
          <ExternalLink className="size-4 flex-none text-muted" />
          <span className="min-w-0 flex-1 truncate">{url}</span>
        </a>
      </NodeViewWrapper>
    );
  }

  const player = toEmbed(url);
  const height = resize.size ?? saved ?? DEFAULT_HEIGHT;
  return (
    <NodeViewWrapper className="block-embed">
      <iframe
        ref={frame}
        src={player.src}
        title={t("Contenu intégré de {host}", { host: hostOf(url) })}
        loading="lazy"
        sandbox={FRAME_SANDBOX}
        referrerPolicy="strict-origin-when-cross-origin"
        allow="fullscreen; picture-in-picture; encrypted-media"
        className="block-frame"
        // While its height is dragged the frame would swallow the pointer.
        style={player.ratio ? { aspectRatio: `${1 / player.ratio}` } : { height, pointerEvents: resize.size === null ? undefined : "none" }}
      />
      {editable && !player.ratio && (
        <span
          className="block-resize-row"
          aria-hidden
          onPointerDown={(event) =>
            resize.start(event, { axis: "y", from: height, min: 120, max: 1600, factor: 1, commit: (next) => updateAttributes({ height: next }) })
          }
        />
      )}
      <a href={url} target="_blank" rel="noopener noreferrer" className="block-embed-source" onClick={(event) => event.stopPropagation()}>
        <ExternalLink className="size-3.5" /> {hostOf(url)}
      </a>
    </NodeViewWrapper>
  );
}
