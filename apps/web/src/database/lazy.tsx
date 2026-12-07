import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from "react";
import { Button, Spinner } from "../ui";
import { t } from "../i18n";

const LoadedView = lazy(() => import("./DatabaseView").then((module) => ({ default: module.DatabaseView })));
const LoadedProperties = lazy(() => import("./RowProperties").then((module) => ({ default: module.RowProperties })));

const loading = (
  <div className="flex justify-center py-6">
    <Spinner />
  </div>
);

/**
 * Keeps a failure inside a database (a value that cannot be computed, a corrupt setting) to that
 * database: without it React takes the whole screen down, the page and the sidebar with it.
 */
/**
 * The code of the view could not be fetched (offline, or a new version replaced the files). React keeps
 * that failure for good: only loading the page again fetches the code anew.
 */
const unfetched = (error: unknown) =>
  error instanceof Error && /dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(error.message);

class Contained extends Component<{ message: string; children: ReactNode }, { failed: boolean; error: unknown }> {
  state = { failed: false, error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  retry = () => {
    if (unfetched(this.state.error)) window.location.reload();
    else this.setState({ failed: false, error: null });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex items-center gap-3 py-6 text-sm text-muted">
        <span>{this.props.message}</span>
        <Button variant="outline" onClick={this.retry}>
          {t("Réessayer")}
        </Button>
      </div>
    );
  }
}

/**
 * Databases are a large part of the application, and plain pages never use it: their code is
 * fetched the first time a database or one of its rows is shown.
 */
export function DatabaseView(props: ComponentProps<typeof LoadedView>) {
  return (
    <Contained message={t("Cette base de données n'a pas pu s'afficher.")}>
      <Suspense fallback={loading}>
        <LoadedView {...props} />
      </Suspense>
    </Contained>
  );
}

export function RowProperties(props: ComponentProps<typeof LoadedProperties>) {
  return (
    <Contained message={t("Les propriétés de cette ligne n'ont pas pu s'afficher.")}>
      <Suspense fallback={loading}>
        <LoadedProperties {...props} />
      </Suspense>
    </Contained>
  );
}
