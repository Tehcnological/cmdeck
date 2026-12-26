import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

/** The thread whose memory panel should open the forget dialog, set from the thread menu. */
export const useForgetRequest = create<{ readonly key: string | null }>(() => ({ key: null }));

export function useForgetRequested(threadRef: ScopedThreadRef): boolean {
  const key = threadKey(threadRef);
  return useForgetRequest((state) => state.key === key);
}

export function clearForgetRequest() {
  useForgetRequest.setState({ key: null });
}
