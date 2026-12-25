// 保存1回分（献立の操作・レシピ・カテゴリの変更）を Firestore に送る（useFirestore から使う）。
// React Native に頼らないので、エミュレータでそのまま確かめられる。
import {
  deleteField,
  doc,
  runTransaction,
  serverTimestamp,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from "firebase/firestore";
import { MenuItem, Menus } from "../types";
import { applyMenuOps, datesOf } from "./menuOps";
import { PendingSave } from "./pendingSaves";

/** 献立の1日分を Firestore に書く形にする（料理ごとに undefined の項目を除く） */
function menuDocData(items: MenuItem[]): { items: Partial<MenuItem>[] } {
  return {
    items: items.map((item) => Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)) as Partial<MenuItem>),
  };
}

/**
 * 届いた保存の印（households/{世帯}/appliedSaves/{保存のkey}）。保存と同じ transaction で書く。
 * 圏外で「送れたか分からない」まま送り直しても、印があれば何もしない。
 * IDの無い古い料理は「何番目＋料理名」で探すので、同じ名前の料理があると、送り直しで別の1品を外し得る。印でそれを防ぐ。
 * 送れたことを確かめ、端末の未保存の一覧から外した後に消す（消せなくても害は無い）。
 */
export function appliedSaveRef(db: Firestore, hid: string, key: string): DocumentReference {
  return doc(db, `households/${hid}/appliedSaves`, key);
}

/**
 * 保存1回分を、transaction の中でサーバーの最新の献立に当てて書く。
 * すでに届いている保存（印がある）なら何もしない。印が無いときも、操作は2回当てても結果が変わりにくい形にしてある
 * （足す料理はIDで重ならず、外す・移す料理は見つからなければ何もしない。新しいレシピは、すでにあれば書かない）。
 */
export function runSave(db: Firestore, hid: string, save: PendingSave): Promise<void> {
  const dates = datesOf(save.ops);
  const menuRef = (dateKey: string): DocumentReference => doc(db, `households/${hid}/menus`, dateKey);
  const recipeRef = (id: string): DocumentReference => doc(db, `households/${hid}/recipes`, id);
  const categoryRef = (id: string): DocumentReference => doc(db, `households/${hid}/categories`, id);
  const creates = save.recipes.filter((r) => r.create);
  const drops = save.recipes.filter((r) => r.dropCategoryIds);
  const categories = save.categories ?? [];
  return runTransaction(db, async (tx: Transaction) => {
    // transaction では、読むのを書くより先に済ませる
    const marker = await tx.get(appliedSaveRef(db, hid, save.key));
    if (marker.exists()) return; // 前に送ったときに届いていた
    const snaps = await Promise.all(dates.map((dateKey) => tx.get(menuRef(dateKey))));
    const created = await Promise.all(creates.map((r) => tx.get(recipeRef(r.id))));
    const dropped = await Promise.all(drops.map((r) => tx.get(recipeRef(r.id))));
    const categorySnaps = await Promise.all(categories.map((c) => tx.get(categoryRef(c.id))));
    const server: Menus = {};
    snaps.forEach((snap, i) => {
      if (snap.exists()) server[dates[i]] = (snap.data().items ?? []) as MenuItem[];
    });
    const result = applyMenuOps(server, save.ops);
    creates.forEach((r, i) => {
      if (!created[i].exists()) tx.set(recipeRef(r.id), r.create as Record<string, unknown>);
    });
    save.recipes.forEach((r) => {
      if (r.create || r.dropCategoryIds) return;
      if (r.delete) { tx.delete(recipeRef(r.id)); return; }
      const fields: Record<string, unknown> = { ...(r.update ?? {}) };
      (r.remove ?? []).forEach((field) => { fields[field] = deleteField(); });
      if (Object.keys(fields).length > 0) tx.update(recipeRef(r.id), fields);
    });
    // 消したカテゴリを、サーバーの最新のレシピから外す
    drops.forEach((r, i) => {
      const current = dropped[i].data()?.categoryIds as string[] | undefined;
      const rest = current?.filter((id) => !r.dropCategoryIds?.includes(id));
      if (current && rest && rest.length !== current.length) tx.update(recipeRef(r.id), { categoryIds: rest });
    });
    categories.forEach((c, i) => {
      const exists = categorySnaps[i].exists();
      if (c.delete) { if (exists) tx.delete(categoryRef(c.id)); return; }
      if (c.create !== undefined) { if (!exists) tx.set(categoryRef(c.id), { name: c.create }); return; }
      if (exists && c.rename !== undefined) tx.update(categoryRef(c.id), { name: c.rename });
    });
    dates.forEach((dateKey, i) => {
      const items = result[dateKey];
      if (!items) {
        if (snaps[i].exists()) tx.delete(menuRef(dateKey));
      } else if (JSON.stringify(items) !== JSON.stringify(server[dateKey])) {
        tx.set(menuRef(dateKey), menuDocData(items));
      }
    });
    tx.set(appliedSaveRef(db, hid, save.key), { appliedAt: serverTimestamp() });
  });
}
