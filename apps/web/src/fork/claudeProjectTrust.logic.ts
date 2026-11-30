/**
 * What the review dialog says when trust is refused: the server's reason (such as "The settings
 * changed since you reviewed them"), or null to fall back to the generic title.
 */
export function trustFailureMessage(error: unknown): string | null {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : null;
}
