import type { Shape } from "../classes/shape";
import { deleteJournalMutation, deleteJournalRecoverySnapshot, journalMutation, journalRecoverySnapshot, readJournalMutations, readJournalRecoverySnapshot } from "./offlineJournal";

export interface RecoverySnapshot {
  boardId: string;
  savedAt: number;
  baseRevision: number;
  backgroundColor: string;
  baseBackgroundColor: string;
  baseShapes: Shape[];
  shapes: Shape[];
}

export interface QueuedBoardMutation {
  id: string;
  boardId: string;
  createdAt: number;
  kind: "settings";
  payload: { title?: string; visibility?: "private" | "public" };
}

export interface RecoveryConflict {
  shapeId: string;
  fields: string[];
}

export interface RecoveryMerge {
  shapes: Shape[];
  conflicts: RecoveryConflict[];
}

export type RecoveryResolution = "remote" | "local";

const RECOVERY_PREFIX = "kumo:recovery:";
const QUEUE_KEY = "kumo:offline-queue";

// The synchronous cache also serves the recovery panel. IndexedDB stays the
// durable copy when storage is full or disabled for the origin.
const memoryCache = new Map<string, string | null>();

const readCache = (key: string): string | null => {
  if (typeof window === "undefined") return null;
  if (memoryCache.has(key)) return memoryCache.get(key) ?? null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeCache = (key: string, value: string | null) => {
  if (typeof window === "undefined") return;
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    memoryCache.delete(key);
  } catch {
    memoryCache.set(key, value);
  }
};

export const recoveryKey = (boardId: string) => `${RECOVERY_PREFIX}${boardId}`;

export const saveRecoverySnapshot = (snapshot: RecoverySnapshot) => {
  writeCache(recoveryKey(snapshot.boardId), JSON.stringify(snapshot));
  return journalRecoverySnapshot(snapshot).catch(() => undefined);
};

export const loadRecoverySnapshot = (boardId: string): RecoverySnapshot | null => {
  const value = readCache(recoveryKey(boardId));
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as RecoverySnapshot;
    return parsed.boardId === boardId && Array.isArray(parsed.shapes) && Array.isArray(parsed.baseShapes) ? parsed : null;
  } catch {
    return null;
  }
};

export const clearRecoverySnapshot = (boardId: string) => {
  writeCache(recoveryKey(boardId), null);
  return deleteJournalRecoverySnapshot(boardId).catch(() => undefined);
};

export const hydrateRecoverySnapshot = async (boardId: string) => {
  const cached = loadRecoverySnapshot(boardId);
  const journaled = await readJournalRecoverySnapshot(boardId).catch(() => null);
  const selected = !cached ? journaled : !journaled ? cached : cached.savedAt >= journaled.savedAt ? cached : journaled;
  if (selected) writeCache(recoveryKey(boardId), JSON.stringify(selected));
  return selected;
};

