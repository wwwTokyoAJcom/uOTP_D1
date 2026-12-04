/** Current UTC time in epoch seconds. Tests control it via `vi.spyOn(Date, 'now')`. */
export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}
