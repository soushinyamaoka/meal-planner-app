import React, { useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, SafeAreaView, ActivityIndicator, Alert, Platform, StatusBar as NativeStatusBar } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-aware-scroll-view";
import { StatusBar } from "expo-status-bar";
import { genId, getGreeting, getDateKey } from "./src/utils/helpers";
import { Recipe, RecipeFormData, MenuItem, ModalState } from "./src/types";
import { useAuth } from "./src/hooks/useAuth";
import { useHousehold } from "./src/hooks/useHousehold";
import { useFirestore } from "./src/hooks/useFirestore";
import { ItemRef, findItemIndex } from "./src/utils/menuOps";
import { BACK_TAB, useBack } from "./src/hooks/useBack";
import { confirmDiscard } from "./src/hooks/useDiscardGuard";
import { mergeRecipeEdit } from "./src/utils/recipeEdit";
import { confirmOverwrite } from "./src/utils/confirmOverwrite";
import { useNurseryMenus } from "./src/hooks/useNurseryMenus";
import { useMealProposals, countUnadoptedDishes } from "./src/hooks/useMealProposals";
import { MealProposalBanner, MealProposalScreen } from "./src/components/MealProposal";
import { clearHouseholdCache, clearStoredHousehold } from "./src/utils/localCache";
import LoginScreen from "./src/screens/LoginScreen";
import { HouseholdSetupScreen, HouseholdSettingsPanel, ApiSettingsPanel } from "./src/screens/HouseholdScreen";
import { ExternalApiPanel } from "./src/screens/ExternalApiPanel";
import { configureNotificationHandler, listenApiTokenAlertTap, syncPushRegistration, unregisterPush } from "./src/notifications/push";
import { useNoticesFeed } from "./src/hooks/useNoticesFeed";
import { MaintenanceBanner, NoticeBell, NoticesModal } from "./src/components/Notices";
import { s } from "./src/styles/appStyles";
import { MealsTab } from "./src/tabs/MealsTab";
import { NurseryMenuTab } from "./src/tabs/NurseryMenuTab";
import { RecipesTab } from "./src/tabs/RecipesTab";
import { CoopTab } from "./src/tabs/CoopTab";
import { RecipeModal, RecipeViewModal, DatePickerModal } from "./src/components/RecipeModals";

