# Client Release Plan

record_type: client_release
client_release_id: 20261127-MEALPLANNER-001
app: meal-planner-app
status: delivered
source_commit: 4ae4cb278f68a9e1c8e008d39d0c20e8fe12f1bf
distribution_status: published
release_gate: user_approved
server_change_notice: coop-api 20261118-COOPAPI-008（2026-11-27 production反映済み）、meal-api 20261126-MEALAPI-001（第1段階、2026-11-27 公開済み）

## 配信対象

1. COOPメールの取り込み失敗をアプリに表示する（`367447a`）
   - 🔄 の取得失敗（サーバーが502・`error_kind` を返す）を「メール取得に失敗しました: 」に続けて理由で表示する。
   - 定期取込の直近の結果（`GET /api/coop/ingredients` の `fetch_status`）が失敗なら、COOPタブ上部に警告を出す。
   - 古いサーバー（`fetch_status` 無し・502を返さない）でも従来どおり動く。
2. 外部連携（Museなど）の画面（`c8370e9`・`4ae4cb2`）
   - 設定タブに「外部連携（Museなど）」: トークンの発行（本体は1回だけ表示・コピー）、家族全員の発行済み一覧、取り消し、拒否の通知の受け取り。
   - 第1段階（参照のみ）。サーバーの `features.writes` が false の間は「書き込みを許可」のスイッチを出さない。
   - 拒否の通知（プッシュ）: `expo-notifications`。ログイン中に端末を登録し、ログアウトで外す。通知を押すと設定タブを開く。
   - 接続先は EAS の `preview` 環境の `EXPO_PUBLIC_MEAL_API_URL`（2026-11-27 登録済み）。

## ネイティブ変更とOTA

- 前回の配信source `3559929` から、`package.json`（`expo-notifications`・`expo-clipboard`・`expo-constants`）、`package-lock.json`、`app.config.js`（`expo-notifications` plugin、`android.googleServicesFile`）に差分がある（ネイティブ変更）。`eas.json` は不変。
- runtime は `sdkVersion` 方式（`exposdk:58.0.0`）のため、このOTAは古いAPKにも届く。`src/notifications/push.ts`・`src/screens/ExternalApiPanel.tsx` は、ネイティブの部品（`ExpoPushTokenManager`・`ExpoNotificationPermissionsModule`・`ExpoClipboard`）があるのを確かめてから `require` する。古いAPKでは、外部連携の画面は使えるが、通知とコピーの代わりに「アプリの更新が必要です」と表示する（`docs/RELEASE_AND_DEPLOY.md` 2.3）。
- 通知の部品入りのAPK: EAS Build `bafccb8c`（`c8370e9` からビルド、`android-internal`）。Androidは入れ直すと拒否の通知を受け取れる。入れ直さなくても、その他の機能は使える。
- iOS は Expo Go（`default` channel）。

## 配布経路

- 実施主体: Claude（アプリ側チャット）。
- 方式: EAS Update（OTA）。`--environment preview`。channel: `android-internal` と `default`。runtime `exposdk:58.0.0`。
- 手順: `main` を `feature/external-api`（`4ae4cb2`）へ fast-forward し、本記録をcommitしてpush。HEADとremote mainの一致、source以降の差分が `ops/` だけであることを確かめてから、両channelへ配信する。

## サーバーとの前後関係

- coop-api 通知008: 2026-11-27 production反映済み。VPS管理側が手動取込・公開API・ファイル権限を確認。次の定期取込の確認結果は別途連絡（VPS管理側は、定期取込の確認を待たずに配信してよいと了承）。
- meal-api 第1段階: 2026-11-27 公開。利用者アカウントで、参照200・COOP 503・書き込み403・トークン管理API 403 を確認済み。

## 配信前確認

- `git status`: clean（本記録を除く）。`npx tsc --noEmit`: 終了コード0。`npx expo export --platform android`: 成功。
- 開発版（Expo Go、本番の meal-api に接続）で、外部連携の画面の表示・トークンの発行・一覧・取り消しを確認済み（2026-11-27）。

## 直前の安定版・rollback

- `default`: `4e5cc092-1a42-4019-a632-91a942159038`。`android-internal`: `2ec18525-fec0-4fe1-99f2-42229e606270`（ともに 20261028-MEALPLANNER-001）。
- rollback: 上の update group を同じ channel へ `eas update:republish`。端末が切り替わるのは次回起動以降。meal-api に登録された端末・トークンは、アプリのrollbackでは消えない（必要ならサーバー側で取り消す）。

## 端末確認（配信後）

1. COOPタブ: 普段どおり一覧が出ること。🔄 で「メール取得を完了しました」または「新しい注文データが見つかりませんでした」。
2. 設定タブの「外部連携（Museなど）」: 配信版で画面が出ること（「準備中」ではない）、書き込みの許可のスイッチが出ないこと。
3. Android（新しいAPK）: 「この端末で通知を受け取る」→ 許可 → 読むだけのトークンを発行 → そのトークンで書き込みを試す（403）→ 端末に拒否の通知が届く → 確認後にトークンを取り消す。
4. 古いAPKのAndroid: アプリが落ちないこと、外部連携の画面で「アプリの更新が必要です」が出ること（任意）。
5. iOS（Expo Go）: 外部連携の画面が出ること。通知が届くかは確認項目（Expo Go の制限がある場合は記録する）。

## 承認

- app owner: 2026-11-27 承認（「良いです」）

## 配信後の記録

配信日: 2026-11-27 JST。実施主体: Claude。配信時の working tree は clean、HEAD `01805ef`（本記録の計画commit）は実remote mainと一致し、source `4ae4cb2` 以降の差分は `ops/` のみ。`--environment preview`、`--non-interactive`、どちらも exit 0。

| channel | update group ID | Android update ID | iOS update ID | runtime |
|---|---|---|---|---|
| android-internal | `50bd1065-74ba-4fa9-a017-500cf1a3e0a3` | `01a21b4d-91dd-74ed-83a4-33850f658ed1` | `01a21b4d-91dd-7beb-baae-2ab139b0dea9` | `exposdk:58.0.0` |
| default | `70f1f985-557b-46d1-863c-99fc2ef35e42` | `01a21b4e-8d5a-7b7c-86c3-23f504f964be` | `01a21b4e-8d5a-7492-b118-d0d38c2c5136` | `exposdk:58.0.0` |

- 端末確認（2026-11-27、app owner）:
  1. COOPタブ: OK。一覧表示（お届け予定日 11/25）、🔄 で「メール取得を完了しました」、警告なし（`fetch_status` は成功）。
  2. 外部連携の画面: OK。配信版で表示、書き込みの許可のスイッチは出ない。読むだけのトークンで参照200・COOP 503・書き込み403・トークン管理API 403。
  3. Android（新しいAPK `bafccb8c`）: OK。初回は端末が通知の受け取り先に未登録（「この端末で通知を受け取る」未操作。発行時の自動登録は通知の許可が未決定のときだけ）で届かなかった。登録後、新しいトークンで拒否を起こし、拒否の通知が届いた。通知を押すと設定タブが開いた。確認用のトークンは取り消し済み。
  4. 古いAPK: 未確認（任意の項目）。古いAPKの端末が残っていれば、落ちずに「アプリの更新が必要です」が出ることを確かめる。
  5. iOS（Expo Go）: OK。外部連携の画面が出る。iOS での通知の到達は未確認。
