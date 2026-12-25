import { useState, useEffect, useRef } from "react";
import { AppState } from "react-native";
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  arrayUnion,
  arrayRemove,
  onSnapshot,
} from "firebase/firestore";
import { db } from "../config/firebaseConfig";
import { Household, HouseholdInvite, AppUser } from "../types";
import { clearStoredHousehold, readStoredHousehold, writeStoredHousehold } from "../utils/localCache";
import { isNetworkError, withTimeout } from "../utils/network";

const USERS_COL = "users";
const HOUSEHOLDS_COL = "households";
/** サーバーへの確認を待つ上限と、圏外のときに確認し直す間隔 */
const LOAD_TIMEOUT_MS = 15_000;
const RECHECK_MS = 30_000;
const OFFLINE_MESSAGE = "電波が届かないため、グループ情報を読み込めませんでした";
const INVITES_COL = "invites"; // invites/{email} でリアルタイム検索可能にする

type UserDoc = {
  householdId?: string;
  email: string;
  displayName: string | null;
};

export type PendingInvite = {
  householdId: string;
  householdName: string;
  invitedBy: string;
  invitedAt: string;
};

export function useHousehold(user: AppUser | null) {
  const [household, setHousehold] = useState<Household | null>(null);
  const [loadingHousehold, setLoadingHousehold] = useState(true);
  const [pendingInvite, setPendingInvite] = useState<PendingInvite | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [reloadKey, setReloadKey] = useState(0);
  const householdRef = useRef(household);
  householdRef.current = household;
  const unsubHouseholdRef = useRef<(() => void) | null>(null);

  /** サーバーへの確認をやり直す（エラー画面の「再試行」） */
  const retryLoad = (): void => setReloadKey((n) => n + 1);

  // 端末に覚えたグループがあればすぐに使い（圏外でも開ける）、並行してサーバーに確かめる
  useEffect(() => {
    if (!user) {
      setHousehold(null);
      setPendingInvite(null);
      setLoadingHousehold(false);
      setLoadError(null);
      return;
    }

    let active = true;
    let checking = false;
    let recheckTimer: ReturnType<typeof setTimeout> | null = null;
    let unsubInvite: (() => void) | null = null;
    // 画面に出せるグループがあるか
    let shown = householdRef.current !== null;

    const show = (next: Household): void => {
      shown = true;
      setHousehold((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      setLoadError(null);
      setLoadingHousehold(false);
    };

    const showNone = (): void => {
      shown = false;
      void clearStoredHousehold(user.uid);
      setHousehold(null);
      setLoadError(null);
      setLoadingHousehold(false);
    };

    const watchHousehold = (householdId: string): void => {
      unsubHouseholdRef.current?.();
      unsubHouseholdRef.current = onSnapshot(
        doc(db, HOUSEHOLDS_COL, householdId),
        { includeMetadataChanges: true },
        (snap) => {
          if (!active) return;
          if (snap.exists()) {
            const next = { id: snap.id, ...snap.data() } as Household;
            show(next);
            void writeStoredHousehold(user.uid, next);
          } else if (!snap.metadata.fromCache) {
            showNone();
          } else if (!shown) {
            // 圏外の「無い」は当てにならない。電波が戻ればこの監視に届く
            setLoadError(OFFLINE_MESSAGE);
            setLoadingHousehold(false);
          }
        },
        (err) => {
          if (!active) return;
          console.error("[useHousehold] household snapshot error:", err);
          setLoadError("グループ情報の取得に失敗しました");
          setLoadingHousehold(false);
        }
      );
    };

    const watchInvite = (): void => {
      // 招待をリアルタイム監視（グループ所属済みでも常に監視）
      unsubInvite?.();
      unsubInvite = onSnapshot(
        doc(db, INVITES_COL, user.email),
        (snap) => {
          setPendingInvite(snap.exists() ? (snap.data() as PendingInvite) : null);
        },
        (err) => {
          // 招待監視の失敗は致命的ではない（招待の検知ができないだけ）
          console.error("[useHousehold] invite snapshot error:", err);
        }
      );
    };

    const checkServer = async (): Promise<void> => {
      if (checking) return;
      checking = true;
      if (recheckTimer !== null) clearTimeout(recheckTimer);
      recheckTimer = null;
      try {
        // ユーザードキュメントの確認・作成（圏外の空の結果で「未所属」と決めないよう、サーバーから読む）
        const userRef = doc(db, USERS_COL, user.uid);
        const userSnap = await withTimeout(getDocFromServer(userRef), LOAD_TIMEOUT_MS);
        if (!active) return;
        const userDoc = userSnap.exists() ? (userSnap.data() as UserDoc) : null;
        if (!userDoc) {
          await withTimeout(setDoc(userRef, {
            email: user.email,
            displayName: user.displayName,
          } satisfies UserDoc), LOAD_TIMEOUT_MS);
        } else if (user.displayName && !userDoc.displayName) {
          // displayNameがauth側にあるがusers側にない場合は補完（signUp直後のケース）
          await withTimeout(setDoc(userRef, { displayName: user.displayName }, { merge: true }), LOAD_TIMEOUT_MS);
        }
        if (!active) return;

        if (userDoc?.householdId) watchHousehold(userDoc.householdId);
        else showNone();
        watchInvite();
      } catch (e) {
        if (!active) return;
        if (isNetworkError(e)) {
          // 覚えたグループで使い続け、電波が戻るまで確認し直す
          if (!shown) { setLoadError(OFFLINE_MESSAGE); setLoadingHousehold(false); }
          recheckTimer = setTimeout(() => { void checkServer(); }, RECHECK_MS);
          return;
        }
        console.error("[useHousehold] init failed:", e);
        setLoadError("初期化に失敗しました: " + (e instanceof Error ? e.message : String(e)));
        setLoadingHousehold(false);
      } finally {
        checking = false;
      }
    };

    setLoadError(null);
    if (!shown) setLoadingHousehold(true);
    void (async () => {
      const stored = shown ? null : await readStoredHousehold(user.uid);
      if (!active) return;
      if (stored) show(stored);
      await checkServer();
    })();

    // アプリを開き直したら、待たずに確認する
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active" && recheckTimer !== null) void checkServer();
    });

    return () => {
      active = false;
      if (recheckTimer !== null) clearTimeout(recheckTimer);
      appState.remove();
      unsubHouseholdRef.current?.();
      unsubHouseholdRef.current = null;
      unsubInvite?.();
    };
  }, [user, reloadKey]);

  /** 新しいhouseholdを作成 */
  const createHousehold = async (name: string): Promise<void> => {
    if (!user) return;
    const newRef = doc(collection(db, HOUSEHOLDS_COL));
    const newHousehold: Omit<Household, "id"> = {
      name,
      members: [user.uid],
      invites: [],
    };
    await setDoc(newRef, newHousehold);
    await setDoc(doc(db, USERS_COL, user.uid), { householdId: newRef.id }, { merge: true });
    const created = { id: newRef.id, ...newHousehold };
    await writeStoredHousehold(user.uid, created);
    setHousehold(created);
  };

  /** 招待を承認してhouseholdに参加（既存グループから移動） */
  const joinHousehold = async (invite: PendingInvite): Promise<void> => {
    if (!user) return;

    // 1. 新グループの存在を確認（失敗したら何もせず終了）
    const newHouseholdRef = doc(db, HOUSEHOLDS_COL, invite.householdId);
    const newHouseholdSnap = await getDoc(newHouseholdRef);
    if (!newHouseholdSnap.exists()) throw new Error("グループが見つかりません");

    const newHouseholdData = { id: newHouseholdSnap.id, ...newHouseholdSnap.data() } as Household;
    const myInvite = newHouseholdData.invites.find((inv) => inv.email === user.email);

    // 2. 新グループに参加（members追加 + 自分の招待のみarrayRemove）
    const updates: Record<string, unknown> = {
      members: arrayUnion(user.uid),
    };
    if (myInvite) {
      updates.invites = arrayRemove(myInvite);
    }
    await updateDoc(newHouseholdRef, updates);

    // 3. ユーザードキュメントを新グループに更新
    await setDoc(doc(db, USERS_COL, user.uid), { householdId: invite.householdId }, { merge: true });

    // 旧グループの監視を止める（脱退すると読めなくなり、エラー画面になるため）
    unsubHouseholdRef.current?.();
    unsubHouseholdRef.current = null;

    // 4. 旧グループから脱退（失敗しても新グループには所属済みなので致命的ではない）
    if (household && household.id !== invite.householdId) {
      try {
        const currentRef = doc(db, HOUSEHOLDS_COL, household.id);
        await updateDoc(currentRef, {
          members: arrayRemove(user.uid),
        });
      } catch (e) {
        console.error("Failed to remove from old household:", e);
      }
    }

    // 5. 招待ドキュメントを削除（失敗しても致命的ではない）
    try {
      await deleteDoc(doc(db, INVITES_COL, user.email));
    } catch (e) {
      console.error("Failed to delete invite doc:", e);
    }

    const mergedMembers = newHouseholdData.members.includes(user.uid)
      ? newHouseholdData.members
      : [...newHouseholdData.members, user.uid];
    const joined: Household = {
      ...newHouseholdData,
      members: mergedMembers,
      invites: myInvite ? newHouseholdData.invites.filter((inv) => inv !== myInvite) : newHouseholdData.invites,
    };
    await writeStoredHousehold(user.uid, joined);
    setHousehold(joined);
    setPendingInvite(null);
    retryLoad(); // 新しいグループを監視し直す
  };

  /** 招待を拒否 */
  const declineInvite = async (): Promise<void> => {
    if (!user) return;

    // 招待元のhousehold.invitesから自分のemailを削除
    if (pendingInvite) {
      try {
        const householdRef = doc(db, HOUSEHOLDS_COL, pendingInvite.householdId);
        const householdSnap = await getDoc(householdRef);
        if (householdSnap.exists()) {
          const householdData = householdSnap.data() as Household;
          const updatedInvites = householdData.invites.filter(
            (inv) => inv.email !== user.email
          );
          await updateDoc(householdRef, { invites: updatedInvites });
        }
      } catch (e) {
        // households側の更新に失敗しても招待ドキュメントの削除は継続する
        console.error("Failed to update household invites on decline:", e);
      }
    }

    await deleteDoc(doc(db, INVITES_COL, user.email));
    setPendingInvite(null);
  };

  /** メールアドレスで招待を送信 */
  const inviteByEmail = async (email: string): Promise<void> => {
    if (!user || !household) return;
    const normalizedEmail = email.trim().toLowerCase();

    // 自分自身は招待できない
    if (normalizedEmail === user.email.toLowerCase()) {
      throw new Error("自分自身は招待できません。");
    }

    // 同グループ内に既に招待中のemailか確認
    const alreadyInvited = household.invites.some(
      (inv) => inv.email.toLowerCase() === normalizedEmail
    );
    if (alreadyInvited) {
      throw new Error("このメールアドレスは既に招待済みです。");
    }

    const invite: HouseholdInvite = {
      email: normalizedEmail,
      invitedBy: user.uid,
      invitedAt: new Date().toISOString(),
    };

    // households/{id}/invites に追加
    const householdRef = doc(db, HOUSEHOLDS_COL, household.id);
    await updateDoc(householdRef, {
      invites: arrayUnion(invite),
    });

    // invites/{email} にも書き込み（リアルタイム検索用）
    await setDoc(doc(db, INVITES_COL, normalizedEmail), {
      householdId: household.id,
      householdName: household.name,
      invitedBy: user.uid,
      invitedAt: new Date().toISOString(),
    } satisfies PendingInvite);
  };

  return {
    household,
    loadingHousehold,
    pendingInvite,
    loadError,
    retryLoad,
    createHousehold,
    joinHousehold,
    declineInvite,
    inviteByEmail,
  };
}