const externalScreenTopInset = Platform.OS === "ios" ? 44 : NativeStatusBar.currentHeight ?? 24;
function ExternalNoticeLayout({ children, feed, visible, onOpen, onClose }: {
  children: React.ReactNode;
  feed: ReturnType<typeof useNoticesFeed>;
  visible: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  return (
    <View style={{ flex: 1, backgroundColor: "#faf5ef" }}>
      <View style={{ paddingTop: externalScreenTopInset }}><MaintenanceBanner feed={feed} onOpen={onOpen} /></View>
      <View style={{ flex: 1, marginTop: -externalScreenTopInset }}>{children}</View>
      <NoticesModal visible={visible} onClose={onClose} feed={feed} />
    </View>
  );
}

// ═══════════════════════════════════════════
// Main App
// ═══════════════════════════════════════════
export default function App() {
  const { user, loading: authLoading, authLoading: signingIn, error: authError, setError: clearAuthError, signIn, signUp, resetPassword, logout } = useAuth();
  const { household, loadingHousehold, pendingInvite, loadError: householdError, retryLoad, createHousehold, joinHousehold, declineInvite, inviteByEmail } = useHousehold(user);
  const { menus, updateMenus, recipes, setRecipes, checkRecipeUsed, loadOldestMenuDate, loadMenusInRange, removeRecipe, categories, setCategories, loadingData, loadError: dataError, saveError, dismissSaveFailure, waitingForNetwork, hasUnsentSaves } = useFirestore(household?.id ?? null);
  const { nurseryMenus, loadingNurseryMenus, nurseryMenuError } = useNurseryMenus(household?.id ?? null);
  const { proposals, proposalError, markOpened, dismissProposal, recordAdoptions } = useMealProposals(household?.id ?? null);
  const [openProposalId, setOpenProposalId] = useState<string | null>(null);
  const notices = useNoticesFeed();
  const [noticesOpen, setNoticesOpen] = useState(false);
  const openNotices = (): void => { notices.markVisibleRead(); setNoticesOpen(true); };

  const performLogout = async (): Promise<void> => {
    // ログアウトの後はこの端末へ外部連携の通知を送らない（失敗してもログアウトは続ける）
    await unregisterPush();
    if (household?.id) await clearHouseholdCache(household.id);
    if (user) await clearStoredHousehold(user.uid);
    await logout();
  };

  const handleLogout = async (): Promise<void> => {
    if (!(await hasUnsentSaves())) { await performLogout(); return; }
    Alert.alert("ログアウトしますか？", "送れていない変更があります。ログアウトすると消えます。", [
      { text: "やめる", style: "cancel" },
      { text: "ログアウトする", style: "destructive", onPress: () => { void performLogout(); } },
    ]);
  };

  // レシピタブのフォームに入力があるか（タブを切り替える前の確認用）
  const recipeFormDirtyRef = useRef(false);
  // 確認の画面を出している間に届いた変更も踏まえて保存するため、最新の内容を指す
  const latestRef = useRef({ menus, recipes });
  latestRef.current = { menus, recipes };
  const [tab, setTab] = useState<"meals" | "recipes" | "coop" | "settings" | "nursery">("meals");

  // 外部連携の拒否の通知：起動時の設定と、通知を押したら設定タブ（外部連携）を開く
  useEffect(() => {
    configureNotificationHandler();
    return listenApiTokenAlertTap(() => confirmDiscard(recipeFormDirtyRef, () => { setTab("settings"); setEditingRecipe(null); }));
  }, []);
  // 通知を許可済みの端末は、ログインのたびに登録し直す（宛先が変わることがあるため）
  useEffect(() => {
    if (user && household?.id) syncPushRegistration();
  }, [user?.uid, household?.id]);
  const [modalState, setModalState] = useState<ModalState | null>(null);
  const [editingRecipe, setEditingRecipe] = useState<Recipe | "new" | "websearch" | null>(null);
  const [viewRecipe, setViewRecipe] = useState<Recipe | null>(null);
  const [addToMealRecipe, setAddToMealRecipe] = useState<Recipe | null>(null);
  const clearModals = (): void => { setModalState(null); setEditingRecipe(null); setViewRecipe(null); setAddToMealRecipe(null); setOpenProposalId(null); };

  // Android の「戻る」: 献立以外のタブからは献立タブへ、AIの献立提案からは献立へ戻る（献立タブではアプリから抜ける）
  useBack(!!household && tab !== "meals", () => { setTab("meals"); clearModals(); }, BACK_TAB);
  useBack(!!household && tab === "meals" && openProposalId !== null, () => setOpenProposalId(null));

  // ─── 初期化エラー ─────────────────────────────────────────────────────────────
  const fatalError = householdError || dataError;
  if (fatalError && user) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: "#faf5ef" }}>
        <MaintenanceBanner feed={notices} onOpen={openNotices} />
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <StatusBar style="dark" />
        <Text style={{ fontSize: 32, marginBottom: 12 }}>⚠️</Text>
        <Text style={{ color: "#c0564e", fontSize: 14, textAlign: "center", marginBottom: 8 }}>{fatalError}</Text>
        <Text style={{ color: "#a08979", fontSize: 12, textAlign: "center", marginBottom: 20 }}>
          {householdError ? "電波の届くところで、もう一度お試しください" : "通信状態を確認のうえ、アプリを再起動してください"}
        </Text>
        {householdError && (
          <TouchableOpacity
            style={{ paddingVertical: 12, paddingHorizontal: 32, marginBottom: 12, backgroundColor: "#d4725c", borderRadius: 10 }}
            onPress={retryLoad}
          >
            <Text style={{ color: "white", fontSize: 14, fontWeight: "600" }}>再試行</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={{ paddingVertical: 10, paddingHorizontal: 20, backgroundColor: "#f5ebe2", borderRadius: 10 }}
          onPress={handleLogout}
        >
          <Text style={{ color: "#8a7e72", fontSize: 13 }}>ログアウト</Text>
        </TouchableOpacity>
        </View>
        <NoticesModal visible={noticesOpen} onClose={() => setNoticesOpen(false)} feed={notices} />
      </SafeAreaView>
    );
  }

  // ─── 読み込み中 ───────────────────────────────────────────────────────────────
  if (authLoading || loadingHousehold || (household && loadingData)) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: "#faf5ef" }}>
        <MaintenanceBanner feed={notices} onOpen={openNotices} />
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <StatusBar style="dark" />
        <ActivityIndicator size="large" color="#d4725c" />
        <Text style={{ color: "#a08979", marginTop: 12, fontSize: 14 }}>読み込み中...</Text>
        </View>
        <NoticesModal visible={noticesOpen} onClose={() => setNoticesOpen(false)} feed={notices} />
      </SafeAreaView>
    );
  }

  // ─── 未ログイン ───────────────────────────────────────────────────────────────
  if (!user) {
    return (
      <ExternalNoticeLayout feed={notices} visible={noticesOpen} onOpen={openNotices} onClose={() => setNoticesOpen(false)}>
        <LoginScreen
        onSignIn={signIn}
        onSignUp={signUp}
        onResetPassword={resetPassword}
        authLoading={signingIn}
        error={authError}
        onClearError={() => clearAuthError(null)}
        />
      </ExternalNoticeLayout>
    );
  }

  // ─── グループ未所属 ────────────────────────────────────────────────────────────
  if (!household) {
    return (
      <ExternalNoticeLayout feed={notices} visible={noticesOpen} onOpen={openNotices} onClose={() => setNoticesOpen(false)}>
        <HouseholdSetupScreen
        user={user}
        pendingInvite={pendingInvite}
        onCreateHousehold={createHousehold}
        onJoinHousehold={joinHousehold}
        onDeclineInvite={declineInvite}
        onLogout={handleLogout}
        />
      </ExternalNoticeLayout>
    );
  }

  // ─── ハンドラー ───────────────────────────────────────────────────────────────
  // 過去の献立の料理：レシピがあれば見るだけで開く（「献立に追加」で、これからの日に足せる）。過去の献立は変えない
  const handlePastChipTap = (item: MenuItem): void => {
    const recipe = (item.recipeId ? recipes.find(r => r.id === item.recipeId) : undefined)
      ?? recipes.find(r => r.name === item.name && r.showInList !== false);
    if (recipe) setViewRecipe(recipe);
  };

  const handleChipTap = (dateKey: string, index: number, item: MenuItem): void => {
    // 開いている間に並びが変わっても、押した料理を指し続ける
    const target: ItemRef = item.id ? { id: item.id, index, name: item.name } : { index, name: item.name };
    if (item.recipeId) {
      const recipe = recipes.find(r => r.id === item.recipeId);
      if (recipe) { setModalState({ mode: "view", recipe, menuRef: { dateKey, target } }); return; }
    }
    // recipeIdがない場合はメニュー名でレシピを検索（献立専用レシピは除外）
    const recipeByName = recipes.find(r => r.name === item.name && r.showInList !== false);
    if (recipeByName) { setModalState({ mode: "view", recipe: recipeByName, menuRef: { dateKey, target } }); return; }
    setModalState({ mode: "unlinked", prefillName: item.name, menuRef: { dateKey, target } });
  };

  const handleModalSaveRecipe = (savedRecipe: RecipeFormData): void => {
    const base = savedRecipe.id ? modalState?.recipe : undefined;
    const latest = base && latestRef.current.recipes.find(r => r.id === base.id);
    confirmOverwrite(base && latest ? mergeRecipeEdit(base, savedRecipe, latest).conflicts : [], () => saveModalRecipe(savedRecipe, base));
  };

  const saveModalRecipe = (savedRecipe: RecipeFormData, base: Recipe | undefined): void => {
    const { menus, recipes } = latestRef.current;
    const id = savedRecipe.id ?? genId();
    // 自分が変えた項目だけを、いまの最新のレシピに当てる
    const latest = recipes.find(r => r.id === id);
    const full: Recipe = base && latest ? mergeRecipeEdit(base, savedRecipe, latest).merged : { ...savedRecipe, id };
    let menuRef = modalState?.menuRef;
    if (menuRef) {
      const { dateKey, target } = menuRef;
      // 料理を、保存したレシピにつなぎ直す（レシピの保存と1回で）
      const items = menus[dateKey] ?? [];
      const index = findItemIndex(items, target);
      if (index >= 0) {
        const item: MenuItem = { ...items[index], id: items[index].id ?? genId(), name: full.name, recipeId: id };
        updateMenus([{ type: "replace", dateKey, target, item }], [full]);
        menuRef = { dateKey, target: { id: item.id, index, name: item.name } };
      } else {
        // 開いている間に、他の人や Muse が献立から外していた
        updateMenus([], [full]);
        Alert.alert("レシピだけ保存しました", "この料理は献立から外されていました。献立には戻していません。");
      }
    } else {
      updateMenus([], [full]);
    }
    setModalState({ mode: "view", recipe: full, menuRef });
  };

  const handlePromoteRecipe = (): void => {
    if (!modalState?.recipe) return;
    const updated: Recipe = { ...modalState.recipe, showInList: true };
    setRecipes(p => p.map(r => r.id === updated.id ? { ...r, showInList: true } : r));
    setModalState({ ...modalState, recipe: updated });
  };

  const handleModalDeleteMenu = (): void => {
    if (!modalState?.menuRef) return;
    const { dateKey, target } = modalState.menuRef;
    // すでに外されていれば、何もせず閉じる
    if (findItemIndex(menus[dateKey] ?? [], target) >= 0) updateMenus([{ type: "remove", dateKey, target }]);
    setModalState(null);
  };

  const handleAddRecipeToMeal = (recipe: Recipe, dateKey: string): void => {
    updateMenus([{ type: "add", dateKey, items: [{ id: genId(), name: recipe.name, recipeId: recipe.id }] }]);
    setAddToMealRecipe(null); setViewRecipe(null);
  };

  const handleSaveForMeal = (savedRecipe: RecipeFormData, dateKey: string, saveAsRecipe: boolean): void => {
    const id = genId();
    const full: Recipe = saveAsRecipe
      ? { ...savedRecipe, id }
      : { ...savedRecipe, id, showInList: false };
    updateMenus([{ type: "add", dateKey, items: [{ id: genId(), name: full.name, recipeId: id }] }], [full]);
    setModalState(null);
  };

  // お知らせに出すのは、閉じられておらず、期間が終わっておらず、未採用の料理が残っている最新の提案
  const todayKey = getDateKey(new Date());
  const bannerProposal = proposals.find(p => p.status !== "dismissed" && p.periodEnd >= todayKey && countUnadoptedDishes(p) > 0) ?? null;
  const openProposal = openProposalId ? proposals.find(p => p.proposalId === openProposalId) ?? null : null;
  const greeting = getGreeting();

  return (
    <SafeAreaView style={s.container}>
      <StatusBar style="light" />

      {/* Header */}
      <View style={s.header}>
        <Text style={s.headerIcon}>🍽️</Text>
        <View style={{ flex: 1 }}>
          <Text style={s.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>献立ノート</Text>
          <Text style={s.subtitle}>毎日のごはんを、たのしく記録</Text>
        </View>
        <View style={{ alignItems: "flex-end", flexShrink: 1, maxWidth: 110 }}>
          <Text style={s.headerGreeting} numberOfLines={1}>{greeting.text} {greeting.emoji}</Text>
          <Text style={s.headerHouse} numberOfLines={1}>{household.name}</Text>
        </View>
        <NoticeBell count={notices.unreadCount} onPress={openNotices} />
      </View>

      {saveError && (
        <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 14, backgroundColor: "#fdeeed" }}>
          <Text style={{ flex: 1, color: "#c0564e", fontSize: 12 }}>{saveError}</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="保存失敗の通知を閉じる" onPress={dismissSaveFailure}>
            <Text style={{ color: "#8a4b43", fontSize: 18, paddingHorizontal: 4 }}>×</Text>
          </TouchableOpacity>
        </View>
      )}

      {waitingForNetwork && !saveError && (
        <View accessibilityRole="alert" style={{ paddingVertical: 8, paddingHorizontal: 14, backgroundColor: "#fff6e0" }}>
          <Text style={{ color: "#8a6a1f", fontSize: 12 }}>電波が届かないため、変更はまだ保存されていません。電波が戻ると自動で保存します。</Text>
        </View>
      )}

      <MaintenanceBanner feed={notices} onOpen={openNotices} />

      {/* Tabs */}
      <View style={s.tabBar}>
        {[
          { key: "meals", icon: "📅", label: "献立" },
          { key: "nursery", icon: "🍱", label: "給食" },
          { key: "recipes", icon: "📖", label: "レシピ" },
          { key: "coop", icon: "🛒", label: "COOP" },
          { key: "settings", icon: "👥", label: "設定" },
        ].map(t => (
          <TouchableOpacity key={t.key} style={[s.tabBtn, tab === t.key && s.tabActive]}
            activeOpacity={0.7}
            onPress={() => confirmDiscard(recipeFormDirtyRef, () => { setTab(t.key as "meals" | "recipes" | "coop" | "settings" | "nursery"); clearModals(); })}>
            <Text style={[s.tabIcon, tab === t.key && s.tabIconActive]}>{t.icon}</Text>
            <Text style={[s.tabText, tab === t.key && s.tabTextActive]}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Content */}
      {tab === "meals" && openProposal && (
        <MealProposalScreen proposal={openProposal} menus={menus} recipes={recipes}
          updateMenus={updateMenus}
          onAdopted={(adoptions) => recordAdoptions(openProposal, adoptions)}
          onDismiss={() => { dismissProposal(openProposal.proposalId); setOpenProposalId(null); }}
          onBack={() => setOpenProposalId(null)} />
      )}
      {tab === "meals" && !openProposal && (
        <>
          {proposalError && <Text style={{ marginHorizontal: 14, marginTop: 4, color: "#c0564e", fontSize: 12 }}>{proposalError}</Text>}
          {bannerProposal && (
            <MealProposalBanner proposal={bannerProposal}
              onOpen={() => { markOpened(bannerProposal); setOpenProposalId(bannerProposal.proposalId); }} />
          )}
          <MealsTab menus={menus} updateMenus={updateMenus} recipes={recipes}
            onChipTap={handleChipTap}
            onManualAdd={(dateKey) => setModalState({ mode: "create-for-meal", dateKey, prefillName: "" })}
            loadOldestMenuDate={loadOldestMenuDate} loadMenusInRange={loadMenusInRange}
            onPastChipTap={handlePastChipTap} />
        </>
      )}
      {tab === "nursery" && (
        <NurseryMenuTab
          nurseryMenus={nurseryMenus}
          loading={loadingNurseryMenus}
          error={nurseryMenuError}
        />
      )}
      {tab === "recipes" && (
        <RecipesTab recipes={recipes} setRecipes={setRecipes} checkRecipeUsed={checkRecipeUsed} removeRecipe={removeRecipe}
          onViewRecipe={setViewRecipe} editingRecipe={editingRecipe}
          setEditingRecipe={setEditingRecipe} dirtyRef={recipeFormDirtyRef} onAddToMeal={setAddToMealRecipe}
          categories={categories} setCategories={setCategories} />
      )}
      {/* CoopTabはタブ切替時もマウント維持（提案結果のsavedFlags等を保持） */}
      <View style={{ flex: 1, display: tab === "coop" ? "flex" : "none" }}>
        <CoopTab active={tab === "coop"} recipes={recipes} setRecipes={setRecipes} menus={menus} updateMenus={updateMenus} />
      </View>
      {tab === "settings" && (
        <KeyboardAwareScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }} enableOnAndroid extraScrollHeight={16}>
          <HouseholdSettingsPanel
            household={household}
            user={user}
            pendingInvite={pendingInvite}
            onInvite={inviteByEmail}
            onJoinHousehold={joinHousehold}
            onDeclineInvite={declineInvite}
            onLogout={handleLogout}
          >
            <ExternalApiPanel />
            <ApiSettingsPanel />
          </HouseholdSettingsPanel>
        </KeyboardAwareScrollView>
      )}

      {/* Modals */}
      {modalState && (
        <RecipeModal state={modalState} onClose={() => setModalState(null)}
          onSave={handleModalSaveRecipe} onSaveForMeal={handleSaveForMeal}
          onEdit={() => setModalState({ ...modalState, mode: "edit", recipe: recipes.find(r => r.id === modalState.recipe?.id) ?? modalState.recipe })}
          onCreateRecipe={() => setModalState({ ...modalState, mode: "create" })}
          onPromote={handlePromoteRecipe}
          onDeleteMenu={handleModalDeleteMenu}
          onWebSearch={() => setModalState({ ...modalState, mode: "search" })} />
      )}
      {viewRecipe && (
        <RecipeViewModal recipe={viewRecipe} onClose={() => setViewRecipe(null)}
          onAddToMeal={() => setAddToMealRecipe(viewRecipe)} />
      )}
      {addToMealRecipe && (
        <DatePickerModal recipe={addToMealRecipe} menus={menus}
          onSelect={(dk) => handleAddRecipeToMeal(addToMealRecipe, dk)}
          onClose={() => setAddToMealRecipe(null)} />
      )}
      <NoticesModal visible={noticesOpen} onClose={() => setNoticesOpen(false)} feed={notices} />
    </SafeAreaView>
  );
}
