# Client Release Plan

record_type: client_release
client_release_id: 20261225-MEALPLANNER-002
app: meal-planner-app
status: planned
source_commit: 5bec658
distribution_status: not_published
release_gate: user_approved
server_change_notice: なし（クライアントのみ。サーバー・API・Firestore のルールの変更はない）

## 配信対象

2026-12-25 の調査で見つけた不具合の修正（`5bec658`）。

- 料理の取り違え: 開いている料理を、並び順ではなく料理そのもので指す。すでに外されていた料理のレシピを保存したときは、レシピだけ保存して知らせる。
- 日付またぎ: アプリに戻ったとき・0時を過ぎたときに、献立・給食・AIの献立提案の読み込む期間を取り直す。
- Android の「戻る」: 開いている画面を閉じる・前の画面や献立タブへ戻る。
- レシピの入力フォーム（2種類）: 入力があれば、確認してから閉じる。

## ネイティブ変更とOTA

- 前回の配信 `20261225-MEALPLANNER-001`（source `800b88f`）から、`package.json`・`package-lock.json`・`app.config.js`・`eas.json` に差分なし。ネイティブ変更なし。

## 配布経路

- 実施主体: Claude（アプリ側チャット）。
- 方式: EAS Update（OTA）。`--environment preview`。channel: `android-internal` と `default`。runtime `exposdk:58.0.0`。
- 手順: 本記録をcommitしてpush。`android-internal` へ `eas update` で配信し、同じ update group を `eas update:republish` で `default` へ複製する（中身を同じにし、通信を減らすため）。

## 配信前確認

- `npx tsc --noEmit`: 終了コード0。`npx expo export --platform android`: 成功。
- アプリ全体（`App.tsx`）を PC 上で動かし、Firestore エミュレータにつないだ試験、3種類: 成功（他の端末の変更と料理の取り違え、日付またぎ、「戻る」と破棄の確認）。前回の圏外の試験6件も成功。
- 未確認: 実機での「戻る」。AIの献立提案・COOPの提案結果・入れ替え中・移動先選択での「戻る」。給食とAIの献立提案の日付またぎ。

## 直前の安定版・rollback

- `android-internal`: `ddab180a-9dac-4b71-9625-489f9cef5445`。`default`: `59f32c19-f8ee-478b-83a2-b8447a9c566d`（ともに 20261225-MEALPLANNER-001、実機確認済み）。
- rollback: 上の update group を同じ channel へ `eas update:republish`。データ形式は変えていないため、データの戻しは不要。

## 端末確認（配信後、Android）

1. 料理の画面を「戻る」で閉じる。
2. 過去の献立から「戻る」で献立に戻る。
3. 料理の長押しで出る移動先の一覧を「戻る」で閉じる。
4. 日にちの長押しの入れ替えを「戻る」でやめる。
5. 献立の手入力で入力して「戻る」→ 確認が出て、続ける・破棄するが効く。
6. レシピタブの編集でも同じ確認が出る。
7. 献立以外のタブで「戻る」→ 献立タブ、もう一度でアプリから抜ける。
8. 閉じずに翌日開くと、日付が新しくなり、14日先まで献立が見える。

## 承認

- app owner: 2026-12-25 承認（「良いです」）
