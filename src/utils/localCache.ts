import AsyncStorage from "@react-native-async-storage/async-storage";
import { Household } from "../types";

export type CacheCollection = "menus" | "recipes" | "categories" | "nurseryMenus";

const CACHE_VERSION = "v1";
const CACHE_PREFIX = `mealplanner:cache:${CACHE_VERSION}`;
const CACHE_WRITE_DELAY_MS = 750;
const CACHE_COLLECTIONS: CacheCollection[] = [
  "menus",
  "recipes",
  "categories",
  "nurseryMenus",
];

const pendingWrites = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightWrites = new Map<string, Promise<void>>();
const suspendedHouseholds = new Set<string>();

function cacheKey(householdId: string, collectionName: CacheCollection): string {
  return `${CACHE_PREFIX}:${householdId}:${collectionName}`;
}

export async function readLocalCache<T>(
  householdId: string,
  collectionName: CacheCollection
): Promise<T | null> {
  suspendedHouseholds.delete(householdId);

  try {
    const value = await AsyncStorage.getItem(cacheKey(householdId, collectionName));
    return value === null ? null : JSON.parse(value) as T;
  } catch {
    return null;
  }
}

async function persistLocalCache(key: string, value: string): Promise<void> {
  try {
    await AsyncStorage.setItem(key, value);
  } catch {
    // キャッシュの保存失敗はFirestore同期や画面操作へ伝播させない。
  }
}

export function writeLocalCacheDebounced<T>(
  householdId: string,
  collectionName: CacheCollection,
  value: T
): void {
  if (suspendedHouseholds.has(householdId)) return;

  const key = cacheKey(householdId, collectionName);

  try {
    const serialized = JSON.stringify(value);
    const pending = pendingWrites.get(key);
    if (pending !== undefined) clearTimeout(pending);

    const timer = setTimeout(() => {
      pendingWrites.delete(key);
      if (suspendedHouseholds.has(householdId)) return;

      const write = persistLocalCache(key, serialized);
      inFlightWrites.set(key, write);
      void write.finally(() => {
        if (inFlightWrites.get(key) === write) inFlightWrites.delete(key);
      });
    }, CACHE_WRITE_DELAY_MS);
    pendingWrites.set(key, timer);
  } catch {
    // シリアライズ不能な値もキャッシュ無しとして扱う。
  }
}

// ─── まだサーバーに届いていない保存（圏外のときの献立の操作） ─────────────────────
// アプリを閉じても残るよう、端末に覚えておく。キャッシュと違い、書き込みは遅らせず順に行う。
const PENDING_SAVES_PREFIX = "mealplanner:pending-saves:v1";
const pendingSavesWrites = new Map<string, Promise<void>>();

function pendingSavesKey(householdId: string): string {
  return `${PENDING_SAVES_PREFIX}:${householdId}`;
}

export async function readPendingSaves<T>(householdId: string): Promise<T[]> {
  try {
    const value = await AsyncStorage.getItem(pendingSavesKey(householdId));
    const parsed = value === null ? [] : JSON.parse(value);
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch {
    return [];
  }
}

/** 書き終わる（失敗も含む）と解決する。書けなかったときは false */
export function writePendingSaves<T>(householdId: string, saves: T[]): Promise<boolean> {
  if (suspendedHouseholds.has(householdId)) return Promise.resolve(false);
  const key = pendingSavesKey(householdId);
  let serialized: string | null;
  try {
    serialized = saves.length === 0 ? null : JSON.stringify(saves);
  } catch {
    return Promise.resolve(false);
  }
  // 前の書き込みが終わってから書く（古い内容で上書きしない）
  const previous = pendingSavesWrites.get(key) ?? Promise.resolve();
  let ok = false;
  const write = previous.then(async () => {
    if (suspendedHouseholds.has(householdId)) return;
    try {
      if (serialized === null) await AsyncStorage.removeItem(key);
      else await AsyncStorage.setItem(key, serialized);
      ok = true;
    } catch {
      // 覚えておけなくても、開いている間の保存は続ける
    }
  });
  pendingSavesWrites.set(key, write);
  void write.finally(() => {
    if (pendingSavesWrites.get(key) === write) pendingSavesWrites.delete(key);
  });
  return write.then(() => ok);
}

// ─── 所属グループ（圏外でも起動できるように、ログインした人ごとに覚えておく） ───────────
const HOUSEHOLD_PREFIX = "mealplanner:household:v1";

/** 招待中のメールアドレスは端末に残さない（invites は空にする） */
export async function readStoredHousehold(uid: string): Promise<Household | null> {
  try {
    const value = await AsyncStorage.getItem(`${HOUSEHOLD_PREFIX}:${uid}`);
    const parsed = value === null ? null : JSON.parse(value) as Partial<Household> | null;
    if (!parsed || typeof parsed.id !== "string" || !parsed.id || typeof parsed.name !== "string" || !Array.isArray(parsed.members)) return null;
    return { id: parsed.id, name: parsed.name, members: parsed.members, invites: [] };
  } catch {
    return null;
  }
}

export async function writeStoredHousehold(uid: string, household: Household): Promise<void> {
  try {
    const { id, name, members } = household;
    await AsyncStorage.setItem(`${HOUSEHOLD_PREFIX}:${uid}`, JSON.stringify({ id, name, members }));
  } catch {
    // 覚えておけなくても、次に電波のある所で開けば使える
  }
}

export async function clearStoredHousehold(uid: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(`${HOUSEHOLD_PREFIX}:${uid}`);
  } catch {
    // 消せなくてもログアウトは続ける
  }
}

export async function clearHouseholdCache(householdId: string): Promise<void> {
  suspendedHouseholds.add(householdId);

  try {
    // ログアウトするときは、送れていない保存も端末から消す
    await pendingSavesWrites.get(pendingSavesKey(householdId));
    await AsyncStorage.removeItem(pendingSavesKey(householdId));
    const keys = CACHE_COLLECTIONS.map((collectionName) =>
      cacheKey(householdId, collectionName)
    );

    keys.forEach((key) => {
      const pending = pendingWrites.get(key);
      if (pending !== undefined) clearTimeout(pending);
      pendingWrites.delete(key);
    });

    await Promise.all(keys.map((key) => inFlightWrites.get(key)).filter(
      (write): write is Promise<void> => write !== undefined
    ));
    await AsyncStorage.multiRemove(keys);
  } catch {
    // キャッシュ削除失敗でもログアウトを継続できるようにする。
  }
}
