/**
 * Whether error is a lazily loaded part of the app that could not be fetched.
 * Usually the tab was open during a deploy, which removes the old build's files;
 * reloading the page fixes it. Each browser words the error its own way.
 */
export function isModuleLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /importing a module script failed|failed to fetch dynamically imported module|error loading dynamically imported module|unable to preload css/i.test(
      error.message,
    )
  );
}
