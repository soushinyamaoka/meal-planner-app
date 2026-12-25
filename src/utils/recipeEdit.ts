// 編集フォームの保存。フォームを開いたときの内容と比べて「自分が変えた項目」だけを、いまの最新のレシピに当てる
// （開いている間に別の端末や Muse が直した項目を、古い内容に戻さない）。
import { Recipe, RecipeFormData } from "../types";

const FIELD_LABELS = { name: "レシピ名", url: "参考URL", ingredients: "材料", steps: "作り方", memo: "メモ" } as const;
type TextField = keyof typeof FIELD_LABELS;
const TEXT_FIELDS = Object.keys(FIELD_LABELS) as TextField[];

/** フォームが保存するときと同じ形にそろえる（空白や空行の違いだけなら、変えたとみなさない） */
function formValue(recipe: RecipeFormData, field: TextField): string | string[] | undefined {
  if (field === "ingredients" || field === "steps") {
    return (recipe[field] ?? []).join("\n").split("\n").map((line) => line.trim()).filter(Boolean);
  }
  return recipe[field]?.trim() || undefined;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * base: フォームを開いたときの内容 / edited: 保存しようとしている内容 / latest: いまの最新の内容
 * conflicts: 自分も相手も別々の内容に変えた項目の名前（merged では自分の内容になっている）
 */
export function mergeRecipeEdit(base: RecipeFormData, edited: RecipeFormData, latest: Recipe): { merged: Recipe; conflicts: string[] } {
  const merged: Recipe = { ...latest };
  const conflicts: string[] = [];
  TEXT_FIELDS.forEach((field) => {
    const before = formValue(base, field);
    const mine = formValue(edited, field);
    const theirs = formValue(latest, field);
    if (same(before, mine) || same(mine, theirs)) return; // 自分は変えていない／相手も同じ内容にした
    if (!same(before, theirs)) conflicts.push(FIELD_LABELS[field]);
    (merged as Record<string, unknown>)[field] = mine;
  });
  // カテゴリは、自分が付けた分・外した分だけを当てる（ぶつからない）
  const before = base.categoryIds ?? [];
  const mine = edited.categoryIds ?? [];
  const theirs = latest.categoryIds ?? [];
  const added = mine.filter((id) => !before.includes(id) && !theirs.includes(id));
  const removed = before.filter((id) => !mine.includes(id));
  if (added.length > 0 || removed.some((id) => theirs.includes(id))) {
    merged.categoryIds = [...theirs.filter((id) => !removed.includes(id)), ...added];
  }
  return { merged, conflicts };
}
