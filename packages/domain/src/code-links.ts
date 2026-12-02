import { compareTicketNumbers } from "./ticket-key.js";
import type { TicketNumber } from "./ticket-key.js";
const MAX_TICKET_NUMBER = 2_147_483_647;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Os números de ticket citados em `text` pela chave do projeto (ADR 0032): `KEY-<dígitos>`, sem diferenciar
 * maiúsculas, com o caractere antes de `KEY` fora de letra e dígito e o caractere depois dos dígitos fora de dígito.
 * Zero e números acima do inteiro de 32 bits não valem. Sem repetidos, em ordem crescente.
 */
export function ticketNumbersIn(text: string, projectKey: string): number[] {
  return ticketRefsIn(text, projectKey).filter((ref) => !ref.local).map((ref) => ref.number);
}

/**
 * Como `ticketNumbersIn`, mas com a série (ADR 0074): `KEY-12` e `KEY-L3` (`key-l3` num nome de branch). A série da origem vem antes da
 * local; dentro de cada série, por número crescente.
 */
export function ticketRefsIn(text: string, projectKey: string): TicketNumber[] {
  if (projectKey.length === 0) return [];
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(projectKey)}-(l?)(\\d+)(?!\\d)`, "giu");
  const found = new Map<string, TicketNumber>();
  for (const match of text.matchAll(pattern)) {
    const value = Number(match[2]);
    const local = match[1] !== "";
    if (Number.isSafeInteger(value) && value >= 1 && value <= MAX_TICKET_NUMBER) found.set(`${local}:${value}`, { number: value, local });
  }
  return [...found.values()].sort(compareTicketNumbers);
}
