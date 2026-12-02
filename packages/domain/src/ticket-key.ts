/**
 * A chave do ticket (ADR 0074): projeto, hífen e o número da série. É o único lugar que monta e lê chave; quem precisa dela passa por
 * aqui. Série da origem: `ABC-12`. Série local: `ABC-L3` (a letra `L` antes do número; nenhuma ferramenta de origem emite isso).
 */

/** O número do ticket e a série a que pertence. */
export interface TicketNumber {
  readonly number: number;
  /** Verdadeiro na série local (`ABC-L3`); falso na série da origem (`ABC-12`). */
  readonly local: boolean;
}

export interface ParsedTicketKey extends TicketNumber {
  /** A chave do projeto, em maiúsculas. */
  readonly project: string;
}

/** O maior número que o banco guarda. */
export const MAX_TICKET_NUMBER = 2_147_483_647;

/** A parte da chave depois do hífen: `12` ou `L3`. */
export const ticketKeyNumberText = (ticket: TicketNumber): string => `${ticket.local ? "L" : ""}${ticket.number}`;

/** A chave pronta: `ABC-12` ou `ABC-L3`. */
export const formatTicketKey = (projectKey: string, ticket: TicketNumber): string => `${projectKey}-${ticketKeyNumberText(ticket)}`;

/** O corpo de uma chave em expressão regular (sem âncoras nem grupos): a base do `scanTicketKeys` e dos leitores estritos. */
export const TICKET_KEY_PATTERN = "[A-Z][A-Z0-9]*-L?\\d+";

const STRICT = /^[A-Z][A-Z0-9]*-(L?)([1-9]\d{0,9})$/i;

/**
 * Lê uma chave inteira (`ABC-12`, `abc-l3`, com `#` na frente e espaços em volta aceitos). Nulo quando não é uma chave: sem número, zero,
 * zero à esquerda, outra letra no lugar do `L` ou número acima de {@link MAX_TICKET_NUMBER}.
 */
export function parseTicketKey(text: string): ParsedTicketKey | null {
  const trimmed = text.trim().replace(/^#/, "");
  const match = STRICT.exec(trimmed);
  if (match === null) return null;
  const number = Number(match[2]);
  if (number > MAX_TICKET_NUMBER) return null;
  const dash = trimmed.indexOf("-");
  return { project: trimmed.slice(0, dash).toUpperCase(), number, local: match[1] !== "" };
}

/** Compara dois números de ticket do mesmo projeto: a série da origem vem antes da local; dentro de cada série vale o número. */
export const compareTicketNumbers = (a: TicketNumber, b: TicketNumber): number => Number(a.local) - Number(b.local) || a.number - b.number;
