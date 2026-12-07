import { describe, expect, it } from "vitest";
import { authorization, signingKey } from "../src/storage";

// The published test values of AWS Signature Version 4: the signing key of the IAM guide, and
// `get-vanilla` of the AWS test suite. Both use the example secret of the documentation.
const SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("signing requests for an S3 bucket", () => {
  it("derives the signing key of the day", () => {
    expect(signingKey(SECRET, "20120215", "us-east-1", "iam").toString("hex")).toBe("f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d");
  });

  it("signs a request as AWS does", () => {
    const header = authorization(
      { method: "GET", path: "/", headers: { Host: "example.amazonaws.com", "X-Amz-Date": "20150830T123600Z" }, payloadHash: EMPTY },
      { accessKeyId: "AKIDEXAMPLE", secretAccessKey: SECRET },
      { time: "20150830T123600Z", region: "us-east-1", service: "service" },
    );
    expect(header).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });
});

describe("an S3-compatible bucket", () => {
  it("stores, reads in parts and removes files, each request signed as sent", async () => {
    const { createServer } = await import("node:http");
    const { s3Store } = await import("../src/storage");
    const objects = new Map<string, Buffer>();
    const credentials = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: SECRET };
    const refused: string[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks);
        // The signature is computed again from what arrived: what was signed is what was sent.
        const signed = /SignedHeaders=([^,]+)/.exec(request.headers.authorization ?? "")?.[1]?.split(";") ?? [];
        const headers = Object.fromEntries(signed.map((name) => [name, String(request.headers[name] ?? "")]));
        const time = String(request.headers["x-amz-date"]);
        const expected = authorization({ method: request.method!, path: request.url!, headers, payloadHash: String(request.headers["x-amz-content-sha256"]) }, credentials, { time, region: "fr-par", service: "s3" });
        if (expected !== request.headers.authorization || !signed.includes("host")) {
          refused.push(`${request.method} ${request.url}`);
          return response.writeHead(403).end();
        }
        const key = request.url!;
        if (request.method === "PUT") return objects.set(key, body), response.writeHead(200).end();
        if (request.method === "DELETE") return objects.delete(key), response.writeHead(204).end();
        const object = objects.get(key);
        if (!object) return response.writeHead(404).end();
        const range = /^bytes=(\d+)-(\d+)$/.exec(String(request.headers.range ?? ""));
        if (!range) return response.writeHead(200).end(object);
        response.writeHead(206).end(object.subarray(Number(range[1]), Number(range[2]) + 1));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as import("node:net").AddressInfo;
    try {
      const store = s3Store({ bucket: "atelier", region: "fr-par", ...credentials, endpoint: `http://127.0.0.1:${port}`, pathStyle: true, prefix: "files" });
      await store.put("note é.txt", Buffer.from("Bonjour le chantier"), "text/plain");
      expect([...objects.keys()]).toEqual(["/atelier/files/note%20%C3%A9.txt"]);
      expect(await new Response(await store.read("note é.txt")).text()).toBe("Bonjour le chantier");
      expect(await new Response(await store.read("note é.txt", { start: 8, end: 9 })).text()).toBe("le");
      await store.remove("note é.txt");
      expect(objects.size).toBe(0);
      await expect(store.read("note é.txt")).rejects.toThrow(/404/);
      expect(refused).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
