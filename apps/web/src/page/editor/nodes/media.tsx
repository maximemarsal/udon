import { newId, type FileRef } from "@app/shared";
import { mergeAttributes, Node } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { AudioLines, Download, FileText, Image as ImageIcon, Paperclip, Upload, Video, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import { t } from "../../../i18n";
import { formatBytes, importPdf, isImage, uploadFile } from "../../../lib/files";
import { notify } from "../../../lib/store";
import { Button, Spinner } from "../../../ui";
import { follow } from "../anchor";
import { fillBlock, useJustInserted } from "../blocks";
import { useEditable } from "../context";
import { EmptyBlock, UrlForm, useDraft } from "../fields";
import { useResize } from "../resize";
import { hostOf, isStoredFile, normalizeUrl, safeDecode, toEmbed } from "../urls";
import { dataAttr, textOf } from "./attrs";
import { FRAME_SANDBOX } from "./embed";
import { contained } from "./contained";

export type MediaKind = "image" | "video" | "audio" | "pdf" | "file";

interface KindMeta {
  icon: LucideIcon;
  empty: string;
  /** What the file picker offers. */
  accept: string;
  accepts(mime: string): boolean;
  refusal: string;
  linkPlaceholder: string;
}

const KINDS: Record<MediaKind, KindMeta> = {
  image: {
    icon: ImageIcon,
    empty: t("Ajouter une image"),
    accept: "image/png,image/jpeg,image/gif,image/webp,image/avif",
    accepts: (mime) => isImage({ mime }),
    refusal: t("Formats d'image acceptés : PNG, JPEG, GIF, WebP et AVIF."),
    linkPlaceholder: t("Ou collez l'adresse d'une image"),
  },
  video: {
    icon: Video,
    empty: t("Ajouter une vidéo"),
    accept: "video/mp4,video/webm,video/ogg",
    accepts: (mime) => /^video\/(mp4|webm|ogg)$/.test(mime),
    refusal: t("Formats de vidéo acceptés : MP4, WebM et Ogg."),
    linkPlaceholder: t("Ou collez un lien YouTube, Vimeo, Loom ou l'adresse d'une vidéo"),
  },
  audio: {
    icon: AudioLines,
    empty: t("Ajouter un fichier audio"),
    accept: "audio/*",
    accepts: (mime) => /^audio\/(mpeg|mp4|ogg|wav|webm|aac|flac|x-m4a)$/.test(mime),
    refusal: t("Formats audio acceptés : MP3, M4A, Ogg, WAV, WebM, AAC et FLAC."),
    linkPlaceholder: t("Ou collez l'adresse d'un fichier audio"),
  },
  pdf: {
    icon: FileText,
    empty: t("Ajouter un PDF"),
    accept: "application/pdf",
    accepts: (mime) => mime === "application/pdf",
    refusal: t("Ce fichier n'est pas un PDF."),
    linkPlaceholder: t("Ou collez l'adresse d'un PDF"),
  },
  file: {
    icon: Paperclip,
    empty: t("Joindre un fichier"),
    accept: "",
    accepts: () => true,
    refusal: "",
    linkPlaceholder: t("Ou collez l'adresse d'un fichier"),
  },
};

const isKind = (value: unknown): value is MediaKind => typeof value === "string" && value in KINDS;

/** The block that best shows a file, from its type. */
function kindOf(mime: string): MediaKind {
  return (["image", "video", "audio", "pdf"] as const).find((kind) => KINDS[kind].accepts(mime)) ?? "file";
}

const fileAttrs = (file: FileRef) => ({ src: file.url, name: file.name, size: file.size, mime: file.mime });

/** An image, a video, a sound, a PDF or any other file: stored on this server, or shown from a link. */
export const Media = Node.create({
  name: "media",
  group: "block",
  atom: true,
  // Moved with the block handle; a native drag would start whenever the pointer travels over the player.
  draggable: false,

  addAttributes() {
    return {
      kind: dataAttr("kind", { fallback: "file" }),
      src: dataAttr("src"),
      name: dataAttr("name"),
      size: dataAttr("size", { numeric: true }),
      mime: dataAttr("mime"),
      /** Displayed width of an image in pixels, or null for its natural size. */
      width: dataAttr("width", { numeric: true }),
      caption: dataAttr("caption", { fallback: "" }),
      /** The address a PDF was brought in from, kept so that one can tell where it came from. */
      source: dataAttr("source"),
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="media"]' },
      {
        // An image copied from a web page keeps pointing at where it comes from.
        tag: "img[src]",
        getAttrs: (element) => {
          const src = normalizeUrl(element.getAttribute("src") ?? "");
          return src ? { kind: "image", src, caption: element.getAttribute("alt") ?? "" } : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "media" }, HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(MediaView));
  },

  addProseMirrorPlugins() {
    return [uploads()];
  },
});

function MediaView({ node, editor, updateAttributes, selected }: ReactNodeViewProps) {
  const kind = isKind(node.attrs.kind) ? node.attrs.kind : "file";
  const src = normalizeUrl(textOf(node.attrs.src));
  const editable = useEditable(editor);
  const meta = KINDS[kind];
  const inserted = useJustInserted(node);

  return (
    <NodeViewWrapper className="block-media" data-kind={kind}>
      {src ? (
        <Filled kind={kind} src={src} node={node} editable={editable} selected={selected} update={updateAttributes} />
      ) : editable ? (
        <Source kind={kind} startOpen={inserted} onDone={(attrs) => fillBlock(editor, updateAttributes, attrs)} />
      ) : (
        <EmptyBlock icon={<meta.icon className="size-4" />}>{meta.empty}</EmptyBlock>
      )}
    </NodeViewWrapper>
  );
}

type Sending = { status: "idle" } | { status: "sending"; name: string } | { status: "error"; message: string };

/** The empty state: choose a file to send, or paste a link. */
function Source({ kind, startOpen, onDone }: { kind: MediaKind; startOpen: boolean; onDone(attrs: Record<string, unknown>): void }) {
  const meta = KINDS[kind];
  const [open, setOpen] = useState(startOpen);
  const [sending, setSending] = useState<Sending>({ status: "idle" });
  const picker = useRef<HTMLInputElement>(null);

  const send = (file: File | undefined) => {
    if (!file) return;
    if (!meta.accepts(file.type)) return setSending({ status: "error", message: meta.refusal });
    setSending({ status: "sending", name: file.name });
    uploadFile(file).then(
      (stored) => onDone(fileAttrs(stored)),
      (error: unknown) => setSending({ status: "error", message: error instanceof Error ? error.message : t("L'envoi du fichier a échoué.") }),
    );
  };

  // A PDF of another site is brought onto this one, where it can be shown in the page; if it
  // cannot be, it stays a link to open.
  const link = (url: string) => {
    if (kind !== "pdf") return onDone({ src: url });
    setSending({ status: "sending", name: hostOf(url) || url });
    importPdf(url).then(
      (stored) => onDone({ ...fileAttrs(stored), source: url }),
      (error: unknown) => {
        notify(t("Le PDF n'a pas pu être affiché dans la page ({reason}) : il reste un lien.", { reason: error instanceof Error ? error.message : t("erreur inconnue") }));
        onDone({ src: url });
      },
    );
  };

  if (sending.status === "sending") {
    return (
      <div className="block-empty" role="status">
        <Spinner />
        <span className="truncate">{t("Envoi de {name}…", { name: sending.name })}</span>
      </div>
    );
  }
  if (!open) {
    return (
      <EmptyBlock icon={<meta.icon className="size-4" />} onClick={() => setOpen(true)}>
        {meta.empty}
      </EmptyBlock>
    );
  }
  return (
    <div className="block-source">
      <div className="flex items-center gap-2 text-muted">
        <meta.icon className="size-4 flex-none" />
        {meta.empty}
      </div>
      {sending.status === "error" && (
        <p role="alert" className="text-sm text-danger">
          {sending.message}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" autoFocus={startOpen} className="flex-none" onClick={() => picker.current?.click()}>
          <Upload className="size-4" /> {sending.status === "error" ? t("Choisir un autre fichier") : t("Importer un fichier")}
        </Button>
        <input
          ref={picker}
          type="file"
          hidden
          accept={meta.accept || undefined}
          onChange={(event) => {
            send(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <UrlForm className="min-w-56 flex-1" placeholder={meta.linkPlaceholder} submitLabel={t("Intégrer")} onSubmit={link} />
      </div>
      <p className="text-xs text-faint">{t("50 Mo maximum par fichier.")}</p>
    </div>
  );
}

interface FilledProps {
  kind: MediaKind;
  src: string;
  node: ReactNodeViewProps["node"];
  editable: boolean;
  selected: boolean;
  update(attrs: Record<string, unknown>): void;
}

function Filled({ kind, src, node, editable, selected, update }: FilledProps) {
  const name = textOf(node.attrs.name) || safeDecode(src.split(/[?#]/)[0]!.split("/").pop() || hostOf(src));
  const stored = isStoredFile(src);

  if (kind === "image") return <Picture src={src} name={name} node={node} editable={editable} selected={selected} update={update} />;

  if (kind === "video") {
    const player = toEmbed(src);
    return (
      <figure>
        {player.src !== src && player.ratio ? (
          <iframe
            src={player.src}
            title={name}
            loading="lazy"
            sandbox={FRAME_SANDBOX}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="fullscreen; picture-in-picture; encrypted-media"
            className="block-frame"
            style={{ aspectRatio: `${1 / player.ratio}` }}
          />
        ) : (
          <video controls preload="metadata" src={src} className="block-player" />
        )}
        <Caption node={node} editable={editable} selected={selected} update={update} />
      </figure>
    );
  }

  if (kind === "audio") {
    return (
      <figure>
        <audio controls preload="metadata" src={src} className="w-full" />
        <Caption node={node} editable={editable} selected={selected} update={update} />
      </figure>
    );
  }

  // Only a PDF kept on this server is shown in place: a viewer cannot be sandboxed, so a foreign
  // address is offered as a link instead of being given a frame in the page.
  if (kind === "pdf" && stored) {
    return (
      <figure>
        <iframe src={src} title={name} loading="lazy" className="block-frame h-[560px]" />
        <FileLine icon={FileText} src={src} name={name} size={node.attrs.size} stored />
      </figure>
    );
  }

  return <FileLine icon={KINDS[kind].icon} src={src} name={name} size={node.attrs.size} stored={stored} card />;
}

function FileLine({ icon: Icon, src, name, size, stored, card }: { icon: LucideIcon; src: string; name: string; size: unknown; stored: boolean; card?: boolean }) {
  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      download={stored ? name : undefined}
      className={card ? "block-file" : "block-file-line"}
      // The editor handles clicks on links itself; this one simply opens.
      onClick={(event) => event.stopPropagation()}
    >
      <Icon className="size-4 flex-none text-muted" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="flex-none text-xs text-faint">{typeof size === "number" ? formatBytes(size) : hostOf(src)}</span>
      <Download className="size-4 flex-none text-faint" aria-label={stored ? t("Télécharger") : t("Ouvrir")} />
    </a>
  );
}

const MIN_WIDTH = 80;

function Picture({ src, name, node, editable, selected, update }: Omit<FilledProps, "kind"> & { name: string }) {
  const frame = useRef<HTMLElement>(null);
  const saved = typeof node.attrs.width === "number" ? node.attrs.width : null;
  const resize = useResize(saved);
  const [broken, setBroken] = useState(false);
  const width = resize.size ?? saved;

  const drag = (side: -1 | 1) => (event: React.PointerEvent) => {
    const element = frame.current;
    const room = element?.parentElement?.clientWidth;
    if (!element || !room) return;
    resize.start(event, {
      axis: "x",
      from: Math.round(element.getBoundingClientRect().width),
      min: MIN_WIDTH,
      max: room,
      // The image stays centred: each side moves as much as the pointer.
      factor: side * 2,
      commit: (next) => update({ width: next }),
    });
  };

  if (broken) return <FileLine icon={ImageIcon} src={src} name={`${name} (image indisponible)`} size={null} stored={false} card />;
  return (
    // The frame holds the caption too, so that it stays under a narrowed image.
    <figure ref={frame} className="block-picture" style={{ width: width ?? undefined }}>
      <div className="relative">
        <img
          src={src}
          alt={textOf(node.attrs.caption) || name}
          draggable={false}
          loading="lazy"
          // With a chosen width the image fills its frame; without one it keeps its natural size.
          style={width ? { width: "100%" } : undefined}
          onError={() => setBroken(true)}
        />
        {editable && (
          <>
            <span className="block-resize left-1" aria-hidden onPointerDown={drag(-1)} />
            <span className="block-resize right-1" aria-hidden onPointerDown={drag(1)} />
          </>
        )}
      </div>
      <Caption node={node} editable={editable} selected={selected} update={update} />
    </figure>
  );
}

function Caption({ node, editable, selected, update }: Pick<FilledProps, "node" | "editable" | "selected" | "update">) {
  const caption = textOf(node.attrs.caption);
  const { draft, change, flush } = useDraft(caption, (next) => update({ caption: next }));
  const [focused, setFocused] = useState(false);

  if (!editable) return caption ? <figcaption className="block-caption">{caption}</figcaption> : null;
  if (!draft && !selected && !focused) return null;
  return (
    <input
      value={draft}
      placeholder={t("Ajouter une légende")}
      aria-label={t("Légende")}
      className="block-caption"
      onChange={(event) => change(event.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        flush();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
      }}
    />
  );
}

// ---------------------------------------------------------------- pasted and dropped files

type UploadAction = { add: { id: string; pos: number; name: string } } | { remove: string };

const uploadKey = new PluginKey<DecorationSet>("mediaUpload");

/** The closest place, at or after a position, where a media block may stand. */
function blockBoundary(state: EditorState, pos: number): number {
  const type = state.schema.nodes.media!;
  const $pos = state.doc.resolve(pos);
  // Already between two blocks, in a callout, a column or a list item as much as in the page.
  if ($pos.parent.canReplaceWith($pos.index(), $pos.index(), type)) return pos;
  for (let depth = $pos.depth; depth > 0; depth--) {
    const index = $pos.indexAfter(depth - 1);
    if ($pos.node(depth - 1).canReplaceWith(index, index, type)) return $pos.after(depth);
  }
  return $pos.depth === 0 ? pos : state.doc.content.size;
}

function sendFiles(view: EditorView, files: File[], pos: number): void {
  const at = blockBoundary(view.state, pos);
  const act = (action: UploadAction) => view.state.tr.setMeta(uploadKey, action);
  // Files travel together, but each block waits for the ones before it so that they land in the order given.
  let earlier: Promise<void> = Promise.resolve();
  for (const file of files) {
    const id = newId();
    view.dispatch(act({ add: { id, pos: at, name: file.name } }));
    // The placeholder goes when a change from someone else rewrites the block next to it: the file
    // then lands where its place went.
    const place = follow(view, at);
    const upload = uploadFile(file);
    // A failure is reported in turn below; until then it must not count as unhandled.
    upload.catch(() => undefined);
    earlier = earlier
      .then(() => upload)
      .then(
        (stored) => {
          if (view.isDestroyed) return;
          // Read-only since: the server would refuse the block after it showed.
          if (!view.editable) return void view.dispatch(act({ remove: id }));
          const placeholder = uploadKey.getState(view.state)?.find(undefined, undefined, (spec) => spec.id === id)[0];
          const found = placeholder?.from ?? place();
          const from = found === null ? view.state.doc.content.size : blockBoundary(view.state, found);
          const type = view.state.schema.nodes.media!;
          const node = type.create({ kind: kindOf(stored.mime), ...fileAttrs(stored) });
          const tr = act({ remove: id });
          const $at = tr.doc.resolve(from);
          const before = $at.nodeBefore;
          // The empty line the file was pasted on is its natural place.
          const replaces = before?.type.name === "paragraph" && before.content.size === 0 && $at.parent.canReplaceWith($at.index() - 1, $at.index(), type);
          if (replaces) tr.replaceWith(from - before.nodeSize, from, node);
          else tr.insert(from, node);
          view.dispatch(tr);
        },
        (error: unknown) => {
          if (!view.isDestroyed) view.dispatch(act({ remove: id }));
          notify(error instanceof Error ? error.message : t("L'envoi du fichier a échoué."));
        },
      );
  }
}

/**
 * Files pasted or dropped in the text are sent to the server. While one travels, a placeholder
 * marks its place: it is only on this screen, the document gets the block once the file is stored.
 */
function uploads(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: uploadKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, current) {
        const set = current.map(tr.mapping, tr.doc);
        const action = tr.getMeta(uploadKey) as UploadAction | undefined;
        if (!action) return set;
        if ("remove" in action) return set.remove(set.find(undefined, undefined, (spec) => spec.id === action.remove));
        const { id, pos, name } = action.add;
        const widget = () => {
          const element = document.createElement("div");
          element.className = "block-empty block-uploading";
          element.setAttribute("role", "status");
          element.textContent = t("Envoi de {name}…", { name });
          return element;
        };
        // A placeholder moves after what lands at its place: the next file goes below the previous one.
        return set.add(tr.doc, [Decoration.widget(pos, widget, { id, key: id, side: 1 })]);
      },
    },
    props: {
      decorations: (state) => uploadKey.getState(state),
      handlePaste(view, event) {
        const data = event.clipboardData;
        // A spreadsheet or a text editor also puts a picture of the selection on the clipboard: text wins.
        if (!view.editable || !data?.files.length || data.getData("text/plain")) return false;
        sendFiles(view, [...data.files], view.state.selection.from);
        return true;
      },
      handleDrop(view, event, _slice, moved) {
        const files = event.dataTransfer?.files;
        if (!view.editable || moved || !files?.length) return false;
        event.preventDefault();
        const target = view.posAtCoords({ left: event.clientX, top: event.clientY });
        sendFiles(view, [...files], target?.pos ?? view.state.selection.from);
        return true;
      },
    },
  });
}
