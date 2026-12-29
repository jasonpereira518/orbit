/** Lets only so many through at a time. The rest wait their turn, and a full line turns people away. */
export function atMost(many: number, line = Infinity) {
  const waiting: (() => void)[] = [];
  let busy = 0;
  return async <T>(job: () => Promise<T>): Promise<T> => {
    // Whoever finishes hands their place straight on, so nobody new can slip in between.
    if (busy < many) busy++;
    else if (waiting.length >= line) throw new Error("Too many waiting");
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy--;
    }
  };
}
