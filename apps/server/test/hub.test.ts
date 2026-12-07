import { describe, expect, it, vi } from "vitest";
import { Hub } from "../src/hub";

describe("re-checking who sees what", () => {
  it("runs one re-check at a time in a workspace, and folds those waiting into one", async () => {
    const hub = new Hub();
    const runs: (string[] | "all")[] = [];
    const running = new Map<string, number>();
    let overlapped = false;
    let sameWorkspaceOverlapped = false;
    hub.onAccessChanged(async (workspaceId, scope) => {
      running.set(workspaceId, (running.get(workspaceId) ?? 0) + 1);
      overlapped ||= [...running.values()].reduce((a, b) => a + b) > 1;
      sameWorkspaceOverlapped ||= running.get(workspaceId)! > 1;
      runs.push(scope.users === "all" ? "all" : [...scope.users].sort());
      await new Promise((resolve) => setTimeout(resolve, 20));
      running.set(workspaceId, running.get(workspaceId)! - 1);
    });
    const only = (...users: string[]) => ({ users: new Set(users), publicLinks: false });
    const first = hub.accessChanged("w", only("a"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await Promise.all([first, hub.accessChanged("w", only("b")), hub.accessChanged("w", only("c")), hub.accessChanged("other", only("x"))]);
    // Each re-check reads access as it is when it starts: the two that waited are answered by one.
    expect(runs).toEqual([["a"], ["x"], ["b", "c"]]);
    // Asked for before the first one has started, they are one re-check, as wide as all of them.
    await Promise.all([hub.accessChanged("w", only("d")), hub.accessChanged("w")]);
    expect(runs.slice(3)).toEqual(["all"]);
    expect(overlapped).toBe(true); // workspaces do not wait for each other…
    expect(sameWorkspaceOverlapped).toBe(false); // …but the re-checks of one workspace do.
  });

  it("reports a re-check that fails instead of failing whoever asked for it", async () => {
    const hub = new Hub();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    hub.onAccessChanged(async () => {
      throw new Error("lost connection");
    });
    await expect(hub.accessChanged("w")).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();
  });
});
