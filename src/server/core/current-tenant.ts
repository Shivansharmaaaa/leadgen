/**
 * The business the operator sees until they choose another. In a file of its
 * own so that asking who is signed in doesn't load the code that sends messages.
 */
export function currentTenantSlug(): string {
  return process.env.TENANT_SLUG ?? "northside-hvac";
}
