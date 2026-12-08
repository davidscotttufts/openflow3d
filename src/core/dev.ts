// Development-only checks: on unless the bundler has set process.env.NODE_ENV to 'production'.
declare const process: { env: { NODE_ENV?: string } };

let prod = false;
try {
  // Bundlers replace `process.env.NODE_ENV` with a string literal; without one (a plain browser) this throws.
  prod = process.env.NODE_ENV === 'production';
} catch {
  /* not replaced and no process: development */
}

/** True in development builds (warnings for likely mistakes are shown). */
export const isDev = (): boolean => !prod;

const warned = new Set<string>();
/** console.warn once per distinct message, in development only. */
export function devWarnOnce(message: string): void {
  if (prod || warned.has(message)) return;
  warned.add(message);
  console.warn(message);
}
