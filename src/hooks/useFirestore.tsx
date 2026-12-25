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
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  writeBatch,
} from "firebase/firestore";
import { auth, db } from "../config/firebaseConfig";
import { Recipe, Menus, RecipeCategory, MenuItem } from "../types";
import { defaultRecipeCategories } from "../data/sampleData";
import { ARCHIVE_DAYS, DAYS_AFTER, getDateKey } from "../utils/helpers";
import { readLocalCache, readPendingSaves, writeLocalCacheDebounced, writePendingSaves } from "../utils/localCache";
import { isRecipeUsedInMenus } from "../utils/recipeUsage";
import { MenuOp, applyMenuOps, expandSwapDays } from "../utils/menuOps";
import { REMOVED, RecipeChanges, hasChanges, recipeChanges } from "../utils/recipeDiff";
import { PendingSave, RecipeWrite, applyPendingRecipes, isPendingSave, toRecipeWrite } from "../utils/pendingSaves";
import { appliedSaveRef, runSave } from "../utils/menuSave";
import { useTodayKey } from "./useTodayKey";
import { isNetworkError, withTimeout } from "../utils/network";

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

/** 圏外で送れなかった保存を送り直す間隔（電波が戻ったとき・アプリを開き直したときは待たずに送る） */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** 通信を待つ上限。過ぎたら圏外として扱う */
const TOKEN_TIMEOUT_MS = 15_000;
const SAVE_TIMEOUT_MS = 30_000;
const READ_TIMEOUT_MS = 15_000;

/**
 * 保存を送る前に、ログインの有効期限を確かめる（切れていれば更新する）。
 * 期限切れのまま圏外で transaction を始めると、成功も失敗もせず止まり続けるため、ここで先に見つける。
 */
