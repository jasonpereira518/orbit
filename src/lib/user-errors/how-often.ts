/** "once", "twice", "12 times": the same in an error's Details and on the Errors page. */
export const howOften = (times: number) => (times === 1 ? "once" : times === 2 ? "twice" : `${times} times`);
