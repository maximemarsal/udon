import { describe, expect, it } from "vitest";
import { createApp, type Deps } from "../src/app";
import { CLIENT_IP_HEADER } from "../src/auth";

/**
 * The sign-in routes limit attempts per address. What is checked here is which address the
 * authentication library is given, for each way a request can claim one.
 */
function addressSeen(trustProxy: boolean, headers: Record<string, string>, socketAddress = "10.0.0.7"): Promise<string | null> {
  let seen: string | null = null;
  const auth = {
    handler: async (request: Request) => {
      seen = request.headers.get(CLIENT_IP_HEADER);
      return new Response("{}");
    },
  } as unknown as Deps["auth"];
  // Nothing else is reached by a sign-in: the other dependencies stay unused.
  const app = createApp({ auth, config: { webDist: null, appUrl: null, dataDir: null, trustProxy } } as Deps);
  const env = { incoming: { socket: { remoteAddress: socketAddress } } };
  return Promise.resolve(app.request("/api/auth/sign-in/email", { method: "POST", headers }, env)).then((response) => {
    expect(response.status).toBe(200);
    return seen;
  });
}

describe("the address a request comes from", () => {
  it("is the connection itself unless a proxy is declared, whatever the request claims", async () => {
    expect(await addressSeen(false, {})).toBe("10.0.0.7");
    expect(await addressSeen(false, { "x-forwarded-for": "203.0.113.9" })).toBe("10.0.0.7");
    expect(await addressSeen(false, { [CLIENT_IP_HEADER]: "203.0.113.9", "x-real-ip": "203.0.113.9" })).toBe("10.0.0.7");
  });

  it("is what the declared proxy reports: the last hop of X-Forwarded-For, never the client's own claim", async () => {
    expect(await addressSeen(true, { "x-forwarded-for": "203.0.113.9" })).toBe("203.0.113.9");
    // A client can prepend anything; the proxy appends the address it really saw.
    expect(await addressSeen(true, { "x-forwarded-for": "1.2.3.4, 198.51.100.4" })).toBe("198.51.100.4");
    expect(await addressSeen(true, { [CLIENT_IP_HEADER]: "1.2.3.4", "x-forwarded-for": "198.51.100.4" })).toBe("198.51.100.4");
    // The proxy said nothing: the connection is all there is to go by.
    expect(await addressSeen(true, { [CLIENT_IP_HEADER]: "1.2.3.4" })).toBe("10.0.0.7");
  });

  it("is never taken from the request when the connection has no address either", async () => {
    const auth = { handler: async (request: Request) => new Response(String(request.headers.has(CLIENT_IP_HEADER))) } as unknown as Deps["auth"];
    const app = createApp({ auth, config: { webDist: null, appUrl: null, dataDir: null, trustProxy: false } } as Deps);
    const response = await app.request("/api/auth/sign-in/email", { method: "POST", headers: { [CLIENT_IP_HEADER]: "203.0.113.9" } });
    expect(await response.text()).toBe("false");
  });
});
