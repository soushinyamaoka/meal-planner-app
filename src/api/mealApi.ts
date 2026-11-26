// 外部連携API（meal-api）の呼び出し。アプリからはFirebaseのログインで呼ぶ（トークンの管理・通知の端末）
// 仕様は api/meal-api/API_SPEC.md
import { auth } from "../config/firebaseConfig";

const BASE_URL = (process.env.EXPO_PUBLIC_MEAL_API_URL ?? "").trim().replace(/\/+$/, "");
const TIMEOUT_MS = 15000;

/** 接続先が設定されているか（未設定のあいだは画面に「準備中」と出す） */
export function isMealApiConfigured(): boolean {
  return BASE_URL !== "";
}

export class MealApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type ApiToken = {
  id: string;
  name: string;
  tokenPrefix: string;
  allowWrite: boolean;
  lastUsedAt: string | null;
  createdAt: string | null;
  owner: { id: string; name: string };
  isMine: boolean;
};

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!BASE_URL) throw new MealApiError(0, "外部連携のサーバーはまだ準備中です");
  const user = auth.currentUser;
  if (!user) throw new MealApiError(401, "ログインし直してください");
  const idToken = await user.getIdToken();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(BASE_URL + path, {
      method,
      headers: {
        Authorization: `Bearer ${idToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new MealApiError(0, "サーバーにつながりませんでした。通信環境を確かめてください");
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 204) return undefined as T;
  let data: unknown = null;
  try { data = await res.json(); } catch { /* 本文なし */ }
  if (!res.ok) {
    const message = (data as { message?: unknown } | null)?.message;
    throw new MealApiError(res.status, typeof message === "string" ? message : `エラーが発生しました（${res.status}）`);
  }
  return data as T;
}

/** サーバーで使える機能（段階導入。第1段階は書き込み・COOPとも false） */
export type MealApiFeatures = { writes: boolean; coop: boolean };

export async function listApiTokens(): Promise<{ tokens: ApiToken[]; features: MealApiFeatures }> {
  const data = await call<{ tokens: ApiToken[]; features?: MealApiFeatures }>("GET", "/api/api-tokens");
  // features が無い（古いサーバー）ときは、使えないものとして扱う
  return { tokens: data.tokens, features: data.features ?? { writes: false, coop: false } };
}

/** 発行。戻り値の token（本体）はこの1回しか受け取れない */
export function createApiToken(name: string, allowWrite: boolean): Promise<{ token: string; apiToken: ApiToken }> {
  return call("POST", "/api/api-tokens", { name, allowWrite });
}

export async function updateApiToken(id: string, allowWrite: boolean): Promise<ApiToken> {
  const data = await call<{ apiToken: ApiToken }>("PATCH", `/api/api-tokens/${encodeURIComponent(id)}`, { allowWrite });
  return data.apiToken;
}

export function revokeApiToken(id: string): Promise<void> {
  return call("DELETE", `/api/api-tokens/${encodeURIComponent(id)}`);
}

export function registerPushDevice(expoPushToken: string, platform: "ios" | "android"): Promise<void> {
  return call("POST", "/api/push-devices", { expoPushToken, platform });
}

export function unregisterPushDevice(expoPushToken: string): Promise<void> {
  return call("POST", "/api/push-devices/unregister", { expoPushToken });
}
