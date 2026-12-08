import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Reading an address someone typed, from the server: for link previews and PDFs brought into a
 * page. Only the public internet is reached, never the server's own network.
 */

const MAX_REDIRECTS = 3;

/**
 * Addresses never reached: the server's own network, and everything that is not the public
 * internet. Without this, anyone with an account could make the server read its neighbours.
 */
const forbidden = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  forbidden.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  forbidden.addSubnet(network, prefix, "ipv6");
}

/** Whether an address is on the public internet. IPv4 written as IPv6 is judged by the IPv4 rules. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return !forbidden.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Resolves a name for the connection itself and refuses any private address: checked here, when
 * the socket is opened, a name cannot point elsewhere between a check and the request.
 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error, "", 0);
    const usable = addresses.filter((entry) => isPublicAddress(entry.address));
    if (usable.length === 0 || usable.length !== addresses.length) {
      return callback(Object.assign(new Error("private address"), { code: "EPRIVATE" }), "", 0);
    }
    if (options.all) return (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, usable);
    callback(null, usable[0]!.address, usable[0]!.family);
  });
};

export interface Fetched {
  /** Where the content was found, after redirects. */
  url: string;
  type: string;
  body: Buffer;
}

export interface FetchOptions {
  /** Sent as `accept`; the answer must also match `types`. */
  accept: string;
  types: RegExp;
  maxBytes: number;
  /** Past `maxBytes`: keep the start (`cut`), or give up (`refuse`). */
  tooLarge: "cut" | "refuse";
  timeoutMs: number;
}

/** Fetches a public address, following a few redirects, each checked like the first address. */
export function fetchPublic(address: string, options: FetchOptions, redirects = 0): Promise<Fetched | null> {
  return new Promise<Fetched | null>((settle) => {
    // A server that answers a byte at a time never goes idle: the whole exchange has a deadline too.
    const deadline = setTimeout(() => {
      request?.destroy();
      settle(null);
    }, options.timeoutMs);
    const resolve = (value: Fetched | null | Promise<Fetched | null>) => {
      clearTimeout(deadline);
      settle(value);
    };
    let request: http.ClientRequest | undefined;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return resolve(null);
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return resolve(null);
    // A literal address skips the name lookup: it is checked here instead.
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublicAddress(host)) return resolve(null);
    const client = url.protocol === "https:" ? https : http;
    request = client.get(
      url,
      {
        lookup: publicLookup,
        timeout: options.timeoutMs,
        headers: { "user-agent": "Mozilla/5.0 (compatible; workspace link reader)", accept: options.accept },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          if (redirects >= MAX_REDIRECTS) return resolve(null);
          return resolve(fetchPublic(new URL(response.headers.location, url).toString(), options, redirects + 1));
        }
        const type = response.headers["content-type"] ?? "";
        const declared = Number(response.headers["content-length"] ?? Number.NaN);
        if (status !== 200 || !options.types.test(type) || (options.tooLarge === "refuse" && declared > options.maxBytes)) {
          response.destroy();
          return resolve(null);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const done = () => resolve({ url: url.toString(), type, body: Buffer.concat(chunks).subarray(0, options.maxBytes) });
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size > options.maxBytes) {
            response.destroy();
            if (options.tooLarge === "cut") done();
            else resolve(null);
          }
        });
        response.on("end", done);
        response.on("error", () => resolve(null));
      },
    );
    request.on("timeout", () => request?.destroy());
    request.on("error", () => resolve(null));
  });
}

export interface Posted {
  status: number;
}

/** Why a delivery got no answer. Kept as a word the interface translates. */
export type PostFailure = "invalid" | "private" | "timeout" | "dns" | "refused" | "network";

export class PostError extends Error {
  constructor(readonly reason: PostFailure) {
    super(reason);
  }
}

/**
 * Sends a JSON body to an address and reports the status of the answer, whose body is read and
 * dropped. Redirects are not followed: the receiver answers where it was told to be. Only the public
 * internet is reached, unless `privateNetworks` is set by the operator (a receiver on the same network).
 * Rejects with a `PostError` saying why nothing came back.
 */
export function postJson(
  address: string,
  body: string,
  options: { headers: Record<string, string>; timeoutMs: number; privateNetworks: boolean },
): Promise<Posted> {
  return new Promise<Posted>((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return reject(new PostError("invalid"));
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return reject(new PostError("invalid"));
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!options.privateNetworks && isIP(host) && !isPublicAddress(host)) return reject(new PostError("private"));
    const client = url.protocol === "https:" ? https : http;
    let settled = false;
    const finish = (error: PostError | null, status = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve({ status });
    };
    const request = client.request(
      url,
      {
        method: "POST",
        ...(options.privateNetworks ? {} : { lookup: publicLookup }),
        timeout: options.timeoutMs,
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...options.headers },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        // What the receiver says is not kept: only whether it took the delivery.
        response.resume();
        response.on("end", () => finish(null, status));
        response.on("error", () => finish(null, status));
      },
    );
    const deadline = setTimeout(() => {
      request.destroy();
      finish(new PostError("timeout"));
    }, options.timeoutMs);
    request.on("timeout", () => {
      finish(new PostError("timeout"));
      request.destroy();
    });
    request.on("error", (error: NodeJS.ErrnoException) => {
      const reason: PostFailure =
        error.code === "EPRIVATE" ? "private" : error.code === "ENOTFOUND" || error.code === "EAI_AGAIN" ? "dns" : error.code === "ECONNREFUSED" ? "refused" : "network";
      finish(new PostError(reason));
    });
    request.end(body);
  });
}