async function isLoginReady(): Promise<boolean> {
  try {
    await withTimeout(auth.currentUser?.getIdToken() ?? Promise.resolve(""), TOKEN_TIMEOUT_MS);
    return true;
  } catch (err) {
    console.warn("[useFirestore] login token not ready:", (err as { code?: string } | null)?.code);
    return false;
  }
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
  const menusReceivedRef = useRef(false);
  const todayKey = useTodayKey();
  const saveQueueRef = useRef<PendingSave[]>([]);
  const queueHouseholdRef = useRef<string | null>(null);
  const queueLoadedRef = useRef(false);
  const flushingRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryDelayRef = useRef(RETRY_MIN_MS);
  const nextSaveIdRef = useRef(0);
  // 時間切れになった保存。止まっていた送信が後から動くことがあるので、届いた印を消さずに残し、二重を防ぐ
  const timedOutSavesRef = useRef(new Set<string>());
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

  // 圏外：少し待ってから送り直す
  const scheduleRetry = (): void => {
    setWaitingForNetwork(true);
    const delay = retryDelayRef.current;
    retryDelayRef.current = Math.min(delay * 2, RETRY_MAX_MS);
    retryTimerRef.current = setTimeout(() => { retryTimerRef.current = null; void flushRef.current(); }, delay);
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
        const ready = await isLoginReady();
        if (queueHouseholdRef.current !== hid) return;
        if (!ready) { scheduleRetry(); return; }
        try {
          await withTimeout(runSave(db, hid, save), SAVE_TIMEOUT_MS);
        } catch (err: unknown) {
          if (queueHouseholdRef.current !== hid) return;
          if (isNetworkError(err)) {
            if ((err as { code?: string }).code !== "unavailable") timedOutSavesRef.current.add(save.key);
            scheduleRetry();
            return;
          }
          // 圏外以外の失敗（権限・データの不整合など）は送り直しても直らないので、外して知らせる
          console.error("[useFirestore] menu save failed:", err);
          setSaveFailure({ householdId: hid });
        }
        if (queueHouseholdRef.current !== hid) return;
        saveQueueRef.current = saveQueueRef.current.filter((item) => item.key !== save.key);
        const persisted = writePendingSaves(hid, saveQueueRef.current);
        // 端末の未保存の一覧から外したのを書き終えてから、印を消す（先に消すと、アプリが落ちたときに送り直して二重になり得る）
        void persisted.then((ok) => (ok && !timedOutSavesRef.current.has(save.key) ? deleteDoc(appliedSaveRef(db, hid, save.key)) : undefined)).catch(() => undefined);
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
    menusReceivedRef.current = false;
    const snapshotReceived = {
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

      if (!menusReceivedRef.current && cachedMenus !== null) {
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

    const unsubRecipes = onSnapshot(
      collection(db, `${base}/recipes`),
      { includeMetadataChanges: true },
      (snap) => {
        if (!active) return;
        if (snap.metadata.fromCache && !snapshotReceived.recipes) return;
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
      { includeMetadataChanges: true },
      (snap) => {
        if (!active) return;
        if (snap.metadata.fromCache && !snapshotReceived.categories) return;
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
      unsubRecipes(); unsubCategories();
    };
  }, [householdId]);

  // 献立は、今日を基準にした期間（過去7日〜14日先）だけを同期する。日付が変わったら期間を取り直す
  // （新しい期間がサーバーから届くまでは、今の表示を残す）
  useEffect(() => {
    if (!householdId) return;
    let received = false;
    const startDate = new Date(`${todayKey}T00:00:00`);
    startDate.setDate(startDate.getDate() - ARCHIVE_DAYS);
    const endDate = new Date(`${todayKey}T00:00:00`);
    endDate.setDate(endDate.getDate() + DAYS_AFTER);
    const menusQuery = query(
      collection(db, `households/${householdId}/menus`),
      where(documentId(), ">=", getDateKey(startDate)),
      where(documentId(), "<=", getDateKey(endDate))
    );
    let active = true;
    const unsubMenus = onSnapshot(
      menusQuery,
      { includeMetadataChanges: true },
      (snap) => {
        if (!active) return;
        // 圏外で起動したときは空（や一部だけ）の結果が届く。サーバーから届くまでは端末に覚えた内容を使う
        if (snap.metadata.fromCache && !received) return;
        received = true;
        menusReceivedRef.current = true;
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
      (err) => {
        if (!active) return;
        console.error("[useFirestore] menus snapshot error:", err);
        setLoadError("データの取得に失敗しました（menus）");
        setLoadingData(false);
      }
    );
    return () => { active = false; unsubMenus(); };
  }, [householdId, todayKey]);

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

  /** 送れていない献立の変更が端末に残っているか（ログアウトで消える前の確認用） */
  const hasUnsentSaves = useCallback(async (): Promise<boolean> => {
    if (!householdId) return false;
    if (saveQueueRef.current.length > 0) return true;
    // 前回の分をまだ読み込んでいないときは、端末から直接確かめる
    return queueLoadedRef.current ? false : (await readPendingSaves<unknown>(householdId)).length > 0;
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

  // ─── 過去の献立（読むだけ） ─────────────────────────────────────────────────
  // 常に同期するのは過去7日まで。それより前は「過去の献立」の画面で、月ごとにその都度読む。
  // getDocs は圏外でも「0件で成功」になるため、必ずサーバーから読む（読めなければ失敗にする）。
  /** いちばん古い献立の日付（献立が1つも無ければ null） */
  const loadOldestMenuDate = useCallback(async (): Promise<string | null> => {
    if (!householdId) return null;
    const snap = await withTimeout(
      getDocsFromServer(query(collection(db, `households/${householdId}/menus`), orderBy(documentId()), limit(1))),
      READ_TIMEOUT_MS
    );
    return snap.empty ? null : snap.docs[0].id;
  }, [householdId]);

  /** from〜to（YYYY-MM-DD、両端を含む）の献立 */
  const loadMenusInRange = useCallback(async (from: string, to: string): Promise<Menus> => {
    if (!householdId) return {};
    const snap = await withTimeout(getDocsFromServer(query(
      collection(db, `households/${householdId}/menus`),
      where(documentId(), ">=", from),
      where(documentId(), "<=", to)
    )), READ_TIMEOUT_MS);
    const result: Menus = {};
    snap.docs.forEach((d) => { result[d.id] = (d.data().items ?? []) as MenuItem[]; });
    return result;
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
    hasUnsentSaves,
    updateMenus,
    setRecipes,
    checkRecipeUsed,
    loadOldestMenuDate,
    loadMenusInRange,
    removeRecipe,
    setCategories,
  };
}
