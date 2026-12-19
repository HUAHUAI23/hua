/** Remove a package directory entry from a disposable ASAR archive's header. */
export function removePackageFromAsar(archivePath: string, packageName: string): Promise<number>
