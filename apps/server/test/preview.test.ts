import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readPreview } from "../src/features/preview";
import { fetchPublic, isPublicAddress } from "../src/features/outbound";

const fetchHead = (url: string) => fetchPublic(url, { accept: "text/html", types: /html/, maxBytes: 1024, tooLarge: "cut", timeoutMs: 2_000 });

describe("link previews", () => {
  it("read what a page says of itself, its own tags first", () => {
    const html = `<html><head>
      <title>Titre de l'onglet</title>
      <meta name="description" content="Description simple">
      <meta property="og:title" content="L&#39;Atelier &amp; Cie">
      <meta content='Menuiserie sur mesure' property='og:description'>
      <meta property="og:site_name" content="Atelier">
      </head><body><meta property="og:title" content="Pas celui-ci"></body></html>`;
    expect(readPreview(html)).toEqual({ title: "L'Atelier & Cie", description: "Menuiserie sur mesure", site: "Atelier" });
    expect(readPreview("<title>  Seul\n titre </title>")).toEqual({ title: "Seul titre", description: null, site: null });
  });

  it("never reach the server's own network", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.10", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  describe("against a page served on this machine", () => {
    let server: http.Server;
    let port = 0;
    beforeAll(async () => {
      server = http.createServer((request, response) => {
        if (request.url === "/away") return response.writeHead(302, { location: "http://127.0.0.1/" }).end();
        response.writeHead(200, { "content-type": "text/html" }).end("<title>Interne</title>");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    it("refuse it, by address and by name", async () => {
      expect(await fetchHead(`http://127.0.0.1:${port}/`)).toBeNull();
      expect(await fetchHead(`http://localhost:${port}/`)).toBeNull();
      expect(await fetchHead(`http://[::ffff:127.0.0.1]:${port}/`)).toBeNull();
      expect(await fetchHead(`file:///etc/passwd`)).toBeNull();
      expect(await fetchHead(`http://user:secret@example.com/`)).toBeNull();
    });
  });
});
