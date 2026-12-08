import { createHash, createHmac, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

/**
 * Where the content of uploaded files lives: a folder of the server by default, or an S3-compatible
 * bucket (AWS, Scaleway, OVH, MinIO, Cloudflare R2…). Who may read a file is decided before, by
 * the server: a bucket is never reached by browsers, and needs no public access.
 */
export interface FileStore {
  put(id: string, bytes: Buffer, mime: string): Promise<void>;
  /** The content, or the bytes from `start` to `end` included. Fails when there is no such file. */
  read(id: string, range?: { start: number; end: number }): Promise<ReadableStream>;
  remove(id: string): Promise<void>;
}

export function diskStore(folder: string): FileStore {
  const location = (id: string) => path.join(folder, id);
  return {
    async put(id, bytes) {
      await mkdir(folder, { recursive: true });
      // Written aside, then named: a file is there whole or not at all, even if the process stops half-way.
      const partial = `${location(id)}.${randomBytes(6).toString("hex")}.partial`;
      const handle = await open(partial, "w", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } catch (error) {
        await handle.close();
        await unlink(partial).catch(() => undefined);
        throw error;
      }
      await handle.close();
      await rename(partial, location(id));
    },
    async read(id, range) {
      // Checked first: a stream that fails once the answer has started cannot turn into a 404.
      await stat(location(id));
      return Readable.toWeb(createReadStream(location(id), range)) as ReadableStream;
    },
    async remove(id) {
      // Already gone is removed; anything else (no permission, a disk error) fails, and the file's
      // record stays for the next attempt.
      await unlink(location(id)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    },
  };
}

export interface S3Settings {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** For services other than AWS: their address, such as `https://s3.fr-par.scw.cloud`. */
  endpoint: string | null;
  /** The bucket in the path rather than in the host name: what MinIO and most other services expect. */
  pathStyle: boolean;
  /** Folder of the bucket the files go in. */
  prefix: string;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** The key AWS Signature Version 4 signs with, derived from the secret for one day, region and service. */
export function signingKey(secret: string, day: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), service), "aws4_request");
}

/** Each segment of a path, encoded the way Signature Version 4 expects (`/` kept between them). */
const encodePath = (pathname: string) =>
  pathname
    .split("/")
    .map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");

export interface SignedRequest {
  method: string;
  /** Already encoded, as sent. */
  path: string;
  query?: string;
  /** Every header to sign, `host` included. */
  headers: Record<string, string>;
  payloadHash: string;
}

/**
 * AWS Signature Version 4: the `Authorization` header for a request. Every header given is signed;
 * the request must then be sent with exactly those headers.
 */
export function authorization(request: SignedRequest, credentials: { accessKeyId: string; secretAccessKey: string }, scope: { time: string; region: string; service: string }): string {
  const names = Object.keys(request.headers)
    .map((name) => name.toLowerCase())
    .sort();
  const lower = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, " ")]));
  const signedHeaders = names.join(";");
  const canonical = [
    request.method,
    request.path,
    request.query ?? "",
    names.map((name) => `${name}:${lower[name]}\n`).join(""),
    signedHeaders,
    request.payloadHash,
  ].join("\n");
  const day = scope.time.slice(0, 8);
  const credentialScope = `${day}/${scope.region}/${scope.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", scope.time, credentialScope, sha256(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(credentials.secretAccessKey, day, scope.region, scope.service)).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

class StorageError extends Error {
  constructor(
    action: string,
    readonly status: number,
    detail: string,
  ) {
    super(`File storage: ${action} answered ${status}${detail ? ` (${detail.slice(0, 200)})` : ""}`);
    this.name = "StorageError";
  }
}

/** Whether a failure to read a file says it is not there, rather than that the store could not be read. */
export function isMissingFile(error: unknown): boolean {
  if (error instanceof StorageError) return error.status === 404;
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

export function s3Store(settings: S3Settings): FileStore {
  const base = new URL(settings.endpoint ?? `https://s3.${settings.region}.amazonaws.com`);
  const host = settings.pathStyle ? base.host : `${settings.bucket}.${base.host}`;
  const prefix = settings.prefix.replace(/^\/+|\/+$/g, "");

  const send = async (method: "PUT" | "GET" | "DELETE", id: string, options: { body?: Buffer; headers?: Record<string, string> } = {}) => {
    const key = prefix ? `${prefix}/${id}` : id;
    const pathname = encodePath(`${base.pathname.replace(/\/$/, "")}${settings.pathStyle ? `/${settings.bucket}` : ""}/${key}`);
    const time = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
    const payloadHash = sha256(options.body ?? "");
    const headers: Record<string, string> = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": time, ...options.headers };
    headers.authorization = authorization({ method, path: pathname, headers, payloadHash }, settings, { time, region: settings.region, service: "s3" });
    delete headers.host; // set by fetch from the address
    return fetch(`${base.protocol}//${host}${pathname}`, { method, headers, body: options.body });
  };

  return {
    async put(id, bytes, mime) {
      const response = await send("PUT", id, { body: bytes, headers: { "content-type": mime } });
      if (!response.ok) throw new StorageError("PUT", response.status, await response.text());
    },
    async read(id, range) {
      const response = await send("GET", id, range ? { headers: { range: `bytes=${range.start}-${range.end}` } } : {});
      if (!response.ok || !response.body) throw new StorageError("GET", response.status, await response.text());
      return response.body;
    },
    async remove(id) {
      const response = await send("DELETE", id);
      if (!response.ok && response.status !== 404) throw new StorageError("DELETE", response.status, await response.text());
    },
  };
}
