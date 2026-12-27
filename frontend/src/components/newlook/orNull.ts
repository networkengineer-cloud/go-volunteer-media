// For what a page can do without: null when it fails.
export const orNull = <T,>(request: Promise<{ data: T }>): Promise<T | null> =>
  request.then(({ data }) => data).catch((error) => {
    console.error('Failed to load the group:', error);
    return null;
  });
