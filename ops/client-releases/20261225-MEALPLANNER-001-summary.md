# Client Release Plan

record_type: client_release
client_release_id: 20261225-MEALPLANNER-001
app: meal-planner-app
status: delivered
source_commit: 800b88f
distribution_status: published
release_gate: user_approved
server_change_notice: なし（クライアントのみ。サーバー・API・Firestore のルールの変更はない）

## 配信対象

圏外での不具合の修正（`800b88f`）。

- 圏外での起動: 所属グループ（ID・名前・メンバー）を端末に覚え、圏外でも端末に覚えた献立・レシピ・分類・給食で開く。覚えが無ければエラー画面に「再試行」を出す。
- 圏外で届く空の結果で、端末に覚えた内容を消さない。
- 保存の停止: ログインの期限切れや、30秒で終わらない送信を圏外として扱い、帯を出して自動で送り直す。
- 過去の献立: 必ずサーバーから読む。圏外では「読み込めませんでした」と「再試行」を出す。
- 送れていない献立の変更があるときは、ログアウトの前に確認する。
- グループの移動後、移動先を監視し直す。

## ネイティブ変更とOTA

- 前回の配信 `20261209-MEALPLANNER-001`（source `d68f31e`）から、`package.json`・`package-lock.json`・`eas.json` に差分なし。`app.config.js` はアイコンの設定だけが変わった（`4ebb7fd`）。アイコンはOTAでは変わらず、JSの動作に影響しない。ネイティブの部品の追加・削除はない。

## 配布経路

- 実施主体: Claude（アプリ側チャット）。
- 方式: EAS Update（OTA）。`--environment preview`。channel: `android-internal` と `default`。runtime `exposdk:58.0.0`。
- 手順: 本記録をcommitしてpush。HEADとremote mainの一致、source以降の差分が `ops/` だけであることを確かめてから、両channelへ配信する。

## 配信前確認

- `npx tsc --noEmit`: 終了コード0。`npx expo export --platform android`: 成功。
- 実際のフック（useHousehold・useFirestore）を Firestore エミュレータにつなぎ、通信を切断・復帰させる試験、6件: 成功（圏外の起動と復帰、覚えが無いときの再試行、期限切れ＋圏外の保存、止まった送信の送り直し、過去の献立、グループの移動・未所属）。
- 未確認: 実機での動作、画面の見た目、圏外での給食の表示。

## 直前の安定版・rollback

- `android-internal`: `5b6b2a48-7410-483a-b51c-d69c0ba588dd`。`default`: `3e680a80-182d-4e40-8509-f05a4c12fab3`（ともに 20261209-MEALPLANNER-001）。
- rollback: 上の update group を同じ channel へ `eas update:republish`。Firestore のデータ形式は変えていないため、データの戻しは不要。

## 端末確認（配信後）

1. 電波のある所で、アプリを完全に閉じて開く操作を2回する（2回目で新しい版が起動し、グループ情報を覚える）。
2. 機内モード（Wi-Fiもオフ）で開き直し、献立・レシピ・給食が見える。
3. 「過去の献立」で「読み込めませんでした」と「再試行」が出る。
4. 使っていない日に料理を足すと、しばらくして帯が出る。
5. 帯が出たまま「ログアウト」を押すと確認が出る（「やめる」を選ぶ）。
6. 機内モードを解除すると帯が消え、料理が残る。最後に、足した料理を消す。

## 承認

- app owner: 2026-12-25 承認（「良いです」）

## 配信後の記録

配信日: 2026-12-25 JST。実施主体: Claude。配信時の working tree は clean、HEAD `22e08d7`（本記録の計画commit）は実remote mainと一致し、source `800b88f` 以降の差分は `ops/` のみ。

| channel | update group ID | Android update ID | iOS update ID | runtime |
|---|---|---|---|---|
| android-internal | `ddab180a-9dac-4b71-9625-489f9cef5445` | `01a2abfa-bda1-7ac9-a50f-e3f09236bc77` | `01a2abfa-bda1-76f9-a9d5-ccccfda37aaa` | `exposdk:58.0.0` |
| default | `59f32c19-f8ee-478b-83a2-b8447a9c566d` | `01a2abfd-0377-7abe-bad3-d1346827aa51` | `01a2abfd-0377-793c-86c2-43804b87cb69` | `exposdk:58.0.0` |

- `default` は、`eas update` が Expo への接続の切断（ECONNRESET）で3回失敗したため、配信済みの android-internal の update group を `eas update:republish --destination-channel default` で複製した。中身は同じ。両channelとも、この配信が最新になっていることを `eas channel:view` で確かめた。
- 端末確認（2026-12-25、app owner、実機1台）: OK。上の6項目を確認し、問題なし。
