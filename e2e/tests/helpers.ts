import { crc32 } from "node:zlib";
import { expect, type Browser, type Page } from "@playwright/test";

export interface Person {
  name: string;
  email: string;
  password: string;
}

export const alice: Person = { name: "Alice", email: "alice@example.test", password: "mot-de-passe-alice" };
export const bob: Person = { name: "Bruno", email: "bruno@example.test", password: "mot-de-passe-bruno" };

/** A window of its own, with its own session: one person. */
export async function windowFor(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

/** The first run: the first account creates the workspace and owns it. */
export async function createWorkspace(page: Page, person: Person, workspace: string): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Nom de l'espace de travail").fill(workspace);
  await page.getByLabel("Votre nom").fill(person.name);
  await page.getByLabel("Adresse e-mail").fill(person.email);
  await page.getByLabel("Mot de passe").fill(person.password);
  await page.getByRole("button", { name: "Créer l'espace de travail" }).click();
  await expect(page.getByRole("textbox", { name: "Titre de la page" })).toBeVisible();
}

/** An invitation link, made from the members dialog as an administrator makes it. */
export async function inviteLink(page: Page, workspace: string): Promise<string> {
  await page.getByRole("button", { name: workspace }).first().click();
  await page.getByRole("menuitem", { name: "Membres et invitations" }).click();
  await page.getByRole("button", { name: "Créer un lien d'invitation pour des membres" }).click();
  const link = await page.getByRole("textbox", { name: "Lien d'invitation" }).inputValue();
  await page.keyboard.press("Escape");
  return link;
}

/** Someone new opens the link and creates their account. */
export async function join(page: Page, link: string, person: Person): Promise<void> {
  await page.goto(new URL(link).pathname);
  await page.getByLabel("Votre nom").fill(person.name);
  await page.getByLabel("Adresse e-mail").fill(person.email);
  await page.getByLabel("Mot de passe").fill(person.password);
  await page.getByRole("button", { name: "Créer mon compte et rejoindre" }).click();
  await expect(page.getByRole("textbox", { name: "Titre de la page" })).toBeVisible();
}

/** A stored (uncompressed) ZIP archive, as a Notion export is one. */
export function zip(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const name = Buffer.from(path, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
