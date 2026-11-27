// 献立の変更を「操作」で表し、献立に当てる。
// アプリは1日分の一覧を丸ごと上書きせず、保存のときにサーバーの最新の一覧へ同じ操作を当てる
// （外部連携の Muse などが同じ日に足した料理を消さないため）。
import { Menus, MenuItem, Recipe } from "../types";

/** 献立の操作（＋一緒に保存するレシピ）を保存する窓口（useFirestore の updateMenus） */
export type UpdateMenus = (ops: MenuOp[], recipes?: Recipe[]) => void;

/** 日ごとの追加分を add の操作にする */
export function addOps(additions: Record<string, MenuItem[]>): MenuOp[] {
  return Object.entries(additions)
    .filter(([, items]) => items.length > 0)
    .map(([dateKey, items]) => ({ type: "add", dateKey, items }));
}

/** 料理の指し方。IDがあればIDで探す。IDの無い古い料理は「何番目＋料理名」で探す */
export type ItemRef = { id?: string; index: number; name: string };

export type MenuOp =
  /** その日の末尾に足す（1品でも複数でも） */
  | { type: "add"; dateKey: string; items: MenuItem[] }
  /** 1品外す */
  | { type: "remove"; dateKey: string; target: ItemRef }
  /** 1品を差し替える（並び順はそのまま） */
  | { type: "replace"; dateKey: string; target: ItemRef; item: MenuItem }
  /** 別の日の末尾へ移す */
  | { type: "move"; from: string; to: string; target: ItemRef }
  /** 2日分を入れ替える */
  | { type: "swapDays"; a: string; b: string };

/** 一覧の中の料理を表す ItemRef を作る */
export function refOf(items: MenuItem[], index: number): ItemRef {
  const item = items[index];
  return item?.id ? { id: item.id, index, name: item.name } : { index, name: item?.name ?? "" };
}

/** 料理を探す。見つからなければ -1（別の端末や Muse がすでに外した等） */
export function findItemIndex(items: MenuItem[], target: ItemRef): number {
  if (target.id) return items.findIndex((item) => item.id === target.id);
  const atIndex = items[target.index];
  if (atIndex && !atIndex.id && atIndex.name === target.name) return target.index;
  // 前の料理が外されて位置がずれた場合: IDの無い同じ名前の料理のうち、最初のもの
  return items.findIndex((item) => !item.id && item.name === target.name);
}

/**
 * 2日分の入れ替え（swapDays）を、料理ごとの移動（move）に直す。
 * 移動は同じ操作を2回当てても結果が変わらない（2回目は移す料理が見つからず何もしない）ので、
 * 圏外のあとに送り直しても、入れ替えが元に戻らない。送るまでの間に別の端末や Muse が足した料理は、その日に残る。
 */
export function expandSwapDays(menus: Menus, ops: MenuOp[]): MenuOp[] {
  let current = menus;
  const expanded: MenuOp[] = [];
  ops.forEach((op) => {
    if (op.type !== "swapDays") {
      expanded.push(op);
      current = applyMenuOps(current, [op]);
      return;
    }
    if (op.a === op.b) return;
    const a = current[op.a] ?? [];
    const b = current[op.b] ?? [];
    // a の料理を b の末尾へ移したあと、もとの b の料理（先頭に残っている）を a へ移す
    const moves: MenuOp[] = [
      ...a.map((_, i): MenuOp => ({ type: "move", from: op.a, to: op.b, target: refOf(a, i) })),
      ...b.map((_, i): MenuOp => ({ type: "move", from: op.b, to: op.a, target: refOf(b, i) })),
    ];
    expanded.push(...moves);
    current = applyMenuOps(current, moves);
  });
  return expanded;
}

/** 操作が触る日 */
export function datesOf(ops: MenuOp[]): string[] {
  const dates = new Set<string>();
  ops.forEach((op) => {
    if (op.type === "move") { dates.add(op.from); dates.add(op.to); }
    else if (op.type === "swapDays") { dates.add(op.a); dates.add(op.b); }
    else dates.add(op.dateKey);
  });
  return [...dates];
}

/**
 * 献立に操作を順に当てた結果を返す（元の献立は変えない）。
 * 対象の料理が見つからない操作は何もしない。料理が無くなった日は献立から消える。
 */
export function applyMenuOps(menus: Menus, ops: MenuOp[]): Menus {
  const next: Menus = { ...menus };
  const day = (dateKey: string): MenuItem[] => [...(next[dateKey] ?? [])];
  const put = (dateKey: string, items: MenuItem[]): void => {
    if (items.length === 0) delete next[dateKey];
    else next[dateKey] = items;
  };

  ops.forEach((op) => {
    switch (op.type) {
      case "add": {
        // 同じIDの料理がすでにあれば足さない（同じ操作を2回当てても1品だけになる）
        const items = day(op.dateKey);
        const known = new Set(items.map((item) => item.id).filter(Boolean));
        const added = op.items.filter((item) => !item.id || !known.has(item.id));
        if (added.length > 0) put(op.dateKey, [...items, ...added]);
        break;
      }
      case "remove": {
        const items = day(op.dateKey);
        const index = findItemIndex(items, op.target);
        if (index < 0) break;
        items.splice(index, 1);
        put(op.dateKey, items);
        break;
      }
      case "replace": {
        const items = day(op.dateKey);
        const index = findItemIndex(items, op.target);
        if (index < 0) break;
        items[index] = op.item;
        put(op.dateKey, items);
        break;
      }
      case "move": {
        if (op.from === op.to) break;
        const source = day(op.from);
        const index = findItemIndex(source, op.target);
        if (index < 0) break;
        const [item] = source.splice(index, 1);
        put(op.from, source);
        put(op.to, [...day(op.to), item]);
        break;
      }
      case "swapDays": {
        if (op.a === op.b) break;
        const a = day(op.a);
        const b = day(op.b);
        put(op.a, b);
        put(op.b, a);
        break;
      }
    }
  });
  return next;
}
