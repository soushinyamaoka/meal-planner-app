import type { ItemRef } from "../utils/menuOps";

export type RecipeCategory = {
  id: string;
  name: string;
};

export type RecipeExtractResponse = {
  url: string;
  title: string | null;
  source: string;
  ingredients: string[] | null;
  instructions: string[] | null;
  error?: string;
};

export type Recipe = {
  id: string;
  name: string;
  ingredients: string[];
  steps: string[];
  url?: string;
  categoryIds?: string[];
  showInList?: boolean; // false = 献立専用（レシピ一覧に表示しない）
  memo?: string;
};

export type RecipeFormData = {
  id?: string;
  name: string;
  ingredients: string[];
  steps: string[];
  url?: string;
  categoryIds?: string[];
  memo?: string;
};

export type MenuItem = {
  id?: string; // React keyの安定化用。古いデータでは存在しない可能性あり
  name: string;
  recipeId?: string;
};

export type Menus = Record<string, MenuItem[]>;

export type NurseryMenuDay = { menu: string[]; snack: string[] };
export type NurseryMenus = Record<string, NurseryMenuDay>;
export type NurseryMenuParseResult = { year: number; month: number; days: NurseryMenus };

// AI献立提案（households/{householdId}/mealProposals）。書き込み元は scripts/importMealProposal.mjs、形式は docs/MEAL_PROPOSAL_FORMAT.md
export type MealProposalRole = "main" | "side" | "soup" | "other";
export type MealProposalDish = {
  id: string;
  name: string;
  role: MealProposalRole;
  ingredients: string[];
  steps: string[];
  coopItems?: string[];
  note?: string;
};
export type MealProposalAdoption = { dateKey: string; recipeId: string; adoptedAt: string };
export type MealProposalStatus = "new" | "opened" | "done" | "dismissed";
export type MealProposal = {
  proposalId: string;
  periodStart: string;
  periodEnd: string;
  createdAt: string;
  comment?: string;
  days: { date: string; dishes: MealProposalDish[] }[];
  status: MealProposalStatus;
  adoptions: Record<string, MealProposalAdoption>;
};

export type CoopItem = {
  order_no: string;
  name: string;
  original_name: string;
  quantity: number;
  category: string;
  category_source: "auto" | "user_override";
};

export type CoopCategoryKey = "ingredients" | "kits" | "ready_to_eat" | "baby_food" | "seasonings";

export type CoopCategory = {
  key: CoopCategoryKey;
  label: string;
  emoji: string;
  color: string;
};

export type CoopData = {
  order_date: string;
  order_date_source?: "delivery_schedule" | "email_date" | "import_time" | null;
  total_amount_tax_included?: number | null;
  total_amount_excluding_tax?: number | null;
  parsed_at: string;
  ingredients: CoopItem[];
  kits: CoopItem[];
  ready_to_eat: CoopItem[];
  baby_food: CoopItem[];
  seasonings: CoopItem[];
  excluded: { name: string; reason: string }[];
  // メールの通常取込（定期・手動）の直近の結果。古いAPIでは無い、記録前は null
  fetch_status?: CoopFetchStatus | null;
};

export type CoopFetchStatus = {
  last_attempt_at: string;
  last_result: "success" | "failure";
  last_error_kind: string | null;
  last_success_at: string | null;
  consecutive_failures: number;
};

export type CoopOrderHistoryItem = { name: string; original_name?: string; quantity: number; category: string };
export type CoopOrderHistoryEntry = { order_date: string; order_date_source?: "delivery_schedule" | "email_date" | "import_time" | null; total_amount_tax_included?: number | null; total_amount_excluding_tax?: number | null; total_items: number; ingredient_count?: number; kit_count?: number; items?: CoopOrderHistoryItem[] };
export type CoopOrderHistoryResponse = { last_updated?: string; order_count: number; orders: CoopOrderHistoryEntry[] };

export type SuggestRecipe = {
  name: string;
  source: "ai_generate" | "web_search";
  time?: string;
  difficulty?: string;
  calories?: string;
  ingredients?: string[];
  steps?: string[];
  url?: string;
};

export type SuggestResult = {
  ingredients_used: string[];
  season: string;
  recipes: SuggestRecipe[];
  total_recipes: number;
};

export type PlanRecipe = {
  name: string;
  time?: string;
  difficulty?: string;
  calories?: string;
  ingredients?: string[];
  steps?: string[];
  tips?: string[];
};

export type WebRecipe = {
  name: string;
  url?: string;
  source?: string;
  description?: string;
} | null;

export type PlanDayItem = {
  day: number;
  label: string;
  recipe: PlanRecipe;
  web_recipe: WebRecipe;
  used_ingredients: string[];
  remaining_ingredients: string[];
};

export type PlanResult = {
  plan: PlanDayItem[];
  unused_ingredients: string[];
};

/** 献立の中の1品。並び順は他の端末や Muse の変更でずれるため、料理そのもの（ID、無ければ名前）で指す */
export type MenuRef = { dateKey: string; target: ItemRef };

export type WebSearchItem = {
  name: string;
  url: string | null;
  source: string;
};

export type WebSearchApiResult = {
  recipes: WebSearchItem[];
  total: number;
};

export type SuggestOptions = {
  season?: string;
  genre?: string;
  servings?: number;
  mode?: "generate" | "search" | "both";
};

export type MealPlanOptions = {
  season?: string;
  servings?: number;
  simple_mode?: boolean;
};

export type ModalState = {
  mode: "view" | "edit" | "create" | "create-for-meal" | "unlinked" | "search";
  recipe?: Recipe;
  prefillName?: string;
  dateKey?: string;
  menuRef?: MenuRef;
};

// ─── Firebase / Auth ───────────────────────────────────────────────────────────
export type AppUser = {
  uid: string;
  email: string;
  displayName: string | null;
  photoURL: string | null;
};

export type HouseholdInvite = {
  email: string;
  invitedBy: string; // uid
  invitedAt: string; // ISO date string
};

export type Household = {
  id: string;
  name: string;
  members: string[]; // uid[]
  invites: HouseholdInvite[];
};
