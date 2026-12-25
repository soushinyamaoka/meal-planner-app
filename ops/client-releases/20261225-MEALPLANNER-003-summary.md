# Client Release Plan

record_type: client_release
client_release_id: 20261225-MEALPLANNER-003
app: meal-planner-app
status: delivered
source_commit: 0fd635d
distribution_status: published
release_gate: user_approved
server_change_notice: なし（クライアントのみ。サーバー・API・Firestore のルールの変更はない）

## 配信対象

2026-12-25 の調査で挙げた改善のうち3件（`0fd635d`）。

- 圏外でのレシピ編集: レシピとカテゴリの追加・編集・削除も、献立と同じ未保存の一覧に入れて送る。圏外でアプリを閉じても消えない。
- 入力中のタブ切替: レシピの入力中に別のタブを押したとき・通知から設定を開くときは、破棄してよいか確認する。
- 同時編集: 編集フォーム（2種類）は、自分が変えた項目だけを最新のレシピに当てて保存する。同じ項目がぶつかったら確認する。

## ネイティブ変更とOTA

- 前回の配信 `20261225-MEALPLANNER-002`（source `5bec658`）から、`package.json`・`package-lock.json`・`app.config.js`・`eas.json` に差分なし。ネイティブ変更なし。

## 配布経路

- 実施主体: Claude（アプリ側チャット）。
- 方式: EAS Update（OTA）。`--environment preview`。channel: `android-internal` と `default`。runtime `exposdk:58.0.0`。
- 手順: 本記録をcommitしてpush。`android-internal` へ `eas update` で配信し、同じ update group を `eas update:republish` で `default` へ複製する。

## 配信前確認

- `npx tsc --noEmit`: 終了コード0。`npx expo export --platform android`: 成功。
- アプリ全体（`App.tsx`）を PC 上で動かし、Firestore エミュレータにつないだ試験: 成功（圏外での追加・編集・削除とカテゴリの変更→閉じて開き直す→電波が戻る、タブ切替の確認、同時編集）。以前の試験9件も成功。
- 未確認: 実機での動作。COOPタブからのレシピ保存（保存の仕組みは同じ）。

## 直前の安定版・rollback

- `android-internal`: `87d49675-1916-41a8-a71c-1abbec512913`。`default`: `ec96c1c1-cb59-4eec-9103-2c81215d1026`（ともに 20261225-MEALPLANNER-002。実機確認は1〜7 OK、8の翌日の日付またぎは未確認）。
- rollback: 上の update group を同じ channel へ `eas update:republish`。
- 注意: 002 は、端末に残った未送信のカテゴリの変更・レシピの削除を送れない（その分は失われる）。戻す前に、保存待ちの端末を電波のある場所で開いて送り終える。サーバーのデータの形は変えていない。

## 端末確認（配信後、Android）

1. 機内モードでレシピを編集し、アプリを完全に閉じて開き直しても残っている。
2. 機内モードを切ると黄色い帯が消え、もう1台にも編集が届く。
3. レシピの入力中に別のタブを押すと、確認が出る。
4. 2台で同じレシピの別々の項目を編集すると、両方の変更が残る。

## 承認

- app owner: 2026-12-25 承認（「良いです」）

## 配信後の記録

配信日: 2026-12-25 JST。実施主体: Claude。配信時の HEAD `e206e3c`（本記録の計画commit）は実remote mainと一致し、source `0fd635d` 以降の差分は `ops/` のみ。working tree には 002 の配信記録への追記（`ops/` のみ、未コミット）があった。どちらも exit 0。両channelとも、この配信が最新になっていることを `eas channel:view` で確かめた。

| channel | update group ID | Android update ID | iOS update ID | runtime |
|---|---|---|---|---|
| android-internal | `773790e2-27c1-43c7-a667-81b6a59f3187` | `01a2aca0-d2cc-75dc-8cc8-3bf08578c066` | `01a2aca0-d2cc-7fe1-a556-6808d79a1fff` | `exposdk:58.0.0` |
| default | `ad001f42-95b6-485d-bfa6-171ab9f941f1` | `01a2aca0-f545-7744-9efb-6b754d54f477` | `01a2aca0-f545-7809-889c-53dd6deeef09` | `exposdk:58.0.0` |

- 端末確認: 未実施。
