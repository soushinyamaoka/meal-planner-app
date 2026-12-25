// まだサーバーに届いていない保存（献立の操作・レシピ・カテゴリの変更）。
// 圏外のときは端末に覚えておき、電波が戻ったら送る（useFirestore）。JSON にできる形だけを持つ。
import { Recipe, RecipeCategory } from "../types";
import { MenuOp } from "./menuOps";
import { REMOVED, hasChanges, recipeChanges } from "./recipeDiff";

/** Firestoreに書き込む前に undefined のフィールドを除く */
export function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * 保存するレシピ（端末に覚えておけるよう、JSON にできる形）。
 * 新しいレシピは create（中身）、変えたレシピは update（変わった項目）と remove（消した項目の名前）、
 * 物理削除は delete、消したカテゴリを外すだけなら dropCategoryIds（サーバーの最新の一覧から外す）。
 */
export type RecipeWrite = {
  id: string;
  create?: Record<string, unknown>;
  update?: Record<string, unknown>;
  remove?: string[];
  delete?: true;
  dropCategoryIds?: string[];
};

/** 保存するカテゴリ。追加は create、名前の変更は rename（すでに消されていれば何もしない）、削除は delete */
export type CategoryWrite = { id: string; create?: string; rename?: string; delete?: true };

/** まだサーバーに届いていない保存1回分 */
export type PendingSave = { key: string; ops: MenuOp[]; recipes: RecipeWrite[]; categories?: CategoryWrite[] };

export function toRecipeWrite(recipe: Recipe, before: Recipe | undefined): RecipeWrite | null {
  const { id, ...data } = recipe;
  if (!before) return { id, create: stripUndefined(data) as Record<string, unknown> };
  const changes = recipeChanges(before, recipe);
  if (!hasChanges(changes)) return null;
  const update: Record<string, unknown> = {};
  const remove: string[] = [];
  Object.entries(changes).forEach(([field, value]) => {
    if (value === REMOVED) remove.push(field); else update[field] = value;
  });
  return { id, update, remove };
}

/** 送れていない保存のレシピを、届いたレシピの一覧に当てる（表示用。元の一覧は変えない） */
export function applyPendingRecipes(recipes: Recipe[], saves: PendingSave[]): Recipe[] {
  const writes = saves.flatMap((save) => save.recipes);
  if (writes.length === 0) return recipes;
  const next = [...recipes];
  writes.forEach((write) => {
    const index = next.findIndex((recipe) => recipe.id === write.id);
    if (write.create) {
      if (index < 0) next.push({ ...(write.create as Omit<Recipe, "id">), id: write.id });
      return;
    }
    if (index < 0) return;
    if (write.delete) { next.splice(index, 1); return; }
    const updated: Record<string, unknown> = { ...next[index], ...(write.update ?? {}) };
    (write.remove ?? []).forEach((field) => { delete updated[field]; });
    const drop = write.dropCategoryIds;
    if (drop && next[index].categoryIds) updated.categoryIds = next[index].categoryIds?.filter((id) => !drop.includes(id));
    next[index] = updated as unknown as Recipe;
  });
  return next;
}

/** カテゴリの前後を比べ、保存する形にする */
export function toCategoryWrites(before: RecipeCategory[], after: RecipeCategory[]): CategoryWrite[] {
  const writes: CategoryWrite[] = before
    .filter((cat) => !after.some((c) => c.id === cat.id))
    .map((cat) => ({ id: cat.id, delete: true }));
  after.forEach((cat) => {
    const old = before.find((c) => c.id === cat.id);
    if (!old) writes.push({ id: cat.id, create: cat.name });
    else if (old.name !== cat.name) writes.push({ id: cat.id, rename: cat.name });
  });
  return writes;
}

/** 送れていない保存のカテゴリを、届いたカテゴリの一覧に当てる（表示用。元の一覧は変えない） */
export function applyPendingCategories(categories: RecipeCategory[], saves: PendingSave[]): RecipeCategory[] {
  return saves.flatMap((save) => save.categories ?? []).reduce((list, write) => {
    if (write.delete) return list.filter((cat) => cat.id !== write.id);
    if (write.create !== undefined) {
      return list.some((cat) => cat.id === write.id) ? list : [...list, { id: write.id, name: write.create }];
    }
    return list.map((cat) => (cat.id === write.id ? { ...cat, name: write.rename ?? cat.name } : cat));
  }, categories);
}

export function isPendingSave(value: unknown): value is PendingSave {
  const save = value as PendingSave | null;
  return !!save && typeof save.key === "string" && Array.isArray(save.ops) && Array.isArray(save.recipes)
    && (save.categories === undefined || Array.isArray(save.categories));
}
