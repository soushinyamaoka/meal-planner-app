// まだサーバーに届いていない保存（献立の操作＋一緒に保存するレシピ）。
// 圏外のときは端末に覚えておき、電波が戻ったら送る（useFirestore の updateMenus）。JSON にできる形だけを持つ。
import { Recipe } from "../types";
import { MenuOp } from "./menuOps";
import { REMOVED, hasChanges, recipeChanges } from "./recipeDiff";

/** Firestoreに書き込む前に undefined のフィールドを除く */
function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * 献立の操作と一緒に保存するレシピ（端末に覚えておけるよう、JSON にできる形）。
 * 新しいレシピは create（中身）、変えたレシピは update（変わった項目）と remove（消した項目の名前）。
 */
export type RecipeWrite = {
  id: string;
  create?: Record<string, unknown>;
  update?: Record<string, unknown>;
  remove?: string[];
};

/** まだサーバーに届いていない保存1回分 */
export type PendingSave = { key: string; ops: MenuOp[]; recipes: RecipeWrite[] };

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
    const updated: Record<string, unknown> = { ...next[index], ...(write.update ?? {}) };
    (write.remove ?? []).forEach((field) => { delete updated[field]; });
    next[index] = updated as unknown as Recipe;
  });
  return next;
}

export function isPendingSave(value: unknown): value is PendingSave {
  const save = value as PendingSave | null;
  return !!save && typeof save.key === "string" && Array.isArray(save.ops) && Array.isArray(save.recipes);
}
