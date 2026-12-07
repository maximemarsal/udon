import { parseAst } from "vite";
import { describe, expect, test } from "vitest";
import { en } from "../src/i18n/en";

/**
 * The English dictionary is checked against the code rather than by hand: every text the web app translates,
 * and every message the server or the shared package may send it, must be in `en.ts`, and nothing else.
 */

type Sources = Record<string, string>;

const I18N = "../src/i18n/index.ts";
// Vite reads the options of `import.meta.glob` at build time: they have to be written out each time.
const web: Sources = import.meta.glob<string>("../src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const remote: Sources = {
  ...import.meta.glob<string>("../../server/src/**/*.ts", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob<string>("../../../packages/shared/src/**/*.ts", { query: "?raw", import: "default", eager: true }),
};

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

/** Every node of the syntax tree of a file, depth first. */
function* walk(value: unknown): Generator<Node> {
  if (Array.isArray(value)) {
    for (const item of value) yield* walk(item);
  } else if (value && typeof value === "object") {
    if (typeof (value as Node).type === "string") yield value as Node;
    for (const child of Object.values(value)) if (child && typeof child === "object") yield* walk(child);
  }
}

function parse(path: string, source: string): Node[] {
  return [...walk(parseAst(source, { lang: path.endsWith("x") ? "tsx" : "ts" }, path))];
}

/** The text of a string literal, or of a template literal without `${}`; null for anything computed. */
function literal(node: Node | undefined): string | null {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  const quasis = node?.quasis as { value: { cooked: string } }[] | undefined;
  if (node?.type === "TemplateLiteral" && quasis?.length === 1) return quasis[0]!.value.cooked;
  return null;
}

const calleeName = (node: Node) => ((node.callee as Node).type === "Identifier" ? ((node.callee as Node).name as string) : null);
const args = (node: Node) => node.arguments as Node[];

// ------------------------------------------------------------------ what the web app translates

const keys = new Set<string>();
/** Calls whose text is computed: the test cannot tell whether it is translated. */
const computed: string[] = [];

for (const [path, source] of Object.entries(web)) {
  // The i18n module passes on the texts it is given: it is the implementation, not a caller.
  const report = (node: Node) => path !== I18N && computed.push(`${path}: ${source.slice(node.start, node.end)}`);
  for (const node of parse(path, source)) {
    if (node.type !== "CallExpression") continue;
    const name = calleeName(node);
    const texts =
      name === "t" || name === "rich" ? [args(node)[0]] : name === "plural" ? args(node).slice(1, 3) : name === "tContext" ? [args(node)[1]] : [];
    for (const text of texts) {
      const value = literal(text);
      const context = name === "tContext" ? literal(args(node)[0]) : "";
      if (value === null || context === null) report(node);
      else keys.add(name === "tContext" ? `${value} [${context}]` : value);
    }
  }
}

/** `remoteTemplates`, read from the source: importing the module would need a browser. */
const templates = parse(I18N, web[I18N]!)
  .filter((node) => node.type === "VariableDeclarator" && (node.id as Node).name === "remoteTemplates")
  .flatMap((node) => ((node.init as Node).elements as Node[]).map((element) => literal(element)!));

// ------------------------------------------------------------------ what the server and the shared package send

/** A message with its values replaced by `{}`, to compare a template literal with a template of the dictionary. */
const shape = (text: string) => text.replace(/\{\w+\}/g, "{}");
const templateShapes = new Set(templates.map(shape));

const messages = new Set<string>();
/** Messages that carry a value and have no entry in `remoteTemplates`: the web app could not translate them. */
const untemplated: string[] = [];

for (const [path, source] of Object.entries(remote)) {
  for (const node of parse(path, source)) {
    let message: Node | undefined;
    // `new ApiError(status, message)`, `new FormulaError(message)`, `expectOp(operator, message)`, `{ error: message }`.
    if (node.type === "NewExpression" && calleeName(node) === "ApiError") message = args(node)[1];
    else if (node.type === "NewExpression" && calleeName(node) === "FormulaError") message = args(node)[0];
    else if (node.type === "CallExpression" && calleeName(node) === "expectOp") message = args(node)[1];
    else if (node.type === "Property" && (node.key as Node).name === "error") message = node.value as Node;
    if (!message) continue;
    const text = literal(message);
    if (text !== null) messages.add(text);
    else if (message.type === "TemplateLiteral") {
      const parts = (message.quasis as { value: { cooked: string } }[]).map((quasi) => quasi.value.cooked).join("{}");
      if (!templateShapes.has(parts)) untemplated.push(`${path}: ${source.slice(message.start, message.end)}`);
    }
    // Anything else forwards a message written elsewhere (`error.message`, a hint passed along).
  }
}

// ------------------------------------------------------------------ the checks

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

describe("English dictionary", () => {
  test("finds the sources", () => {
    expect(Object.keys(web).length).toBeGreaterThan(50);
    expect(keys.size).toBeGreaterThan(500);
    expect(messages.size).toBeGreaterThan(30);
    expect(templates.length).toBeGreaterThan(5);
  });

  test("every translated text is written out where it is translated", () => {
    expect(computed).toEqual([]);
  });

  test("every text has an English translation", () => {
    const wanted = new Set([...keys, ...messages, ...templates]);
    expect([...wanted].filter((key) => !Object.hasOwn(en, key))).toEqual([]);
  });

  test("every translation is still used", () => {
    const used = new Set([...keys, ...messages, ...templates]);
    expect(Object.keys(en).filter((key) => !used.has(key))).toEqual([]);
  });

  test("every translation keeps the placeholders of its key", () => {
    const mismatched = Object.entries(en).filter(([key, value]) => placeholders(key).join() !== placeholders(value).join());
    expect(mismatched).toEqual([]);
  });

  test("every server or formula message that carries a value has a template", () => {
    expect(untemplated).toEqual([]);
  });
});
