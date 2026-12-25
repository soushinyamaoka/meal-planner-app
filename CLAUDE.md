# プロジェクト指示文

## 基本ルール

### 1. 実装前の確認プロセス

- 実装に入る前に、理解した仕様を箇条書きで整理して提示すること。
- 不明点や曖昧な点があれば、推測で進めず必ず質問すること。
- 仕様の確認が取れてから実装を開始すること。

### 2. 影響範囲の事前調査

- 機能の追加・変更を行う際は、実装前に影響を受ける既存の画面・コンポーネント・ロジックを洗い出し、リストとして提示すること。
- 横展開が必要な箇所がある場合は、対応漏れがないよう明示すること。
- 影響範囲の確認が取れてから実装を開始すること。
- **レシピ入力フォームは `RecipeFormFull`（レシピタブ）と `RecipeFormInline`（献立タブ手入力）の2種類ある。** UI・動作に関する変更は、特に指定がない限り両方に適用すること。実装前に「両方に適用してよいか」を確認すること。

### 3. UI/UX に関するルール

- UI の変更や新規作成を行う場合は、コードを書く前に画面構成とユーザーの操作フローを説明すること。
- 参考 UI やデザイン指示がある場合はそれに従い、ない場合はシンプルで直感的な操作を優先すること。

### 4. 段階的な進め方

- 大きな機能は一度に実装せず、以下のような段階に分けて進めること。
  1. データ構造・設計方針の提示 → 確認
  2. 主要ロジックの実装 → 確認
  3. UI の実装 → 確認
  4. 結合・仕上げ → 確認
- 各段階でユーザーの確認を取ってから次に進むこと。

### 5. その他

- 問題報告時は、まず原因を説明し、修正不要な場合はその旨を先に伝える。修正が必要な場合のみ対応方針を提示する。すぐに修正に飛びつかない。

## Firestore 書き込みルール

Firestoreは `undefined` 値を持つフィールドを拒否する（`setDoc() called with invalid data` エラーになる）。

### ルール

**1. オブジェクトリテラルに `undefined` を含めない**

```ts
// ❌ NG
{ name: "焼き魚", recipeId: undefined }

// ✅ OK：省略可能フィールドは条件分岐で含める
const item: MenuItem = hasRecipe
  ? { name: "焼き魚", recipeId: id }
  : { name: "焼き魚" };
```

**2. 省略可能フィールド（`url?`, `categoryIds?` 等）を含むオブジェクトは `stripUndefined` を通してから書き込む**

`src/utils/pendingSaves.ts` に `stripUndefined` ヘルパーを定義済み（レシピは `toRecipeWrite` の中で通している）。Firestoreへの `setDoc` / `updateDoc` 呼び出し前に必ず使用する。

```ts
// ✅ OK
setDoc(ref, stripUndefined(data));
```

**3. Firestoreへの書き込みが絡む実装をした場合、省略可能フィールドの扱いを必ずチェックする。**

**4. 献立・レシピを丸ごと上書きしない（外部連携の Muse など、アプリ以外も同じデータを書く）**

- 献立は `useFirestore` の `updateMenus(操作, レシピ?)` で保存する。操作（`src/utils/menuOps.ts` の `MenuOp`: add / remove / replace / move / swapDays）を、transaction の中でサーバーの最新の一覧に当てて書く。1日分の配列を作って `setDoc` で置き換える書き方はしない。圏外のときも上書きに切り替えない：保存は端末に覚えて（`src/utils/pendingSaves.ts`・`localCache.ts` の `writePendingSaves`。アプリを閉じても残る）古い順に送り、電波が戻ったら同じ操作をサーバーの最新の一覧に当てて送り直す。送り直しで二重にしないため、保存ごとに印（`households/{世帯}/appliedSaves/{key}`、`src/utils/menuSave.ts`）を同じ transaction で書き、印があれば何もしない（IDの無い同じ名前の料理を、送り直しで別の1品まで外さない）。印は端末の未保存の一覧から外したのを書き終えてから消す。あわせて、操作もなるべく2回当てて変わらない形にする（足す料理には必ず `id` を付ける、入れ替えは `expandSwapDays` で料理ごとの移動にする）。
- レシピ・カテゴリの変更（`setRecipes` / `setCategories` / `removeRecipe`）も、献立と同じ未保存の一覧に入れて送る（圏外でも、アプリを閉じても消えない）。直接 `setDoc` / `updateDoc` しない。レシピは変わった項目だけを書く（`src/utils/pendingSaves.ts` の `toRecipeWrite`。消した項目は `deleteField()`）。
- 編集フォームの保存は、開いたときの内容と比べて自分が変えた項目だけを最新のレシピに当てる（`src/utils/recipeEdit.ts` の `mergeRecipeEdit`）。相手も同じ項目を変えていたら `confirmOverwrite` で確認する。`RecipeFormFull`・`RecipeFormInline` の両方に適用済み。

