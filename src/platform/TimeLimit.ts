/** Work that didn't finish in the time it was given */
export class TimeLimitError extends Error {
  constructor() {
    super('Not finished in time');
    this.name = 'TimeLimitError';
  }
}

/**
 * What the work gives, or a TimeLimitError once `ms` have passed. The work itself isn't stopped: its result, or its
 * failure, is then ignored.
 */
export const within = async <T>(ms: number, work: () => Promise<T>): Promise<T> => {
  if (ms <= 0) {
    throw new TimeLimitError();
  }
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeLimitError()), ms);
  });
  try {
    return await Promise.race([work(), late]);
  } finally {
    clearTimeout(timer);
  }
};
