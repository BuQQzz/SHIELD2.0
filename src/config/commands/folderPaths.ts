/** Whether a path in a command stays inside the project folder */

/**
 * A path that could leave the project folder: rooted ("\x", "/x"), in the
 * home folder ("~"), or climbing out ("..\x"). A rooted path inside
 * `folder` stays: the file tools give the model full paths, and Bonsai 2
 * checked its edits with `grep -n "Tools" /full/path/file.md`, which asked
 * (and was refused in an unattended run) though it only read the project
 * (2026-11-06).
 */
export function leavesFolder(
  word: string,
  folder?: string,
  posix = false
): boolean {
  // In sh only "/" separates folders: "\*" in a grep pattern is no path
  const climb = posix ? /(^|[/=])\.\.(\/|$)/ : /(^|[\\/=])\.\.([\\/]|$)/;
  const rooted = posix ? /^(?:-[^=]*=)?([/~].*)$/ : /^(?:-[^=]*=)?([\\/~].*)$/;
  const attached = posix ? /=[/~]/ : /=[\\/~]/;
  if (climb.test(word)) return true;
  // an option with its path attached: --file=/etc/passwd
  const path = word.match(rooted)?.[1];
  if (path === undefined) return attached.test(word);
  return attached.test(path) || !insideFolder(path, folder);
}

/** A rooted path at or under `folder` (itself rooted, "/" separated) */
function insideFolder(path: string, folder?: string): boolean {
  if (!folder || !folder.startsWith("/")) return false;
  const root = folder.replace(/\/+$/, "");
  return root !== "" && (path === root || path.startsWith(`${root}/`));
}
