/**
 * "Shiva Prakash 3": an answer that says who it is about, for when the owner types instead of
 * swiping on the message. Pure, so the matching is easy to test.
 */
export interface NamedReply {
  name: string;
  choice: string;
}

const NAME_THEN_CHOICE = /^(.+?)[\s:,.=-]+([123]|send|skip)[.!]?$/iu;
const CHOICE_THEN_NAME = /^([123]|send|skip)[\s:,.=-]+(.+)$/iu;

export const readNamedReply = (text: string): NamedReply | null => {
  const trimmed = text.trim();
  const nameFirst = NAME_THEN_CHOICE.exec(trimmed);

  if (nameFirst) {
    return { name: nameFirst[1]!, choice: nameFirst[2]!.toLowerCase() };
  }

  const choiceFirst = CHOICE_THEN_NAME.exec(trimmed);

  return choiceFirst ? { name: choiceFirst[2]!, choice: choiceFirst[1]!.toLowerCase() } : null;
};

const normalize = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/** The full name wins. Otherwise the start of it is enough: "Shiva" for "Shiva Prakash". */
export const matchByName = <T>(typed: string, items: T[], nameOf: (item: T) => string): T[] => {
  const wanted = normalize(typed);

  if (!wanted) {
    return [];
  }

  const exact = items.filter((item) => normalize(nameOf(item)) === wanted);

  return exact.length > 0
    ? exact
    : items.filter((item) => normalize(nameOf(item)).startsWith(`${wanted} `));
};
