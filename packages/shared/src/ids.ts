/**
 * ID helpers. PostgreSQL 18 generates UUIDv7 primary keys natively; these
 * helpers cover application-generated correlation identifiers.
 */
export function shortId(value: string, length = 10): string {
  return value.length <= length ? value : value.slice(0, length);
}
