import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// ADR 0074: um `$queryRaw` cujo tipo declara `local` (ou cujo SQL seleciona `number` de um ticket) tem de selecionar a coluna `local`;
// senão a chave sai sem o `L` e o TypeScript não vê (o tipo é só declarado). Guarda por leitura do código.
const SRC = resolve(import.meta.dirname, "../src");
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : name.endsWith(".ts") ? [join(dir, name)] : []));
/** Consultas que escolhem `number` sem ser o número de ticket (contador do projeto). */
const NOT_TICKET_NUMBER = /next_ticket_number|next_local_ticket_number/;

describe("consultas cruas que leem o número do ticket", () => {
  it("selecionam também `local`", () => {
    const offenders: string[] = [];
    for (const file of files(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/\$queryRaw(?:Unsafe)?(<[^`]*?>)?\s*`([^`]*)`/gs)) {
        const type = match[1] ?? "";
        const sql = match[2] ?? "";
        const select = sql.split(/\bfrom\b/i)[0] ?? "";
        if (NOT_TICKET_NUMBER.test(select)) continue;
        const readsNumber = /\bnumber\b/.test(select) || /\bnumber:\s*number\b/.test(type);
        if (readsNumber && !/\blocal\b/.test(select)) offenders.push(`${file.slice(SRC.length + 1)}:${text.slice(0, match.index).split("\n").length}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