---

## 技術スタック

- React Native / Expo (SDK 58)
- TypeScript
- Firebase Auth / Firestore（ログイン・世帯と献立・レシピ等の同期）
- AsyncStorage（Firestoreデータのローカルキャッシュと認証状態の保持。Firestoreが正本）
- expo-secure-store（COOP APIトークン・URL等の設定保持）

## プロジェクト構成

```
meal-planner-app/
├── App.tsx                      ← メインアプリ（認証分岐・タブ切替・モーダル制御）
├── index.ts                     ← エントリポイント (registerRootComponent)
├── src/
│   ├── tabs/                    ← 各タブ（MealsTab / NurseryMenuTab / RecipesTab[RecipeFormFull含む] / CoopTab）
│   ├── styles/appStyles.ts      ← App・各タブ共通のStyleSheet（s）
│   ├── types/index.ts           ← 共通型定義
│   ├── api/index.ts             ← レシピ検索・COOP API関数
│   ├── api/notices.ts           ← お知らせ取得と検証
│   ├── api/mealApi.ts           ← 外部連携API（meal-api）：トークンの管理・通知の端末（Firebaseのログインで呼ぶ）
│   ├── notifications/push.ts    ← 外部連携の拒否の通知（expo-notifications。古いAPK向けに部品の有無を確かめてから読み込む）
│   ├── config/coopConfig.ts     ← API設定の初期値とSecureStore
│   ├── config/firebaseConfig.ts ← Firebase初期化
│   ├── hooks/                    ← 認証・世帯・Firestore等の同期
│   ├── screens/                  ← ログイン・世帯関連画面・外部連携（ExternalApiPanel）
│   ├── components/               ← 共通UI（RecipeModals: RecipeFormInline等 / RecipeShared: レシピ詳細・WEB検索）
│   ├── data/sampleData.ts       ← 未使用のデモデータと使用中のカテゴリ定義
│   └── utils/                   ← 日付処理・ローカルキャッシュ等
├── docs/
│   ├── API_SPEC.md              ← COOP連携API仕様書
│   ├── MOCK_IMPLEMENTATIONS.md ← 仮実装の現状と残存サンプル
│   ├── RELEASE_AND_DEPLOY.md   ← リリース・デプロイ手順（EAS Update、サーバーの変更通知書、Codexへの依頼）
│   └── MEAL_PROPOSAL_FORMAT.md ← AI献立提案ファイルの形式と受け渡し（Codex生成→scripts/importMealProposal.mjsで取り込み）
└── package.json
```

## API構成

環境変数を初期値として読み込む（設定する変数名は `.env.example` を参照）。COOPのURL・トークンは `src/config/coopConfig.ts` を通じてSecureStoreに保存され、以後は保存済み設定を使用する。秘密値を文書やログに転記しない。

| 機能 | エンドポイント | 認証 |
|------|--------------|------|
| WEB検索 | $EXPO_PUBLIC_WEB_API_URL/api/recipes/search (POST) | 不要 |
| COOP食材取得 | $EXPO_PUBLIC_COOP_API_URL/api/coop/ingredients (GET) | Bearer トークン |
| COOPメール手動取得 | $EXPO_PUBLIC_COOP_API_URL/api/coop/fetch (POST) | Bearer トークン |
| COOPカテゴリ手動修正 | $EXPO_PUBLIC_COOP_API_URL/api/coop/classify (PUT) | Bearer トークン |
| COOPレシピ提案 | $EXPO_PUBLIC_COOP_API_URL/api/coop/suggest-recipes (POST) | Bearer トークン |
| COOP献立自動作成 | $EXPO_PUBLIC_COOP_API_URL/api/coop/meal-plan (POST) | Bearer トークン |
| 外部連携（トークンの管理・通知の端末） | $EXPO_PUBLIC_MEAL_API_URL/api/api-tokens・/api/push-devices | FirebaseのIDトークン |

- 外部連携API（meal-api、`api/meal-api`）は Muse など外部のAIが献立・レシピ等を扱うためのもの。アプリからはトークンの管理と通知の端末の登録だけを呼ぶ。仕様は `api/meal-api/API_SPEC.md`。
- `expo-notifications`・`expo-clipboard` は古いAPKに部品が無い。`import` 文で読み込まず、`requireOptionalNativeModule` で確かめてから `require` する（`src/notifications/push.ts` 参照）。
- COOPのAPI設定は `src/config/coopConfig.ts` を経由する。お知らせ取得は `src/api/notices.ts` に分かれる。
- ソース上の実装状況は `docs/MOCK_IMPLEMENTATIONS.md`、COOP APIの入出力は `docs/API_SPEC.md` を参照する。
- アプリの配信（EAS Update）・サーバーのリリース（変更通知書）・Codexへの作業依頼の手順は `docs/RELEASE_AND_DEPLOY.md` を参照する。
