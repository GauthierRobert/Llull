/** A file name that is safe to create in any folder on Windows, macOS and Linux: one path segment, no leading or trailing dot, no reserved device name. */

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** True for letters, digits, "_", "-" and "." names (at most `maxLength` characters) that start with a letter or digit, do not end with "." and are not a Windows device name. */
export function isPlainFileName(name: string, maxLength = 120): boolean {
  return name.length <= maxLength && PLAIN.test(name) && !name.endsWith('.') && !RESERVED.test(name);
}
