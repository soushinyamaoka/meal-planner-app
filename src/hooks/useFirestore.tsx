import { useState, useEffect, useCallback, useRef } from "react";
import { AppState } from "react-native";
import {
  collection,
  documentId,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  getDocsFromServer,
  runTransaction,
  onSnapshot,
  query,
  where,
  writeBatch,
  type DocumentReference,
  type Transaction,
} from "firebase/firestore";
import { db } from "../config/firebaseConfig";
import { Recipe, Menus, RecipeCategory, MenuItem } from "../types";
import { defaultRecipeCategories } from "../data/sampleData";
import { ARCHIVE_DAYS, DAYS_AFTER, getDateKey } from "../utils/helpers";
import { readLocalCache, readPendingSaves, writeLocalCacheDebounced, writePendingSaves } from "../utils/localCache";
import { isRecipeUsedInMenus } from "../utils/recipeUsage";
import { MenuOp, applyMenuOps, datesOf, expandSwapDays } from "../utils/menuOps";
import { REMOVED, RecipeChanges, hasChanges, recipeChanges } from "../utils/recipeDiff";
import { PendingSave, RecipeWrite, applyPendingRecipes, isPendingSave, toRecipeWrite } from "../utils/pendingSaves";

/** Firestoreに書き込む前に undefined のフィールドを除去する */
function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined)
  ) as Partial<T>;
}

/** recipeChanges の結果を Firestore に書ける形にする（消えた項目は deleteField()） */
function toFirestoreChanges(changes: RecipeChanges): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(changes).map(([key, value]) => [key, value === REMOVED ? deleteField() : value])
  );
}

/** 献立の1日分を Firestore に書く形にする（料理ごとに undefined の項目を除く） */
function menuDocData(items: MenuItem[]): { items: Partial<MenuItem>[] } {
  return { items: items.map((item) => stripUndefined(item)) };
}

/** 圏外で送れなかった保存を送り直す間隔（電波が戻ったとき・アプリを開き直したときは待たずに送る） */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;

/**
 * 保存1回分を、transaction の中でサーバーの最新の献立に当てて書く。
 * 同じ保存を2回送っても結果は変わらない（足す料理はIDで重ならず、外す・移す料理は見つからなければ何もしない。
 * 新しいレシピは、すでにあれば書かない）。圏外で送れたか分からないまま送り直しても、二重にならない。
 */
function runSave(hid: string, save: PendingSave): Promise<void> {
  const dates = datesOf(save.ops);
  const menuRef = (dateKey: string): DocumentReference => doc(db, `households/${hid}/menus`, dateKey);
  const recipeRef = (id: string): DocumentReference => doc(db, `households/${hid}/recipes`, id);
  const creates = save.recipes.filter((r) => r.create);
  return runTransaction(db, async (tx: Transaction) => {
    // transaction では、読むのを書くより先に済ませる
    const snaps = await Promise.all(dates.map((dateKey) => tx.get(menuRef(dateKey))));
    const created = await Promise.all(creates.map((r) => tx.get(recipeRef(r.id))));
    const server: Menus = {};
    snaps.forEach((snap, i) => {
      if (snap.exists()) server[dates[i]] = (snap.data().items ?? []) as MenuItem[];
    });
    const result = applyMenuOps(server, save.ops);
    creates.forEach((r, i) => {
      if (!created[i].exists()) tx.set(recipeRef(r.id), r.create as Record<string, unknown>);
    });
    save.recipes.forEach((r) => {
      if (r.create) return;
      const fields: Record<string, unknown> = { ...(r.update ?? {}) };
      (r.remove ?? []).forEach((field) => { fields[field] = deleteField(); });
      if (Object.keys(fields).length > 0) tx.update(recipeRef(r.id), fields);
    });
    dates.forEach((dateKey, i) => {
      const items = result[dateKey];
      if (!items) {
        if (snaps[i].exists()) tx.delete(menuRef(dateKey));
      } else if (JSON.stringify(items) !== JSON.stringify(server[dateKey])) {
        tx.set(menuRef(dateKey), menuDocData(items));
      }
    });
  });
}

/**
 * Firestoreとmenus・recipes・categoriesをリアルタイム同期するHook
 *
 * 献立は updateMenus（操作で保存。transaction でサーバーの最新の内容に当てる）。
 * setRecipes / setCategories は React.Dispatch と同じシグネチャで、ローカル状態の即時更新と
 * Firestoreへの非同期書き込み（レシピは変わった項目だけ）を同時に行う。
 */
