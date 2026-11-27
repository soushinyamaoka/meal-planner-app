import { useState, useEffect, useCallback, useRef } from "react";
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
} from "firebase/firestore";
import { db } from "../config/firebaseConfig";
import { Recipe, Menus, RecipeCategory, MenuItem } from "../types";
import { defaultRecipeCategories } from "../data/sampleData";
import { ARCHIVE_DAYS, DAYS_AFTER, getDateKey } from "../utils/helpers";
import { readLocalCache, writeLocalCacheDebounced } from "../utils/localCache";
import { isRecipeUsedInMenus } from "../utils/recipeUsage";
import { MenuOp, applyMenuOps, datesOf } from "../utils/menuOps";
import { REMOVED, RecipeChanges, hasChanges, recipeChanges } from "../utils/recipeDiff";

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
  // サーバー（Firestore）から届いた最新の献立と、まだ保存が終わっていない献立の操作。
  // 保存の途中に別の更新が届いても、表示から自分の変更が消えないよう、届いた献立に未保存の操作を当てて表示する
  const lastServerMenusRef = useRef<Menus | null>(null);
  const pendingMenuOpsRef = useRef(new Map<number, MenuOp[]>());
  const nextPendingIdRef = useRef(0);
  const pendingMenuOps = (): MenuOp[] => [...pendingMenuOpsRef.current.values()].flat();

  // ─── Firestoreリスナー ───────────────────────────────────────────────────────
  useEffect(() => {
    setSaveFailure(null);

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
    pendingMenuOpsRef.current.clear();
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
    ]).then(([cachedMenus, cachedRecipes, cachedCategories]) => {
      if (!active) return;

      if (!snapshotReceived.menus && cachedMenus !== null) {
        setMenusLocal(cachedMenus);
      }
      if (!snapshotReceived.recipes && cachedRecipes !== null) {
        setRecipesLocal(cachedRecipes);
      }
      if (!snapshotReceived.categories && cachedCategories !== null) {
        setCategoriesLocal(cachedCategories);
      }
      setLoadingData(false);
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
      },
      handleSnapshotError("menus")
    );

    const unsubRecipes = onSnapshot(
      collection(db, `${base}/recipes`),
      { includeMetadataChanges: true },
      (snap) => {
        if (!active) return;
        snapshotReceived.recipes = true;
        const data = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Recipe));
        setRecipesLocal((prev) =>
          JSON.stringify(prev) === JSON.stringify(data) ? prev : data
        );
        writeLocalCacheDebounced(householdId, "recipes", data);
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
  // オフラインで transaction が使えないときは、従来どおり手元の1日分で上書きする（電波が戻ったら送られる）。
  const updateMenus = useCallback((ops: MenuOp[], recipesToSave: Recipe[] = []): void => {
    if (ops.length === 0 && recipesToSave.length === 0) return;
    const hid = householdId;
    // レシピは、手元の前の内容と比べて新規か変更かを決める
    const recipeWrites = recipesToSave.map((recipe) => ({
      recipe,
      before: recipesRef.current.find((r) => r.id === recipe.id),
    }));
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
    setMenusLocal((prev) => applyMenuOps(prev, ops));
    if (!hid) return;

    const pendingId = nextPendingIdRef.current++;
    pendingMenuOpsRef.current.set(pendingId, ops);
    // 保存が終わったら未保存の操作から外し、届いている最新の献立から表示を作り直す
    const settle = (): void => {
      pendingMenuOpsRef.current.delete(pendingId);
      const server = lastServerMenusRef.current;
      if (server && currentHouseholdIdRef.current === hid) {
        const data = applyMenuOps(server, pendingMenuOps());
        setMenusLocal((prev) => (JSON.stringify(prev) === JSON.stringify(data) ? prev : data));
      }
    };
    const dates = datesOf(ops);
    const menuRef = (dateKey: string) => doc(db, `households/${hid}/menus`, dateKey);
    const recipeRef = (id: string) => doc(db, `households/${hid}/recipes`, id);
    const recipeWrite = (
      write: { set: (ref: ReturnType<typeof recipeRef>, data: object) => unknown; update: (ref: ReturnType<typeof recipeRef>, data: Record<string, unknown>) => unknown },
    ): void => {
      recipeWrites.forEach(({ recipe, before }) => {
        const { id, ...data } = recipe;
        if (!before) {
          write.set(recipeRef(id), stripUndefined(data));
          return;
        }
        const changes = recipeChanges(before, recipe);
        if (hasChanges(changes)) write.update(recipeRef(id), toFirestoreChanges(changes));
      });
    };

    const transaction = runTransaction(db, async (tx) => {
      const snaps = await Promise.all(dates.map((dateKey) => tx.get(menuRef(dateKey))));
      const server: Menus = {};
      snaps.forEach((snap, i) => {
        if (snap.exists()) server[dates[i]] = (snap.data().items ?? []) as MenuItem[];
      });
      const result = applyMenuOps(server, ops);
      recipeWrite({ set: (ref, data) => tx.set(ref, data), update: (ref, data) => tx.update(ref, data) });
      dates.forEach((dateKey, i) => {
        const items = result[dateKey];
        if (!items) {
          if (snaps[i].exists()) tx.delete(menuRef(dateKey));
        } else if (JSON.stringify(items) !== JSON.stringify(server[dateKey])) {
          tx.set(menuRef(dateKey), menuDocData(items));
        }
      });
    });

    transaction
      .then(settle)
      .catch((err: unknown) => {
        const code = (err as { code?: string } | null)?.code;
        if (code !== "unavailable") {
          console.error("[useFirestore] menu transaction failed:", err);
          settle();
          if (currentHouseholdIdRef.current === hid) setSaveFailure({ householdId: hid });
          return;
        }
        // オフライン: 手元の表示の1日分で上書きする（従来の保存方法。この場合だけ、同じ日の他の変更を上書きし得る）
        const batch = writeBatch(db);
        recipeWrite({ set: (ref, data) => batch.set(ref, data), update: (ref, data) => batch.update(ref, data) });
        const local = menusRef.current;
        dates.forEach((dateKey) => {
          const items = local[dateKey];
          if (!items || items.length === 0) batch.delete(menuRef(dateKey));
          else batch.set(menuRef(dateKey), menuDocData(items));
        });
        // batch は端末内のキャッシュにすぐ入って表示にも出るので、未保存の操作から外してよい
        trackUserWrite(batch.commit(), hid);
        settle();
      });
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
    updateMenus,
    setRecipes,
    checkRecipeUsed,
    removeRecipe,
    setCategories,
  };
}
