# Client Release Plan

record_type: client_release
client_release_id: 20261209-MEALPLANNER-001
app: meal-planner-app
status: delivered
source_commit: d68f31e
distribution_status: published
release_gate: user_approved
server_change_notice: なし（クライアントのみ。サーバー・API・Firestore のルールの変更はない）

## 配信対象

過去の献立を、給食タブと同じく月ごとにスクロールで見られるようにする（`d68f31e`、家族の要望）。

- 献立タブの「アーカイブ（過去7日間）」を「📅 過去の献立」ボタンに変える。押すと、月のチップ（いちばん古い献立の月〜今月）と、その月の料理の記録がある日の一覧（新しい順）の画面になる。「← 戻る」で戻る。
- 月ごとに、選んだときだけ Firestore から読む（`getDocs`。読むだけ）。常に同期する範囲（過去7日〜14日先）は変えない。
- 料理をタップすると、レシピがあれば見るだけで開く（「献立に追加」でこれからの日に足せる）。過去の献立は変えない。過去7日の料理も、これまでの「献立から外す」はできなくなる（見るだけ）。

## ネイティブ変更とOTA

- 前回の配信 `20261128-MEALPLANNER-001`（source `20530d0`）から、`package.json`・`package-lock.json`・`app.config.js`・`eas.json` に差分なし。ネイティブ変更なし。

## 配布経路

- 実施主体: Claude（アプリ側チャット）。
- 方式: EAS Update（OTA）。`--environment preview`。channel: `android-internal` と `default`。runtime `exposdk:58.0.0`。
- 手順: `main` を `feature/past-menus`（`d68f31e`）へ fast-forward し、本記録をcommitしてpush。HEADとremote mainの一致、source以降の差分が `ops/` だけであることを確かめてから、両channelへ配信する。

## 配信前確認

- `npx tsc --noEmit`: 終了コード0。`npx expo export --platform android`: 成功。
- 月の並び・月末日の確認（一時スクリプト、5件）: 成功（年をまたぐ、1か月だけ、2月、12月、うるう年）。
- 開発版での画面の確認: 未報告。app owner が配信を承認（下記）。

## 直前の安定版・rollback

- `android-internal`: `25dfcab0-193a-4d7a-a4a0-78d4b0d6f542`。`default`: `ce7002d4-a92b-445b-911b-6546b4fd7a89`（ともに 20261128-MEALPLANNER-001）。
- rollback: 上の update group を同じ channel へ `eas update:republish`。データ形式・書き込みは変えていないため、データの戻しは不要。前回の配信の「圏外の保存」はそのまま含む版なので、書き込みを止める必要はない。

## 端末確認（配信後）

1. 献立タブの「📅 過去の献立」で、今月の記録が新しい日から並ぶ。
2. 前の月に切り替えると、その月の記録が出る（記録の無い月は「この月の記録はありません」）。
3. レシピのある料理をタップすると、レシピが開く。
4. 「← 戻る」で元の画面に戻る。

## 承認

- app owner: 2026-12-09 承認（「許可します。進めてください」）

## 配信後の記録

配信日: 2026-12-09 JST。実施主体: Claude。配信時の working tree は clean、HEAD `0cb7a56`（本記録の計画commit）は実remote mainと一致し、source `d68f31e` 以降の差分は `ops/` のみ。`--environment preview`、`--non-interactive`、どちらも exit 0。

| channel | update group ID | Android update ID | iOS update ID | runtime |
|---|---|---|---|---|
| android-internal | `5b6b2a48-7410-483a-b51c-d69c0ba588dd` | `01a2598c-df50-7600-9611-540beee5d9c6` | `01a2598c-df50-7ab6-88bf-74ca91b3bd72` | `exposdk:58.0.0` |
| default | `3e680a80-182d-4e40-8509-f05a4c12fab3` | `01a2598d-d838-7325-9fe0-86ebd0dcb0b5` | `01a2598d-d838-7f37-9d82-f90873fd78ad` | `exposdk:58.0.0` |

- 端末確認（2026-12-09、app owner）: OK。「📅 過去の献立」で月を選んでスクロールして見られることを確認した。
