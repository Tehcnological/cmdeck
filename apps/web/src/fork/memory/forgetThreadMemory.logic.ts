import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadForgetPreview } from "@t3tools/contracts/fork";

/**
 * What the forget dialog offers: delete the previewed items (and block), only block a thread that
 * taught nothing, or nothing when it is already blocked and empty.
 */
export type ForgetAction =
  | { readonly kind: "delete"; readonly count: number }
  | { readonly kind: "block" }
  | { readonly kind: "none" };

export function forgetAction(preview: ThreadForgetPreview, threadId: ThreadId): ForgetAction {
  if (preview.items.length > 0) return { kind: "delete", count: preview.items.length };
  return preview.block?.threadId === threadId ? { kind: "none" } : { kind: "block" };
}

/** Whether the block comes from a thread this one was forked from, which is where it is undone. */
export function blockedByParent(preview: ThreadForgetPreview, threadId: ThreadId): boolean {
  return preview.block !== null && preview.block.threadId !== threadId;
}
