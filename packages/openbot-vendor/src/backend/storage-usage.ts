import { statfs } from "node:fs/promises";
import type { StorageDisk } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { storedIO } from "./stored-state-effects";

function safeBytes(value: number): number | null {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export const diskSpace = Effect.fn("StorageUsage.diskSpace")((path: string) =>
  storedIO(() => statfs(path)).pipe(
    Effect.map(
      (filesystem): StorageDisk => ({
        freeBytes: safeBytes(filesystem.bavail * filesystem.bsize),
        totalBytes: safeBytes(filesystem.blocks * filesystem.bsize),
      }),
    ),
    Effect.catch(() => Effect.succeed<StorageDisk>({ freeBytes: null, totalBytes: null })),
  ),
);