export function useFirestore(householdId: string | null) {
  const [menus, setMenusLocal] = useState<Menus>({});
  const [recipes, setRecipesLocal] = useState<Recipe[]>([]);
  const [categories, setCategoriesLocal] = useState<RecipeCategory[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveFailure, setSaveFailure] = useState<{ householdId: string } | null>(null);
  const currentHouseholdIdRef = useRef(householdId);
  currentHouseholdIdRef.current = householdId;
  const recipesRef = useRef(recipes);
  recipesRef.current = recipes;
  const menusRef = useRef(menus);
  menusRef.current = menus;
  // サーバー（Firestore）から届いた最新の献立と、まだサーバーに届いていない保存（献立の操作＋レシピ）。
  // 保存の途中に別の更新が届いても、表示から自分の変更が消えないよう、届いた献立に未保存の操作を当てて表示する。
  // 保存は古い順に1つずつ送る。圏外で送れないときは端末に覚えておき（アプリを閉じても残る）、
  // 電波が戻ったら同じ操作をサーバーの最新の献立に当てて送る。1日分をまるごと上書きはしない
  // （圏外の間に Muse や別の端末が足した料理を消さない）。
  const lastServerMenusRef = useRef<Menus | null>(null);
  const saveQueueRef = useRef<PendingSave[]>([]);
  const queueHouseholdRef = useRef<string | null>(null);
  const queueLoadedRef = useRef(false);
  const flushingRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryDelayRef = useRef(RETRY_MIN_MS);
  const nextSaveIdRef = useRef(0);
  const [waitingForNetwork, setWaitingForNetwork] = useState(false);
  const pendingMenuOps = (): MenuOp[] => saveQueueRef.current.flatMap((save) => save.ops);

  // 届いている最新の献立に、未保存の操作を当てて表示を作り直す
  const refreshMenus = (hid: string): void => {
    const server = lastServerMenusRef.current;
    if (!server || queueHouseholdRef.current !== hid) return;
    const data = applyMenuOps(server, pendingMenuOps());
    setMenusLocal((prev) => (JSON.stringify(prev) === JSON.stringify(data) ? prev : data));
  };

  const clearRetry = (): void => {
    if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
  };

  // 未保存の保存を古い順に送る。圏外なら止めて、少し待ってから送り直す
  const flushSaves = async (): Promise<void> => {
    const hid = queueHouseholdRef.current;
    if (!hid || !queueLoadedRef.current || flushingRef.current) return;
    flushingRef.current = true;
    clearRetry();
    try {
      while (queueHouseholdRef.current === hid && saveQueueRef.current.length > 0) {
        const save = saveQueueRef.current[0];
        try {
          await runSave(hid, save);
        } catch (err: unknown) {
          if (queueHouseholdRef.current !== hid) return;
          if ((err as { code?: string } | null)?.code === "unavailable") {
            setWaitingForNetwork(true);
            const delay = retryDelayRef.current;
            retryDelayRef.current = Math.min(delay * 2, RETRY_MAX_MS);
            retryTimerRef.current = setTimeout(() => { retryTimerRef.current = null; void flushRef.current(); }, delay);
            return;
          }
          // 圏外以外の失敗（権限・データの不整合など）は送り直しても直らないので、外して知らせる
          console.error("[useFirestore] menu save failed:", err);
          setSaveFailure({ householdId: hid });
        }
        if (queueHouseholdRef.current !== hid) return;
        saveQueueRef.current = saveQueueRef.current.filter((item) => item.key !== save.key);
        writePendingSaves(hid, saveQueueRef.current);
        retryDelayRef.current = RETRY_MIN_MS;
        refreshMenus(hid);
      }
      if (queueHouseholdRef.current === hid) setWaitingForNetwork(false);
    } finally {
      flushingRef.current = false;
      // 送っている間に世帯が変わったら、新しい世帯の分を送る
      if (queueHouseholdRef.current !== hid && saveQueueRef.current.length > 0) void flushRef.current();
    }
  };
  const flushRef = useRef(flushSaves);
  flushRef.current = flushSaves;

  // アプリを開き直したら、待たずに送り直す
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active" || saveQueueRef.current.length === 0) return;
      retryDelayRef.current = RETRY_MIN_MS;
      void flushRef.current();
    });
    return () => { sub.remove(); clearRetry(); };
  }, []);

  // ─── Firestoreリスナー ───────────────────────────────────────────────────────
  useEffect(() => {
    setSaveFailure(null);
    clearRetry();
    setWaitingForNetwork(false);
    queueHouseholdRef.current = householdId;
    queueLoadedRef.current = false;
    saveQueueRef.current = [];
    retryDelayRef.current = RETRY_MIN_MS;

    if (!householdId) {
      setMenusLocal({});
      setRecipesLocal([]);
      setCategoriesLocal([]);
      setLoadingData(false);
      setLoadError(null);
      return;
    }
    setLoadingData(true);
    setLoadError(null);
    lastServerMenusRef.current = null;
    setMenusLocal({});
    setRecipesLocal([]);
    setCategoriesLocal([]);
    const base = `households/${householdId}`;
    let active = true;
    const snapshotReceived = {
      menus: false,
      recipes: false,
      categories: false,
    };

    void Promise.all([
      readLocalCache<Menus>(householdId, "menus"),
      readLocalCache<Recipe[]>(householdId, "recipes"),
      readLocalCache<RecipeCategory[]>(householdId, "categories"),
      readPendingSaves<unknown>(householdId),
    ]).then(([cachedMenus, cachedRecipes, cachedCategories, storedSaves]) => {
      if (!active) return;

      // 前回送れなかった保存を、読み込みの間に増えた保存より前に並べて送る
      const restored = storedSaves.filter(isPendingSave);
      const known = new Set(restored.map((save) => save.key));
      saveQueueRef.current = [...restored, ...saveQueueRef.current.filter((save) => !known.has(save.key))];
      queueLoadedRef.current = true;
      if (saveQueueRef.current.length > 0) writePendingSaves(householdId, saveQueueRef.current);

      if (!snapshotReceived.menus && cachedMenus !== null) {
        setMenusLocal(applyMenuOps(cachedMenus, pendingMenuOps()));
      } else {
        refreshMenus(householdId);
      }
      if (!snapshotReceived.recipes && cachedRecipes !== null) {
        setRecipesLocal(applyPendingRecipes(cachedRecipes, saveQueueRef.current));
      } else {
        setRecipesLocal((prev) => applyPendingRecipes(prev, saveQueueRef.current));
      }
      if (!snapshotReceived.categories && cachedCategories !== null) {
        setCategoriesLocal(cachedCategories);
      }
      setLoadingData(false);
      void flushRef.current();
    });

    const handleSnapshotError = (label: string) => (err: unknown) => {
      if (!active) return;
      console.error(`[useFirestore] ${label} snapshot error:`, err);
      setLoadError(`データの取得に失敗しました（${label}）`);
      setLoadingData(false);
    };

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const startDate = new Date(today);
    startDate.setDate(startDate.getDate() - ARCHIVE_DAYS);
    const endDate = new Date(today);
    endDate.setDate(endDate.getDate() + DAYS_AFTER);
    const menusQuery = query(
      collection(db, `${base}/menus`),
      where(documentId(), ">=", getDateKey(startDate)),
      where(documentId(), "<=", getDateKey(endDate))
    );

    const unsubMenus = onSnapshot(
      menusQuery,
      { includeMetadataChanges: true },
      (snap) => {
        if (!active) return;
        snapshotReceived.menus = true;
        const serverData: Menus = {};
        snap.docs.forEach((d) => { serverData[d.id] = (d.data().items ?? []) as MenuItem[]; });
        lastServerMenusRef.current = serverData;
        const data = applyMenuOps(serverData, pendingMenuOps());
        setMenusLocal((prev) =>
          JSON.stringify(prev) === JSON.stringify(data) ? prev : data
        );
        writeLocalCacheDebounced(householdId, "menus", serverData);
        setLoadingData(false);
        // サーバーから届いた（電波が戻った）ら、送れていない保存を待たずに送る
        if (!snap.metadata.fromCache && saveQueueRef.current.length > 0 && retryTimerRef.current !== null) {
          retryDelayRef.current = RETRY_MIN_MS;
          void flushRef.current();
        }
      },
      handleSnapshotError("menus")
    );

    const unsubRecipes = onSnapshot(
      collection(db, `${base}/recipes`),
      { includeMetadataChanges: true },
      (snap) => {
        if (!active) return;
        snapshotReceived.recipes = true;
        const serverRecipes = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Recipe));
        // 送れていない保存のレシピ（圏外で作った・直したもの）も、表示からは消さない
        const data = applyPendingRecipes(serverRecipes, saveQueueRef.current);
        setRecipesLocal((prev) =>
          JSON.stringify(prev) === JSON.stringify(data) ? prev : data
        );
        writeLocalCacheDebounced(householdId, "recipes", serverRecipes);
        setLoadingData(false);
      },
      handleSnapshotError("recipes")
    );

    const unsubCategories = onSnapshot(
      collection(db, `${base}/categories`),
      (snap) => {
        if (!active) return;
        snapshotReceived.categories = true;
        const data = snap.docs.map((d) => ({ id: d.id, name: d.data().name as string }));
        setCategoriesLocal((prev) =>
          JSON.stringify(prev) === JSON.stringify(data) ? prev : data
        );
        writeLocalCacheDebounced(householdId, "categories", data);
        setLoadingData(false);

        if (snap.empty && !snap.metadata.fromCache) {
          initDefaultCategories(householdId).catch(
            handleSnapshotError("categories init")
          );
        }
      },
      handleSnapshotError("categories")
    );

    return () => {
      active = false;
      unsubMenus(); unsubRecipes(); unsubCategories();
    };
  }, [householdId]);

  // 献立に使ったレシピは将来の分析に使うため、献立専用レシピも自動では削除しない（2026-10-10方針変更）。

  // ─── デフォルトカテゴリ初期書き込み ────────────────────────────────────────
  const initDefaultCategories = async (hid: string): Promise<void> => {
    const batch = writeBatch(db);
    defaultRecipeCategories.forEach((cat) => {
      batch.set(doc(db, `households/${hid}/categories`, cat.id), { name: cat.name });
    });
    await batch.commit();
  };

  // Firestore may keep writes pending while offline; notify only after rejection.
  const trackUserWrite = (write: Promise<unknown>, hid: string): void => {
    void write.catch(() => {
      if (currentHouseholdIdRef.current === hid) {
        setSaveFailure({ householdId: hid });
      }
    });
  };

  const dismissSaveFailure = useCallback(() => setSaveFailure(null), []);

  // ─── 献立の操作（＋レシピ）を保存する ──────────────────────────────────────────
  // 画面はすぐに変え、サーバーには transaction で「その日の最新の一覧」に同じ操作を当てて書く
  // （外部連携の Muse などが同じ日に足した料理を消さない）。
  // 保存は端末に覚えてから古い順に送る。圏外のときも1日分の上書きはせず、電波が戻ったら同じ操作を送り直す。
  const updateMenus = useCallback((ops: MenuOp[], recipesToSave: Recipe[] = []): void => {
    if (ops.length === 0 && recipesToSave.length === 0) return;
    const hid = householdId;
    // 入れ替えは、送り直しても元に戻らないよう料理ごとの移動にする
    const menuOps = expandSwapDays(menusRef.current, ops);
    // レシピは、手元の前の内容と比べて新規か変更かを決める
    const recipeWrites = recipesToSave
      .map((recipe) => toRecipeWrite(recipe, recipesRef.current.find((r) => r.id === recipe.id)))
      .filter((write): write is RecipeWrite => write !== null);
    if (recipesToSave.length > 0) {
      setRecipesLocal((prev) => {
        const next = [...prev];
        recipesToSave.forEach((recipe) => {
          const index = next.findIndex((item) => item.id === recipe.id);
          if (index < 0) next.push(recipe); else next[index] = recipe;
        });
        return next;
      });
    }
    setMenusLocal((prev) => applyMenuOps(prev, menuOps));
    if (!hid || (menuOps.length === 0 && recipeWrites.length === 0)) return;

    const save: PendingSave = {
      key: `${Date.now().toString(36)}-${(nextSaveIdRef.current++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      ops: menuOps,
      recipes: recipeWrites,
    };
    saveQueueRef.current = [...saveQueueRef.current, save];
    // 前回の分を読み込み終わるまでは書かない（読み込みの後で、前回の分とまとめて書く）
    if (queueLoadedRef.current) writePendingSaves(hid, saveQueueRef.current);
    void flushRef.current();
  }, [householdId]);

  // ─── setRecipes（React.Dispatch互換） ────────────────────────────────────────
  const setRecipes = useCallback(
    (updater: React.SetStateAction<Recipe[]>): void => {
      setRecipesLocal((prev) => {
        const requestedNext = typeof updater === "function" ? updater(prev) : updater;
        const requestedIds = new Set(requestedNext.map((recipe) => recipe.id));
        // setRecipesで外されたレシピは物理削除せず、一覧から外すだけにする。
        // 物理削除は、献立で未使用と確認できたときだけ removeRecipe で行う。
        const retainedRecipes = prev
          .filter((recipe) => !requestedIds.has(recipe.id))
          .map((recipe) => ({ ...recipe, showInList: false }));
        const next = [...requestedNext, ...retainedRecipes];
        if (householdId) {
          // 追加・更新
          // 新しいレシピは登録、変わったレシピは変わった項目だけを書く（他の端末や Muse の変更を戻さない）
          next.forEach((recipe) => {
            const old = prev.find((r) => r.id === recipe.id);
            const { id, ...data } = recipe;
            const ref = doc(db, `households/${householdId}/recipes`, id);
            if (!old) {
              trackUserWrite(setDoc(ref, stripUndefined(data)), householdId);
              return;
            }
            const changes = recipeChanges(old, recipe);
            if (hasChanges(changes)) trackUserWrite(updateDoc(ref, toFirestoreChanges(changes)), householdId);
          });
        }
        return next;
      });
    },
    [householdId]
  );

  // ─── レシピ一覧からの削除 ────────────────────────────────────────────────────
  // 献立で使ったことがあるか（アプリが読み込んでいない過去の献立も含む）。
  // オフラインのキャッシュでは過去の献立が欠けるため、サーバーから読む。確認できなければ「使った」とみなす。
  const checkRecipeUsed = useCallback(async (recipe: Recipe): Promise<boolean> => {
    if (!householdId) return true;
    try {
      const snap = await getDocsFromServer(collection(db, `households/${householdId}/menus`));
      const allMenus: Menus = {};
      snap.docs.forEach((d) => { allMenus[d.id] = (d.data().items ?? []) as MenuItem[]; });
      return isRecipeUsedInMenus(recipe, allMenus);
    } catch (err) {
      console.error("[useFirestore] recipe usage check failed:", err);
      return true;
    }
  }, [householdId]);

  // keepData: true なら一覧から外すだけ（データは残す）、false なら物理削除する。
  const removeRecipe = useCallback((recipeId: string, keepData: boolean): void => {
    if (keepData) {
      setRecipes((prev) => prev.filter((recipe) => recipe.id !== recipeId));
      return;
    }
    setRecipesLocal((prev) => prev.filter((recipe) => recipe.id !== recipeId));
    if (householdId) {
      trackUserWrite(deleteDoc(doc(db, `households/${householdId}/recipes`, recipeId)), householdId);
    }
  }, [householdId, setRecipes]);

  // ─── setCategories（React.Dispatch互換） ─────────────────────────────────────
  const setCategories = useCallback(
    (updater: React.SetStateAction<RecipeCategory[]>): void => {
      setCategoriesLocal((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (householdId) {
          const batch = writeBatch(db);
          // 削除されたカテゴリ
          const deletedIds: string[] = [];
          prev.forEach((cat) => {
            if (!next.find((c) => c.id === cat.id)) {
              batch.delete(doc(db, `households/${householdId}/categories`, cat.id));
              deletedIds.push(cat.id);
            }
          });
          // 追加・更新されたカテゴリ
          next.forEach((cat) => {
            const old = prev.find((c) => c.id === cat.id);
            if (!old || old.name !== cat.name) {
              batch.set(doc(db, `households/${householdId}/categories`, cat.id), { name: cat.name });
            }
          });
          trackUserWrite(batch.commit(), householdId);

          // 削除されたカテゴリを参照しているレシピの categoryIds からも除去（孤立参照を防ぐ）
          if (deletedIds.length > 0) {
            setRecipesLocal((prevRecipes) => {
              const updated = prevRecipes.map((r) => {
                if (!r.categoryIds || r.categoryIds.length === 0) return r;
                const filtered = r.categoryIds.filter((cid) => !deletedIds.includes(cid));
                if (filtered.length === r.categoryIds.length) return r;
                const updatedRecipe = { ...r, categoryIds: filtered };
                // Firestoreにも反映（categoryIds だけを書く）
                trackUserWrite(updateDoc(doc(db, `households/${householdId}/recipes`, r.id), { categoryIds: filtered }), householdId);
                return updatedRecipe;
              });
              return updated;
            });
          }
        }
        return next;
      });
    },
    [householdId]
  );

  return {
    menus,
    recipes,
    categories,
    loadingData,
    loadError,
    saveError: saveFailure?.householdId === householdId
      ? "保存できませんでした。変更が反映されていない可能性があります。"
      : null,
    dismissSaveFailure,
    /** 圏外のため、献立の変更がまだサーバーに届いていない（電波が戻ると自動で送る） */
    waitingForNetwork,
    updateMenus,
    setRecipes,
    checkRecipeUsed,
    removeRecipe,
    setCategories,
  };
}
