import type { ID } from "@app/shared";
import { lazy, Suspense } from "react";
import { Spinner } from "../ui";

// The editor is the heaviest part of the interface, and it can itself hold a database that opens
// rows with an editor in them: loading it on demand keeps the first screen light and the imports acyclic.
const Loaded = lazy(() => import("./Editor").then((module) => ({ default: module.Editor })));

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
