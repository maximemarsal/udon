import { createRootRoute, createRoute, createRouter, Navigate, Outlet } from "@tanstack/react-router";
import { t } from "./i18n";
import { ROOT, useTree } from "./lib/hooks";
import { setHomeNavigation, useStore } from "./lib/store";
import { PageScreen } from "./page/PageScreen";
import { PublicForm } from "./public/PublicForm";
import { PublicPage } from "./public/PublicPage";
import { BootError, FirstRun, FullPageSpinner, InviteScreen, Login, NoWorkspace, ResetPasswordScreen, Setup } from "./screens/Auth";
import { createPage, Shell } from "./shell/Shell";
import { Button, Toasts } from "./ui";

const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
      <Toasts />
    </>
  ),
});

/** Everything behind the account: shows the right entry screen until the workspace is loaded. */
function AppLayout() {
  const boot = useStore((state) => state.boot);
  const setupRequired = useStore((state) => state.instance.setupRequired);
  if (boot === "loading") return <FullPageSpinner />;
  if (boot === "error") return <BootError />;
  if (boot === "anonymous") return setupRequired ? <FirstRun /> : <Login />;
  if (boot === "setup") return <Setup />;
  if (boot === "no-workspace") return <NoWorkspace />;
  return (
    <Shell>
      <Outlet />
    </Shell>
  );
}

function Home() {
  const tree = useTree();
  const first = tree.get(ROOT)?.[0];
  if (first) return <Navigate to="/p/$pageId" params={{ pageId: first.id }} replace />;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
      <p className="text-lg font-medium">{t("Cet espace est vide")}</p>
      <p className="text-muted">{t("Créez une première page pour commencer.")}</p>
      <Button variant="primary" onClick={() => createPage(null, "page", [])}>
        {t("Nouvelle page")}
      </Button>
    </div>
  );
}

const appRoute = createRoute({ getParentRoute: () => rootRoute, id: "app", component: AppLayout });
const homeRoute = createRoute({ getParentRoute: () => appRoute, path: "/", component: Home });
export const pageRoute = createRoute({ getParentRoute: () => appRoute, path: "/p/$pageId", component: PageScreen });
const inviteRoute = createRoute({ getParentRoute: () => rootRoute, path: "/invite/$token", component: InviteScreen });
/** The link of a mail, or of `udon reset-password`, to choose a new password. */
const resetRoute = createRoute({ getParentRoute: () => rootRoute, path: "/reset/$token", component: ResetPasswordScreen });

/** A page read through its public link: no account, no workspace around it. */
export const publicRoute = createRoute({ getParentRoute: () => rootRoute, path: "/public/$token", component: PublicPage });

/** A form answered through its public link, without an account. */
const formRoute = createRoute({ getParentRoute: () => rootRoute, path: "/form/$token", component: PublicForm });

export const router = createRouter({
  routeTree: rootRoute.addChildren([appRoute.addChildren([homeRoute, pageRoute]), inviteRoute, resetRoute, publicRoute, formRoute]),
  defaultPreload: false,
});

// Opening another workspace starts from its home.
setHomeNavigation(() => router.navigate({ to: "/" }));

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
