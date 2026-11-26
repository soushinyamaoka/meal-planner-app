// 外部連携の拒否の通知（プッシュ通知）を受け取る端末の登録。
//
// 古いAPK（expo-notifications を入れる前にビルドしたもの）も同じOTAを受ける（runtimeVersion が sdkVersion 方式のため）。
// 古いAPKで expo-notifications を読み込むと、ネイティブの部品が無くて落ちる。
// そのため、部品があるのを確かめてから require する（import 文で読み込まない）。
import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isMealApiConfigured, registerPushDevice, unregisterPushDevice } from "../api/mealApi";

type NotificationsModule = typeof import("expo-notifications");

const REGISTERED_TOKEN_KEY = "mealApi.registeredPushToken";
const ANDROID_CHANNEL_ID = "default";

let cachedModule: NotificationsModule | null | undefined;

/** expo-notifications の部品が入ったアプリなら、そのモジュール。古いAPKなら null */
export function getNotifications(): NotificationsModule | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    const hasNative =
      requireOptionalNativeModule("ExpoPushTokenManager") != null &&
      requireOptionalNativeModule("ExpoNotificationPermissionsModule") != null;
    cachedModule = hasNative ? (require("expo-notifications") as NotificationsModule) : null;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

export function isPushSupported(): boolean {
  return getNotifications() !== null;
}

let handlerConfigured = false;

/** 起動時に1回。アプリを開いているときも通知を表示する */
export function configureNotificationHandler(): void {
  const N = getNotifications();
  if (!N || handlerConfigured) return;
  handlerConfigured = true;
  N.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

export type PushPermission = "granted" | "denied" | "undetermined" | "unsupported";

export async function getPushPermission(): Promise<PushPermission> {
  const N = getNotifications();
  if (!N) return "unsupported";
  try {
    const { status } = await N.getPermissionsAsync();
    return status as PushPermission;
  } catch {
    return "unsupported";
  }
}

async function fetchExpoPushToken(N: NotificationsModule): Promise<string> {
  if (Platform.OS === "android") {
    await N.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
      name: "お知らせ",
      importance: N.AndroidImportance.HIGH,
    });
  }
  const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
  const { data } = await N.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
  return data;
}

async function registerToken(token: string): Promise<void> {
  await registerPushDevice(token, Platform.OS === "ios" ? "ios" : "android");
  try { await AsyncStorage.setItem(REGISTERED_TOKEN_KEY, token); } catch { /* 記録できなくても登録は済んでいる */ }
}

/** 通知の許可を求めて、この端末を登録する。失敗時は利用者に見せる文言を返す */
export async function enablePush(): Promise<{ ok: true } | { ok: false; message: string }> {
  const N = getNotifications();
  if (!N) return { ok: false, message: "このアプリでは通知を受け取れません。アプリの更新（新しいAPKの入れ直し）が必要です" };
  if (!isMealApiConfigured()) return { ok: false, message: "外部連携のサーバーはまだ準備中です" };
  try {
    let { status } = await N.getPermissionsAsync();
    if (status !== "granted") {
      ({ status } = await N.requestPermissionsAsync());
    }
    if (status !== "granted") {
      return { ok: false, message: "通知が許可されていません。端末の設定から献立ノートの通知を許可してください" };
    }
    const token = await fetchExpoPushToken(N);
    await registerToken(token);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: "通知の登録に失敗しました: " + (e instanceof Error ? e.message : String(e)) };
  }
}

/** 起動時：すでに許可されている端末だけ、黙って登録し直す（許可を求めない） */
export async function syncPushRegistration(): Promise<void> {
  const N = getNotifications();
  if (!N || !isMealApiConfigured()) return;
  try {
    const { status } = await N.getPermissionsAsync();
    if (status !== "granted") return;
    await registerToken(await fetchExpoPushToken(N));
  } catch {
    /* 通信できないときなどは次の起動でやり直す */
  }
}

/** ログアウトの前：この端末の登録を外す。失敗してもログアウトは止めない */
export async function unregisterPush(): Promise<void> {
  let token: string | null = null;
  try { token = await AsyncStorage.getItem(REGISTERED_TOKEN_KEY); } catch { /* 読めなければ何もしない */ }
  if (!token) return;
  try {
    await Promise.race([
      unregisterPushDevice(token),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  } catch {
    /* サーバー側は別の人がこの端末でログインすると付け替わる */
  }
  try { await AsyncStorage.removeItem(REGISTERED_TOKEN_KEY); } catch { /* 無視 */ }
}

/** 通知を押したとき（起動中・起動直後とも）に呼ぶ。外部連携の通知なら onApiTokenAlert を呼ぶ。解除する関数を返す */
export function listenApiTokenAlertTap(onApiTokenAlert: () => void): () => void {
  const N = getNotifications();
  if (!N) return () => {};
  const isAlert = (data: unknown): boolean => (data as { type?: unknown } | null)?.type === "api_token_alert";
  try {
    const last = N.getLastNotificationResponse();
    if (last && isAlert(last.notification.request.content.data)) onApiTokenAlert();
  } catch { /* 無視 */ }
  const sub = N.addNotificationResponseReceivedListener((response) => {
    if (isAlert(response.notification.request.content.data)) onApiTokenAlert();
  });
  return () => sub.remove();
}
