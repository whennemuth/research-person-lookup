/** A function that makes its value once, and again after a failure */
export const once = <T>(make: () => Promise<T>): (() => Promise<T>) => {
  let made: Promise<T> | undefined;
  return () => made ??= make().catch(error => {
    made = undefined;
    throw error;
  });
};
