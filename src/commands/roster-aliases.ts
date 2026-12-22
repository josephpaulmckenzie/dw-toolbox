/**
 * Roster aliases: the plural/name variants people actually say. Aliases
 * route to the canonical command and do not inflate the command count.
 */
export const commandAliases: Readonly<Record<string, string>> = {
  daleks: 'dalek',
  angels: 'angel',
  whisperman: 'whisper',
  whispermen: 'whisper',
  cybermen: 'cyberman',
};

/** Resolve a typed command name to its canonical command. */
export function resolveCommandAlias(name: string): string {
  return commandAliases[name] ?? name;
}
