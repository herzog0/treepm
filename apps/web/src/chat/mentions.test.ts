import { describe, expect, it } from "vitest";
import { makeTicket } from "../test/fakes.js";
import { citedTickets, hashedKeys, splitTicketRefs, wantsTickets } from "./mentions.js";

const alfa1 = makeTicket("t1", "p1", 1, "Login", { key: "ALFA-1" });
const alfa2 = makeTicket("t2", "p1", 2, "Versão", { key: "ALFA-2" });
const alfaL3 = makeTicket("t3", "p1", 3, "Local", { key: "ALFA-L3" });
const alfa3 = makeTicket("t4", "p1", 3, "Da origem", { key: "ALFA-3" });
const byKey = new Map([alfa1, alfa2, alfaL3, alfa3].map((ticket) => [ticket.key, ticket] as const));
const keys = new Set(["ALFA"]);

describe("as chaves citadas", () => {
  it("`#CHAVE` vale no começo do texto, depois de espaço e no começo da linha", () => {
    expect(citedTickets("#ALFA-1", byKey)).toEqual([alfa1]);
    expect(citedTickets("veja\n#ALFA-1 e (#ALFA-2)", byKey)).toEqual([alfa1, alfa2]);
  });
  it("a mesma chave repetida conta uma vez", () => {
    expect(citedTickets("#ALFA-1 de novo #ALFA-1", byKey)).toEqual([alfa1]);
    expect(hashedKeys("#ALFA-1 #ALFA-1", keys)).toEqual(["ALFA-1"]);
  });
  it("não vale dentro de endereço, de código, de destino de link nem colada em palavra", () => {
    for (const text of ["https://app/p#ALFA-1", "abc#ALFA-1", "`#ALFA-1`", "```\n#ALFA-1\n```", "[x](https://app/p#ALFA-1)", "[x](#ALFA-1)", "##ALFA-1", "a/b#ALFA-1"]) {
      expect(citedTickets(text, byKey), text).toEqual([]);
    }
  });
  it("sem `#` não é citação, e a chave de outro projeto (UTF-8, COVID-19) não pede a lista", () => {
    expect(citedTickets("ALFA-1", byKey)).toEqual([]);
    expect(wantsTickets("#UTF-8 e COVID-19 e GPT-4", keys, true)).toBe(false);
    expect(wantsTickets("#ALFA-1", keys)).toBe(true);
    expect(wantsTickets("ALFA-1", keys)).toBe(false);
    expect(wantsTickets("ALFA-1", keys, true)).toBe(true);
    expect(hashedKeys("#UTF-8 #ALFA-1", keys)).toEqual(["ALFA-1"]);
  });
});

describe("a série local", () => {
  it("`#ALFA-L3` cita o ticket local, e `#ALFA-3` o da origem com o mesmo número", () => {
    expect(citedTickets("veja #ALFA-L3", byKey)).toEqual([alfaL3]);
    expect(citedTickets("veja #ALFA-3", byKey)).toEqual([alfa3]);
    expect(hashedKeys("#ALFA-L3 e #ALFA-3", keys)).toEqual(["ALFA-L3", "ALFA-3"]);
    expect(wantsTickets("#ALFA-L3", keys)).toBe(true);
  });
  it("o elo aponta para o ticket certo", () => {
    expect(splitTicketRefs("veja #ALFA-L3 já", byKey)).toEqual(["veja ", { ticket: alfaL3 }, " já"]);
  });
});

describe("os elos", () => {
  it("a mesma regra de fronteira: o elo só onde há citação", () => {
    expect(splitTicketRefs("veja #ALFA-1 já", byKey)).toEqual(["veja ", { ticket: alfa1 }, " já"]);
    expect(splitTicketRefs("https://app/p#ALFA-1 e abc#ALFA-2", byKey)).toEqual(["https://app/p#ALFA-1 e abc#ALFA-2"]);
    expect(splitTicketRefs("veja ALFA-1", byKey, true)).toEqual(["veja ", { ticket: alfa1 }]);
  });
});
