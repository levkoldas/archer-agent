import { AsyncLocalStorage } from "node:async_hooks";
import type { ReadMemo } from "./single-flight.js";
const context = new AsyncLocalStorage<ReadMemo>();
export const currentReadMemo = (): ReadMemo | undefined => context.getStore();
export function withReadMemo<T>(memo: ReadMemo, load: () => T): T { return context.run(memo, load); }
