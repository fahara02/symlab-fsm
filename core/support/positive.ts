/**
 * A number above zero, checked by TypeScript when it is written as a literal.
 */

/**
 * A number that must be more than 0. Written as a literal (`after(0)`, `after(-5)`) the
 * mistake is a compile error; any other number is checked when the machine is built.
 */
export type Positive<N extends number> = number extends N ? N : `${N}` extends `-${string}` | "0" ? never : N;
