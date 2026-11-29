let quitting = false;
let resumed: { promise: Promise<void>; resolve: () => void } | undefined;

export const markClaudeCodeQuitting = (): void => {
  quitting = true;
};

/** Stella stayed after all (its shutdown was abandoned): Claude Code runs as before, and turns held for the quit carry on. */
export const clearClaudeCodeQuitting = (): void => {
  quitting = false;
  const held = resumed;
  resumed = undefined;
  held?.resolve();
};

export const claudeCodeQuitting = (): boolean => quitting;

/** Settles once the quit is called off; never while Stella really closes. */
export const claudeCodeResumed = (): Promise<void> => {
  if (!quitting) return Promise.resolve();
  if (!resumed) {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    resumed = { promise, resolve };
  }
  return resumed.promise;
};
