/**
 * Email addresses as guests really type them, on a tablet, in a queue.
 *
 * Keep in step with mobile/src/lib/email-address.ts, which applies the same
 * rules while the guest is still there to correct a typo.
 */

/**
 * Remove what can't be part of an address but often comes with one: spaces,
 * brackets, and the full stop Android adds when the space bar is tapped twice
 * ("jordan@gmail.com." ). Doubled dots go too, since no real address has them.
 * Nothing is guessed: "gmail.con" stays as typed.
 */
export function cleanEmailAddress(typed: string): string {
  return typed
    .trim()
    .slice(0, 320) // Longer than any address can be; keeps nonsense cheap.
    .toLowerCase()
    .replace(/^mailto:/, "")
    .replace(/^[\s.,;:<>()[\]"']+/, "")
    .replace(/[\s.,;:<>()[\]"'/\\!?]+$/, "")
    .replace(/\.{2,}/g, ".")
    .replace(/\.@/, "@")
    .replace(/@\./, "@");
}

/** Could mail be sent to this at all? Expects a cleaned address. */
export function isCompleteEmailAddress(address: string): boolean {
  return (
    address.length <= 254 &&
    /^[^\s@,;:<>()[\]"\\]+@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,}|xn--[a-z0-9-]+)$/.test(address)
  );
}
