// レシピの変わった項目だけを取り出す。
// アプリはレシピを丸ごと上書きせず、変わった項目だけを書く（Muse などが別の項目を直していても戻さない）。
import { Recipe } from "../types";

/** 消えた項目を表す印（Firestore に書くときに deleteField() へ置き換える） */
export const REMOVED = Symbol("removed");

export type RecipeChanges = Record<string, unknown>;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 前後のレシピを比べ、変わった項目だけを返す（id は含めない）。
 * 値が undefined になった（消えた）項目は REMOVED。変わっていなければ空のオブジェクト。
 */
export function recipeChanges(before: Recipe, after: Recipe): RecipeChanges {
  const changes: RecipeChanges = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  keys.delete("id");
  keys.forEach((key) => {
    const oldValue = (before as Record<string, unknown>)[key];
    const newValue = (after as Record<string, unknown>)[key];
    if (same(oldValue, newValue)) return;
    changes[key] = newValue === undefined ? REMOVED : newValue;
  });
  return changes;
}

export function hasChanges(changes: RecipeChanges): boolean {
  return Object.keys(changes).length > 0;
}
