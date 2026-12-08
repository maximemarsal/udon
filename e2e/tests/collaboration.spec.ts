import { expect, test, type Page } from "@playwright/test";
import { alice, bob, createWorkspace, inviteLink, join, windowFor, zip } from "./helpers";

/**
 * Two people, two windows, one workspace: what one writes the other sees without reloading, in
 * the text of a page and in a database; what one closes to the other disappears for them; and a
 * Notion export comes in through the interface.
 */
test.describe.configure({ mode: "serial" });

const WORKSPACE = "Atelier";
let first: Page;
let second: Page;

test.beforeAll(async ({ browser }) => {
  first = await windowFor(browser);
  second = await windowFor(browser);
  await createWorkspace(first, alice, WORKSPACE);
  await join(second, await inviteLink(first, WORKSPACE), bob);
});

test.afterAll(async () => {
  await first.context().close();
  await second.context().close();
});

const editor = (page: Page) => page.locator(".ProseMirror").first();
const sidebarPage = (page: Page, title: string) => page.getByRole("navigation", { name: "Pages" }).getByText(title, { exact: true });
/** A sidebar action: the one at the bottom, not the "+" that shows when the heading is hovered. */
const sideAction = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).last();
/** Adds a row to the open database and names it, once the new row's title is ready to be typed in. */
async function addRow(page: Page, title: string) {
  await page.getByRole("button", { name: "Nouvelle ligne" }).click();
  const cell = page.getByRole("grid").getByRole("textbox", { name: "Nom" });
  await expect(cell).toBeFocused();
  await cell.fill(title);
  await cell.press("Enter");
}

test("two people write in the same page and each sees the other's text at once", async () => {
  await sideAction(first, "Nouvelle page").click();
  const title = first.getByRole("textbox", { name: "Titre de la page" });
  await title.fill("Compte rendu");
  // Enter moves to the body only once it is there: opened when the server has the page, shown once synced.
  await expect(editor(first)).toBeVisible();
  await title.press("Enter");
  await expect(editor(first)).toBeFocused();
  await first.keyboard.type("Ordre du jour : le devis Durand.");

  // The page appears in Bruno's sidebar without a reload, and opens with Alice's text.
  await sidebarPage(second, "Compte rendu").click();
  await expect(editor(second)).toContainText("Ordre du jour : le devis Durand.");

  // Bruno adds a line at the end; Alice sees it while her page stays open.
  await editor(second).click();
  await second.keyboard.press("ControlOrMeta+End");
  await second.keyboard.press("Enter");
  await second.keyboard.type("Bruno appelle le client demain.");
  await expect(editor(first)).toContainText("Bruno appelle le client demain.");

  // And what Alice types now reaches Bruno's open page as she types it.
  await editor(first).click();
  await first.keyboard.press("ControlOrMeta+End");
  await first.keyboard.press("Enter");
  await first.keyboard.type("Alice prépare le devis.");
  await expect(editor(second)).toContainText("Alice prépare le devis.");

  // A title changed by one is the other's title too.
  await title.fill("Compte rendu du lundi");
  await expect(second.getByRole("textbox", { name: "Titre de la page" })).toHaveValue("Compte rendu du lundi");
});

test("a row added to a database by one appears for the other, with the values set there", async () => {
  await sideAction(first, "Nouvelle base de données").click();
  const title = first.getByRole("textbox", { name: "Titre de la page" });
  await title.fill("Devis");
  await title.press("Enter");

  await sidebarPage(second, "Devis").click();
  await addRow(first, "Devis Durand");
  await expect(second.getByRole("row").filter({ hasText: "Devis Durand" })).toBeVisible();

  await addRow(second, "Devis Martin");
  await expect(first.getByRole("row").filter({ hasText: "Devis Martin" })).toBeVisible();

  // A column added and a value set by one are the other's at once.
  await first.getByRole("button", { name: "Ajouter une propriété" }).click();
  await first.getByRole("button", { name: "Case à cocher" }).click();
  await first.keyboard.press("Escape");
  await first.getByRole("row").filter({ hasText: "Devis Durand" }).getByRole("checkbox", { name: "Case à cocher" }).click();
  await expect(second.getByRole("row").filter({ hasText: "Devis Durand" }).getByRole("checkbox", { name: "Case à cocher" })).toHaveAttribute("aria-checked", "true");
  await expect(second.getByRole("row").filter({ hasText: "Devis Martin" }).getByRole("checkbox", { name: "Case à cocher" })).toHaveAttribute("aria-checked", "false");
});

test("a page moved to the trash leaves the other's sidebar, and comes back when restored", async () => {
  await sidebarPage(first, "Compte rendu du lundi").click();
  await expect(sidebarPage(second, "Compte rendu du lundi")).toBeVisible();
  await first.getByRole("button", { name: "Actions sur la page" }).click();
  await first.getByRole("menuitem", { name: "Mettre à la corbeille" }).click();
  await expect(sidebarPage(second, "Compte rendu du lundi")).toHaveCount(0);

  await sideAction(first, "Corbeille").click();
  await first.getByRole("dialog").getByRole("button", { name: "Restaurer" }).first().click();
  await expect(sidebarPage(second, "Compte rendu du lundi")).toBeVisible();
});

test("a Notion export comes in from the workspace menu, and the other sees it", async () => {
  const id = () => crypto.randomUUID().replace(/-/g, "");
  const [guide, tasks] = [id(), id()];
  const archive = zip({
    [`Guide ${guide}.md`]: `# Guide\n\nBienvenue dans **le guide**.\n\n[Tâches](Guide%20${guide}/T%C3%A2ches%20${tasks}.csv)\n`,
    [`Guide ${guide}/Tâches ${tasks}.csv`]: "Nom,Statut\nAppeler Durand,À faire\nEnvoyer le devis,Fait\nRelancer,À faire\n",
  });

  await first.getByRole("button", { name: WORKSPACE }).first().click();
  await first.getByRole("menuitem", { name: "Importer depuis Notion" }).click();
  const chooser = first.waitForEvent("filechooser");
  await first.getByRole("button", { name: "Choisir le fichier ZIP" }).click();
  await (await chooser).setFiles({ name: "Export.zip", mimeType: "application/zip", buffer: archive });

  await expect(first.getByText("1 page importée, 1 base, 3 lignes, 0 fichier.")).toBeVisible();
  await expect(first.getByRole("textbox", { name: "Titre de la page" })).toHaveValue("Guide");
  await expect(editor(first)).toContainText("Bienvenue dans le guide.");
  await expect(first.getByRole("row").filter({ hasText: "Appeler Durand" })).toContainText("À faire");

  await sidebarPage(second, "Guide").click();
  await expect(second.getByRole("row").filter({ hasText: "Envoyer le devis" })).toContainText("Fait");
});