export const queuedMutations = (): QueuedBoardMutation[] => {
  try {
    const parsed = JSON.parse(readCache(QUEUE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const queueBoardMutation = (mutation: QueuedBoardMutation) => {
  const current = queuedMutations().filter((candidate) => candidate.id !== mutation.id);
  writeCache(QUEUE_KEY, JSON.stringify([...current, mutation]));
  return journalMutation(mutation).catch(() => undefined);
};

export const removeQueuedMutation = (id: string) => {
  writeCache(QUEUE_KEY, JSON.stringify(queuedMutations().filter((mutation) => mutation.id !== id)));
  return deleteJournalMutation(id).catch(() => undefined);
};

export const hydrateQueuedMutations = async () => {
  const cached = queuedMutations();
  const journaled = await readJournalMutations().catch(() => []);
  const merged = new Map<string, QueuedBoardMutation>();
  [...journaled, ...cached].forEach((mutation) => {
    const current = merged.get(mutation.id);
    if (!current || mutation.createdAt >= current.createdAt) merged.set(mutation.id, mutation);
  });
  const result = [...merged.values()].sort((left, right) => left.createdAt - right.createdAt);
  writeCache(QUEUE_KEY, JSON.stringify(result));
  return result;
};

const changedFields = (base: Shape, candidate: Shape) => {
  const keys = new Set([...Object.keys(base), ...Object.keys(candidate)]);
  return new Set([...keys].filter((key) => JSON.stringify((base as unknown as Record<string, unknown>)[key]) !== JSON.stringify((candidate as unknown as Record<string, unknown>)[key])));
};

export const mergeRecoverySnapshot = (base: Shape[], remote: Shape[], local: Shape[]): RecoveryMerge => {
  const baseById = new Map(base.map((shape) => [shape.id, shape]));
  const remoteById = new Map(remote.map((shape) => [shape.id, shape]));
  const localById = new Map(local.map((shape) => [shape.id, shape]));
  const ids = new Set([...baseById.keys(), ...remoteById.keys(), ...localById.keys()]);
  const conflicts: RecoveryConflict[] = [];
  const merged: Shape[] = [];
  ids.forEach((id) => {
    const baseShape = baseById.get(id);
    const remoteShape = remoteById.get(id);
    const localShape = localById.get(id);
    if (!localShape && !remoteShape) return;
    if (!baseShape) {
      if (localShape && remoteShape && JSON.stringify(localShape) !== JSON.stringify(remoteShape)) conflicts.push({ shapeId: id, fields: ["__shape"] });
      merged.push(remoteShape ?? localShape!);
      return;
    }
    if (!localShape && remoteShape) {
      const remoteChanged = changedFields(baseShape, remoteShape).size > 0;
      if (remoteChanged) {
        conflicts.push({ shapeId: id, fields: ["__deleted"] });
        merged.push(remoteShape);
      }
      return;
    }
    if (localShape && !remoteShape) {
      const localChanged = changedFields(baseShape, localShape).size > 0;
      if (localChanged) conflicts.push({ shapeId: id, fields: ["__deleted"] });
      return;
    }
    const localChanges = changedFields(baseShape, localShape!);
    const remoteChanges = changedFields(baseShape, remoteShape!);
    const overlapping = [...localChanges].filter((field) => remoteChanges.has(field) && JSON.stringify((localShape as unknown as Record<string, unknown>)[field]) !== JSON.stringify((remoteShape as unknown as Record<string, unknown>)[field]));
    if (overlapping.length) conflicts.push({ shapeId: id, fields: overlapping });
    const next = { ...remoteShape } as Record<string, unknown>;
    localChanges.forEach((field) => {
      if (!overlapping.includes(field)) next[field] = (localShape as unknown as Record<string, unknown>)[field];
    });
    merged.push(next as unknown as Shape);
  });
  return { shapes: merged.sort((left, right) => left.zIndex - right.zIndex || left.id.localeCompare(right.id)), conflicts };
};

export const resolveRecoveryConflicts = (
  merge: RecoveryMerge,
  local: Shape[],
  resolutions: Record<string, RecoveryResolution>
): Shape[] => {
  const localById = new Map(local.map((shape) => [shape.id, shape]));
  const resolved = new Map(merge.shapes.map((shape) => [shape.id, shape]));
  merge.conflicts.forEach(({ shapeId, fields }) => {
    // The merge already contains the remote value for each conflicting field.
    if (resolutions[shapeId] !== "local") return;
    const chosen = localById.get(shapeId);
    if (!chosen) {
      resolved.delete(shapeId);
    } else if (fields.includes("__shape") || fields.includes("__deleted")) {
      resolved.set(shapeId, chosen);
    } else {
      const next = { ...resolved.get(shapeId)! };
      for (const field of fields) {
        if (Object.hasOwn(chosen, field)) Object.assign(next, { [field]: chosen[field as keyof Shape] });
        else Reflect.deleteProperty(next, field);
      }
      resolved.set(shapeId, next);
    }
  });
  return [...resolved.values()].sort((left, right) => left.zIndex - right.zIndex || left.id.localeCompare(right.id));
};

export const replayQueuedMutations = async (
  send: (mutation: QueuedBoardMutation) => Promise<void>
) => {
  const failures: Array<{ mutation: QueuedBoardMutation; error: unknown }> = [];
  for (const mutation of await hydrateQueuedMutations()) {
    try {
      await send(mutation);
      await removeQueuedMutation(mutation.id);
    } catch (error) {
      failures.push({ mutation, error });
    }
  }
  return failures;
};
