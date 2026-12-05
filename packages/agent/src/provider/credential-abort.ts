export const abortError = (signal: AbortSignal): Error => {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException(
    typeof signal.reason === "string" && signal.reason ? signal.reason : "Aborted",
    "AbortError",
  );
};

/**
 * Races an async credential lookup against a turn's AbortSignal so a runtime shutdown/close
 * unwinds parked host-handler RPCs immediately (letting pi-durable pause and resume the task)
 * instead of hanging until the quit timeout or turning into a failed model turn.
 */
export const raceAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
};
