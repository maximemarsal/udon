import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FileRef } from "@app/shared";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startServer } from "../src/server";

const here = path.dirname(fileURLToPath(import.meta.url));
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;
let cookie = "";
let workspaceId = "";

async function call(method: string, url: string, init: RequestInit = {}) {
  const response = await fetch(base + url, { method, ...init, headers: { origin: base, cookie, ...(init.headers as Record<string, string>) } });
  const setCookie = response.headers.getSetCookie();
  if (setCookie.length > 0) cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
  return response;
}
const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeAll(async () => {
  server = await startServer({
    port: 0,
    databaseUrl: process.env.TEST_DATABASE_URL ?? null,
    dataDir: null,
    appUrl: null,
    secret: "test-secret-test-secret-test-secret",
    migrationsDir: path.resolve(here, "../drizzle"),
    webDist: null,
  });
  base = `http://localhost:${server.port}`;
  await call("POST", "/api/auth/sign-up/email", json({ name: "Files", email: `files-${Date.now()}@example.test`, password: "correct horse battery" }));
  const setup = await call("POST", "/api/setup", json({ workspaceName: "Fichiers" }));
  workspaceId = ((await setup.json()) as { workspace: { id: string } }).workspace.id;
});

afterAll(async () => {
  await server.close();
});

async function upload(name: string, type: string, content: string) {
  const form = new FormData();
  form.append("file", new File([content], name, { type }));
  const response = await call("POST", `/api/workspaces/${workspaceId}/files`, { body: form });
  return { status: response.status, file: ((await response.json()) as { file?: FileRef }).file };
}

it("stores an upload and serves it back to members only", async () => {
  const { status, file } = await upload("note.png", "image/png", "pretend-png");
  expect(status).toBe(200);
  expect(file).toMatchObject({ name: "note.png", mime: "image/png", size: 11 });

  const served = await call("GET", file!.url);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-type")).toBe("image/png");
  expect(await served.text()).toBe("pretend-png");

  const part = await call("GET", file!.url, { headers: { range: "bytes=0-6" } });
  expect(part.status).toBe(206);
  expect(await part.text()).toBe("pretend");

  const anonymous = await fetch(base + file!.url);
  expect(anonymous.status).toBe(404);
});

it("never serves an uploaded page as a page of the site", async () => {
  const { file } = await upload("piège.html", "text/html", "<script>alert(1)</script>");
  const served = await call("GET", file!.url);
  expect(served.headers.get("content-type")).toBe("application/octet-stream");
  expect(served.headers.get("content-disposition")).toContain("attachment");
  expect(served.headers.get("content-security-policy")).toContain("sandbox");
});

it("brings in a PDF from an address only from the public internet", async () => {
  // The server itself, by name and by address: never read, whatever it serves.
  for (const url of [`${base}/api/instance`, `http://127.0.0.1:${server.port}/`, "file:///etc/hosts", "pas une adresse"]) {
    const response = await call("POST", `/api/workspaces/${workspaceId}/files/import`, json({ url }));
    expect(response.status, url).toBe(422);
  }
  const missing = await call("POST", `/api/workspaces/${workspaceId}/files/import`, json({}));
  expect(missing.status).toBe(400);
});
