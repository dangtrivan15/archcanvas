/**
 * Known keys only — strips the `[k: string]: unknown` index signature that
 * `z.looseObject` adds to `z.infer`, so `'ref' in node` keeps narrowing.
 * Unknown keys still exist on runtime objects; TS just doesn't advertise them.
 */
export type KnownKeys<T> = {
  [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K];
};
