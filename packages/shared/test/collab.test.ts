import { describe, expect, it } from "vitest";
import { validMentions } from "../src/collab";

describe("validMentions", () => {
  const body = "Bonjour @Alice Martin et @Bruno";
  const alice = { userId: "a", start: 8, length: 13 };
  const bruno = { userId: "b", start: 25, length: 6 };

  it("keeps the mentions that sit on a name of the text, in the order of the text", () => {
    expect(validMentions(body, [bruno, alice])).toEqual([alice, bruno]);
  });

  it("drops what does not start on an @, runs past the text or names nothing", () => {
    expect(validMentions(body, [{ ...alice, start: 9 }])).toEqual([]);
    expect(validMentions(body, [{ ...bruno, length: 7 }])).toEqual([]);
    expect(validMentions(body, [{ ...alice, length: 1 }])).toEqual([]);
  });

  it("keeps the first of two mentions that overlap", () => {
    expect(validMentions(body, [alice, { userId: "c", start: 8, length: 6 }])).toEqual([alice]);
    expect(validMentions("@@Alice", [{ userId: "a", start: 0, length: 7 }, { userId: "a", start: 1, length: 6 }])).toEqual([
      { userId: "a", start: 0, length: 7 },
    ]);
  });
});
