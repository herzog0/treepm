import { describe, expect, it } from "vitest";
import { compareTicketNumbers, formatTicketKey, parseTicketKey, ticketKeyNumberText } from "./ticket-key.js";
import { mentionedKeys, scanTicketKeys, scanTicketRefs } from "./mentions.js";
import { searchTickets } from "./search.js";
import { inSiblingOrder } from "./sibling-order.js";

describe("formatTicketKey", () => {
  it("makes the origin key with the number and the local key with an L before it", () => {
    expect(formatTicketKey("ABC", { number: 12, local: false })).toBe("ABC-12");
    expect(formatTicketKey("ABC", { number: 3, local: true })).toBe("ABC-L3");
  });
  it("shows the number alone for the series text", () => {
    expect(ticketKeyNumberText({ number: 3, local: true })).toBe("L3");
    expect(ticketKeyNumberText({ number: 3, local: false })).toBe("3");
  });
});

describe("parseTicketKey", () => {
  it("reads both series, ignoring case and a leading #", () => {
    expect(parseTicketKey("ABC-12")).toEqual({ project: "ABC", number: 12, local: false });
    expect(parseTicketKey("abc-l3")).toEqual({ project: "ABC", number: 3, local: true });
    expect(parseTicketKey(" #ABC-L3 ")).toEqual({ project: "ABC", number: 3, local: true });
  });
  it("refuses what is not a key: no number, zero, leading zero, other letters, too big", () => {
    for (const text of ["ABC", "ABC-", "ABC-0", "ABC-L0", "ABC-012", "ABC-X3", "ABC-LL3", "ABC-3L", "ABC-2147483648", "1ABC-3", "ABC-L"]) {
      expect(parseTicketKey(text), text).toBeNull();
    }
  });
  it("accepts the largest number", () => {
    expect(parseTicketKey("ABC-L2147483647")?.number).toBe(2147483647);
  });
  it("round-trips through formatTicketKey", () => {
    for (const ticket of [{ number: 1, local: false }, { number: 9, local: true }]) {
      expect(parseTicketKey(formatTicketKey("ABC", ticket))).toMatchObject(ticket);
    }
  });
});

describe("compareTicketNumbers", () => {
  it("puts the origin series before the local one, then orders by number", () => {
    const list = [{ number: 1, local: true }, { number: 20, local: false }, { number: 2, local: false }, { number: 3, local: true }];
    expect([...list].sort(compareTicketNumbers)).toEqual([{ number: 2, local: false }, { number: 20, local: false }, { number: 1, local: true }, { number: 3, local: true }]);
  });
});

describe("mentions of local keys", () => {
  it("scans ABC-L3 as one key, hashed or not, and does not cut it at the L", () => {
    expect(scanTicketKeys("ver ABC-L3 e ABC-12").map((m) => m.key)).toEqual(["ABC-L3", "ABC-12"]);
    expect(mentionedKeys("a #ABC-L3, b ABC-L3")).toEqual(["ABC-L3"]);
    expect(scanTicketRefs("#ABC-L3")[0]).toMatchObject({ key: "ABC-L3", hashed: true });
  });
  it("does not take a word glued after the number as part of the key", () => {
    expect(scanTicketKeys("ABC-L3x ABC-L ABC-LL3")).toEqual([]);
  });
});

describe("search by local key", () => {
  const t = (id: string, number: number, local: boolean, title: string) => ({ id, key: formatTicketKey("ABC", { number, local }), number, local, title, descriptionExcerpt: "" });
  const list = [t("o3", 3, false, "Alpha"), t("l3", 3, true, "Beta")];
  it("finds by the whole key", () => {
    expect(searchTickets("abc-l3", list, 5).map((x) => x.id)).toEqual(["l3"]);
    expect(searchTickets("abc-3", list, 5).map((x) => x.id)).toEqual(["o3"]);
  });
  it("finds by L3 and by the bare number, each in its series", () => {
    expect(searchTickets("L3", list, 5).map((x) => x.id)).toEqual(["l3"]);
    expect(searchTickets("l3", list, 5).map((x) => x.id)).toEqual(["l3"]);
    expect(searchTickets("3", list, 5).map((x) => x.id)).toEqual(["o3"]);
  });
});

describe("sibling order with series", () => {
  it("puts the origin series before the local one at the same step and priority", () => {
    const node = (id: string, number: number, local: boolean) => ({ id, parentId: null, number, local, priority: 0, status: "todo" as const });
    const sorted = inSiblingOrder([node("l1", 1, true), node("o9", 9, false), node("o2", 2, false)], []);
    expect(sorted.map((x) => x.id)).toEqual(["o2", "o9", "l1"]);
  });
});
