# Client Release Plan

record_type: client_release
client_release_id: 20261127-MEALPLANNER-002
app: meal-planner-app
status: delivered
source_commit: 8cc49372c39c98f2fb405e075cd95582bfb8a1b9
distribution_status: published
release_gate: user_approved
server_change_notice: なし（クライアントのみ。サーバー・APIの変更はない。meal-api 第2段階（書き込みの有効化）の前提1）

## 配信対象

献立は操作で、レシピは変わった項目だけで保存する（`8cc4937`）。外部連携（Muse など）が同じデータを書いても、アプリの保存で消さないため。

- 献立: 1日分の配列で上書きせず、操作（add・remove・replace・move・swapDays、`src/utils/menuOps.ts`）を transaction の中でサーバーの最新の一覧に当てて書く。保存中に届いた更新には、未保存の操作を当て直して表示する。
- オフラインで transaction が使えないとき（`unavailable`）だけ、従来どおり手元の1日分で上書きする（電波が戻ったら送られる）。
- レシピ: 変わった項目だけを `updateDoc` で書く（消した項目は `deleteField`）。新規だけ `setDoc`。カテゴリを消したときのレシピの更新は `categoryIds` だけ。
- COOPの献立追加は、レシピの登録と献立への追加を1回で保存する。
- 画面の見た目・操作は変えない。Firestore のデータ形式も変えない。

## ネイティブ変更とOTA

- 前回の配信 `20261127-MEALPLANNER-001`（source `4ae4cb2`）から、`package.json`・`package-lock.json`・`app.config.js`・`eas.json` に差分なし。ネイティブ変更なし。

## 配布経路

- 実施主体: Claude（アプリ側チャット）。
- 方式: EAS Update（OTA）。`--environment preview`。channel: `android-internal` と `default`。runtime `exposdk:58.0.0`。
- 手順: `main` を `feature/phase2-safe-writes`（`8cc4937`）へ fast-forward し、本記録をcommitしてpush。HEADとremote mainの一致、source以降の差分が `ops/` だけであることを確かめてから、両channelへ配信する。

## 配信前確認

- `npx tsc --noEmit`: 終了コード0。`npx expo export --platform android`: 成功。
- `applyMenuOps`・`recipeChanges` の確認（一時スクリプト、16件）: 成功。Muse の追加と同じ日の追加・削除・差し替え・移動で Muse の料理が残る、対象が消えていれば何もしない、当て直しで結果が変わらない、IDの無い古い料理、レシピの変わった項目だけ。
- 開発版（Expo Go、本番データ・使っていない日付）で app owner が確認（2026-11-27）: 追加・編集・外す、移動・入れ替え、COOP・AIからの追加、レシピの一部だけの変更、スマホ2台での同時編集（両方の変更が残る）、機内モードでの追加（電波が戻ると保存）。すべてOK。

## 直前の安定版・rollback

- `android-internal`: `50bd1065-74ba-4fa9-a017-500cf1a3e0a3`。`default`: `70f1f985-557b-46d1-863c-99fc2ef35e42`（ともに 20261127-MEALPLANNER-001）。
- rollback: 上の update group を同じ channel へ `eas update:republish`。データ形式は変えていないため、データの戻しは不要。

## 端末確認（配信後）

1. 献立タブで1品追加・外す（使っていない日付で）。アプリを開き直しても反映されていること。
2. レシピを1か所直して保存し、ほかの項目が変わらないこと。

## 承認

- app owner: 2026-11-27 承認（「良いです」）

## 配信後の記録

配信日: 2026-11-27 JST。実施主体: Claude。配信時の working tree は clean、HEAD `42ed97c`（本記録の計画commit）は実remote mainと一致し、source `8cc4937` 以降の差分は `ops/` のみ。`--environment preview`、`--non-interactive`、どちらも exit 0。

| channel | update group ID | Android update ID | iOS update ID | runtime |
|---|---|---|---|---|
| android-internal | `156075e7-209e-4770-a777-c520f1d6bd84` | `01a21b73-16fd-75e7-b811-b1281596e562` | `01a21b73-16fd-785f-9da2-39a71efbdf1f` | `exposdk:58.0.0` |
| default | `18a4fcc5-08af-45d0-b710-bb6031dd165c` | `01a21b73-c141-76a4-8358-9f9f762282c3` | `01a21b73-c141-7e7a-92fc-d1902dc7dacd` | `exposdk:58.0.0` |

- 端末確認（2026-11-27、app owner）: 1・2 ともOK（1品の追加・外すが開き直しても反映、レシピの1か所の変更でほかの項目は変わらない）。
