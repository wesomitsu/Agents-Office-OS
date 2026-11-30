// Adds a text file to a task's details under its name, so the agent sees which
// file each part came from. Returns null for binary files.
export function appendFile(details, name, text) {
  if (text.includes('\u0000')) return null;
  const before = details.trimEnd();
  return `${before}${before ? '\n\n' : ''}--- ${name} ---\n${text.trimEnd()}\n`;
}
