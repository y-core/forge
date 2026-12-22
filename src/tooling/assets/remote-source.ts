/** Whether a source path is a remote URL prefix rather than a local directory, its scheme read in any letter case. @internal */
export function isRemoteSource(path: string): boolean {
  return /^https?:\/\//i.test(path);
}
