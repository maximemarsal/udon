import type { ID } from "@app/shared";
import { lazy, Suspense } from "react";
import { Spinner } from "../ui";

let loading: Promise<typeof import("./Editor")> | null = null;

/**
 * The editor is the heaviest part of the interface, and it can itself hold a database that opens
 * rows with an editor in them: kept out of the first file, it keeps that file light and the imports
 * acyclic. Nearly every screen shows a page, so its code is asked for as the application starts,
 * alongside the data, rather than once the data has come and the page is drawn.
 */
export function loadEditor(): Promise<typeof import("./Editor")> {
  loading ??= import("./Editor").catch((error: unknown) => {
    // Offline, or a new version replaced the files: the next page opened tries again.
    loading = null;
    throw error;
  });
  return loading;
}

const Loaded = lazy(() => loadEditor().then((module) => ({ default: module.Editor })));

/** The body of a page. Same contract as `Editor`, fetched the first time a page is opened. */
export function Editor(props: { pageId: ID; editable: boolean }) {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      }
    >
      <Loaded {...props} />
    </Suspense>
  );
}
