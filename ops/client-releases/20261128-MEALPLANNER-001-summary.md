# Client Release Plan

record_type: client_release
client_release_id: 20261128-MEALPLANNER-001
app: meal-planner-app
status: delivered
source_commit: 20530d0
distribution_status: published
release_gate: user_approved
server_change_notice: meal-api 20261127-MEALAPI-003（第4版 技術受理。本配信と全端末の確認は、その本番反映の前提「反映の順序」の 2・3。本配信だけではサーバーは変わらない）

## 配信対象

1. **圏外のときも献立を丸ごと上書きしない**（`648c5a1`・`6e2420d`、ブランチ `fix/offline-menu-queue`）
   - 保存（献立の操作＋一緒に保存するレシピ）を端末に覚え（AsyncStorage。アプリを閉じても残る）、古い順に1つずつ、電波が戻ったらサーバーの最新の一覧に当てて transaction で送る。
   - 保存ごとに印（`households/{世帯}/appliedSaves/{key}`）を同じ transaction で書き、送り直しのときに印があれば何もしない（IDの無い同じ名前の料理を、送り直しで別の1品まで外さない）。印は端末の一覧を書き終えてから消す。
   - 2日分の入れ替えは料理ごとの移動にする。
   - 電波が無くて保存を待っている間は、画面に黄色の帯「まだ保存されていません」を出す。
2. **外部連携の画面に「COOPの注文を見せる」スイッチ**（`cc946c7`、ブランチ `feature/phase2-allow-coop`）
   - トークンごとの `allowCoop`。meal-api で COOP を有効にするまで（通知003の本番反映まで）は出ない。

Firestore のルールは変えない（`appliedSaves` は世帯のメンバーが書ける既存の範囲）。

## ネイティブ変更とOTA

- 前回の配信 `20261127-MEALPLANNER-002`（source `8cc4937`）から、`package.json`・`package-lock.json`・`app.config.js`・`eas.json` に差分なし。ネイティブ変更なし。

## 配布経路

- 実施主体: Claude（アプリ側チャット）。
- 方式: EAS Update（OTA）。`--environment preview`。channel: `android-internal` と `default`。runtime `exposdk:58.0.0`。
- 手順: `main` に `fix/offline-menu-queue`（fast-forward）と `feature/phase2-allow-coop`（merge commit `20530d0`）をまとめ、本記録をcommitしてpush。HEADとremote mainの一致、source以降の差分が `ops/` だけであることを確かめてから、両channelへ配信する。

## 配信前確認

- `npx tsc --noEmit`: 終了コード0。`npx expo export --platform android`: 成功。
- 保存の操作・未保存の一覧の確認（一時スクリプト）: 成功。
- Firestore エミュレータで実際の保存の transaction を動かす確認: 成功。同じ名前の味噌汁2品の片方を外す保存を送り直しても、残りの1品を外さない。Muse の変更は残る。足す料理は1回だけ。印が無いと残りの1品まで外れることも確認。

## 直前の安定版・rollback

- `android-internal`: `156075e7-209e-4770-a777-c520f1d6bd84`。`default`: `18a4fcc5-08af-45d0-b710-bb6031dd165c`（ともに 20261127-MEALPLANNER-002）。
- rollback: 上の update group を同じ channel へ `eas update:republish`。**meal-api の書き込み（通知003）が本番で有効になった後は、先に `MEAL_API_WRITES_ENABLED=false` で書き込みを止めてから戻す**（通知003「反映の順序」）。
- 端末に覚えた未保存の一覧は、古い版では読まれない（電波の無い間の保存が送られずに残る）。戻す前に、各端末で帯が出ていない（未保存が無い）ことを確かめる。

## 端末確認（配信後・家族の全端末）

端末ごとに記録する（通知003「反映の順序」の 3）。

1. アプリを2回起動し直して、更新を当てる。
2. 機内モードにして、献立に1品足す（使っていない日付で）。黄色の帯「まだ保存されていません」が出る。
3. 機内モードを解除して、帯が消え、足した1品が残っている。
4. テストで足した1品を外す。

## 承認

- app owner: 2026-11-28 承認（「良いです」）

## 配信後の記録

配信日: 2026-11-28 JST。実施主体: Claude。配信時の working tree は clean、HEAD `948a345`（本記録の計画commit）は実remote mainと一致し、source `20530d0` 以降の差分は `ops/` のみ。`--environment preview`、`--non-interactive`、どちらも exit 0。

| channel | update group ID | Android update ID | iOS update ID | runtime |
|---|---|---|---|---|
| android-internal | `25dfcab0-193a-4d7a-a4a0-78d4b0d6f542` | `01a21f74-c6dd-74da-9979-fc8f1b96e9fe` | `01a21f74-c6dd-7738-92b8-c423f6ac8a2a` | `exposdk:58.0.0` |
| default | `ce7002d4-a92b-445b-911b-6546b4fd7a89` | `01a21f76-757a-7f15-9552-8c2f69afa160` | `01a21f76-757a-7377-801f-3d2f3e3e4577` | `exposdk:58.0.0` |

### 端末ごとの確認（家族の全端末）

| 端末（持ち主・機種。個人を特定する情報は書かない） | 1 更新 | 2 帯が出る | 3 解除後に残る | 4 外した | 確認日 |
|---|---|---|---|---|---|
| 端末A | OK | OK | OK | OK | 2026-11-28 |
| ほかの端末 | 未確認（app owner の判断で確認を終了） | | | | |

- 端末A: 機内モードで1品足すと黄色の帯が出て、解除後に帯が消え、足した1品が残った（app owner のスクリーンショットで確認）。テストの1品は外した。
- ほかの端末は、app owner の判断（2026-11-28「全端末でテストできないので、これで終わりにさせてください」）で確認を終えた。各端末はアプリを2回ほど開けば新しい版になる。古い版のままの端末は、電波が無いときの保存だけその日の献立を丸ごと上書きし得る（電波があるときは料理ごとに保存）。
- 通知 20261127-MEALAPI-003「反映の順序」の 3（すべての端末の確認）は**1台のみ**。本番反映の承認を求めるとき、VPS 管理側にこのことと app owner の了承を伝える。
