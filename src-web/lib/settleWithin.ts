/**
 * Resolves once `work` has settled, or once `ms` have passed, whichever is first. It never
 * rejects: a caller that must hear about a failure attaches its own handler to `work`.
 */
export function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const limit = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(limit);
      resolve();
    };
    work.then(done, done);
  });
}
