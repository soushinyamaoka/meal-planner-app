// 献立タブ「過去の献立」：給食タブと同じく、月を選んでその月の献立を縦にスクロールして見る（読むだけ）
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, ScrollViewInstance, Text, TouchableOpacity, View } from "react-native";
import { formatDate, getDateKey, getDayLabel, getEmoji } from "../utils/helpers";
import { MenuItem, Menus, Recipe } from "../types";
import { s } from "../styles/appStyles";

type PastMenusProps = {
  /** 同期中の献立（過去7日〜これから）。読んだ月の上に重ねて、まだ保存中の変更も出す */
  menus: Menus;
  recipes: Recipe[];
  loadOldestMenuDate: () => Promise<string | null>;
  loadMenusInRange: (from: string, to: string) => Promise<Menus>;
  onChipTap: (item: MenuItem) => void;
  onBack: () => void;
};

/** "YYYY-MM" を from から to まで1か月ずつ */
function monthsBetween(from: string, to: string): string[] {
  const result: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    result.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return result;
}

function lastDayOfMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return getDateKey(new Date(y, m, 0));
}

export function PastMenus({ menus, recipes, loadOldestMenuDate, loadMenusInRange, onChipTap, onBack }: PastMenusProps) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = getDateKey(yesterday);
  const currentMonth = yesterdayKey.slice(0, 7);

  const [months, setMonths] = useState<string[] | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [loaded, setLoaded] = useState<Record<string, Menus>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [monthsFailed, setMonthsFailed] = useState(false);
  const monthBarRef = useRef<ScrollViewInstance>(null);

  const loadMonths = async (): Promise<void> => {
    setMonthsFailed(false);
    try {
      const oldest = await loadOldestMenuDate();
      const first = oldest && oldest.slice(0, 7) < currentMonth ? oldest.slice(0, 7) : currentMonth;
      setMonths(monthsBetween(first, currentMonth));
    } catch (e) {
      console.error("[PastMenus] oldest month failed:", e);
      setMonths((prev) => prev ?? [currentMonth]);
      setMonthsFailed(true);
    }
  };

  const loadMonth = async (month: string): Promise<void> => {
    setLoading(true); setError(null);
    try {
      const to = lastDayOfMonth(month) < yesterdayKey ? lastDayOfMonth(month) : yesterdayKey;
      const data = await loadMenusInRange(`${month}-01`, to);
      setLoaded((prev) => ({ ...prev, [month]: data }));
    } catch (e) {
      console.error("[PastMenus] month load failed:", e);
      setError("読み込めませんでした。電波の届くところで、もう一度お試しください。");
    } finally {
      setLoading(false);
    }
  };

  const retry = (): void => {
    if (monthsFailed) void loadMonths();
    if (!loaded[selectedMonth]) void loadMonth(selectedMonth);
  };

  useEffect(() => { void loadMonths(); }, []);
  useEffect(() => { if (!loaded[selectedMonth]) void loadMonth(selectedMonth); }, [selectedMonth]);

  // 読んだ月に、同期中の献立（保存中の変更を含む）を重ねる。今日より前の、料理のある日だけを新しい順に
  const monthMenus: Menus = { ...(loaded[selectedMonth] ?? {}) };
  Object.keys(menus).forEach((key) => {
    if (key.startsWith(selectedMonth) && key <= yesterdayKey) monthMenus[key] = menus[key];
  });
  const dateKeys = Object.keys(monthMenus).filter((k) => (monthMenus[k] ?? []).length > 0).sort().reverse();

  const hasListedRecipe = (item: MenuItem): boolean => {
    if (!item.recipeId) return false;
    const recipe = recipes.find((r) => r.id === item.recipeId);
    return !!recipe && recipe.showInList !== false;
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingTop: 14 }}>
        <TouchableOpacity onPress={onBack} style={{ padding: 8, backgroundColor: "#f5ebe2", borderRadius: 8 }}>
          <Text style={{ color: "#a08979" }}>← 戻る</Text>
        </TouchableOpacity>
        <Text style={{ fontSize: 17, fontWeight: "700", color: "#4a3f36" }}>📅 過去の献立</Text>
      </View>

      {months && (
        <ScrollView ref={monthBarRef} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
          contentContainerStyle={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}
          onContentSizeChange={() => monthBarRef.current?.scrollToEnd({ animated: false })}>
          {months.map((m) => {
            const [y, mo] = m.split("-");
            const active = m === selectedMonth;
            return (
              <TouchableOpacity key={m} style={[s.filterChip, active && s.filterChipActive]} onPress={() => setSelectedMonth(m)}>
                <Text style={[s.filterChipText, active && s.filterChipTextActive]}>{y}年{parseInt(mo, 10)}月</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, paddingTop: 4, paddingBottom: 40 }}>
        {loading && !loaded[selectedMonth] ? (
          <ActivityIndicator size="large" color="#d4725c" style={{ marginTop: 24 }} />
        ) : error && !loaded[selectedMonth] ? (
          <View style={{ alignItems: "center", gap: 12, padding: 24 }}>
            <Text style={{ color: "#c0564e", textAlign: "center" }}>{error}</Text>
            <TouchableOpacity onPress={retry} style={{ padding: 10, backgroundColor: "#a08979", borderRadius: 8 }}>
              <Text style={{ color: "white" }}>再試行</Text>
            </TouchableOpacity>
          </View>
        ) : dateKeys.length === 0 ? (
          <Text style={{ textAlign: "center", color: "#8a7e72", padding: 24 }}>この月の記録はありません</Text>
        ) : dateKeys.map((dateKey) => {
          const date = new Date(dateKey + "T00:00:00");
          const { month, day, weekday } = formatDate(date);
          const label = getDayLabel(date);
          const items = monthMenus[dateKey] ?? [];
          return (
            <View key={dateKey} style={[s.card, s.cardArchive]}>
              <View style={[s.dateSection, s.dateSectionArchive]}>
                {label && <Text style={[s.dayLabel, { color: "#b8a594" }]}>{label}</Text>}
                <Text style={[s.dateNum, { color: "#9e9589", fontSize: 22 }]}>{day}</Text>
                <Text style={{ fontSize: 10, color: date.getDay() === 0 ? "#d4725c" : date.getDay() === 6 ? "#7a9ec4" : "#c4bbb0" }}>{month}月 ({weekday})</Text>
              </View>
              <View style={s.menuSection}>
                <View style={s.chipWrap}>
                  {items.map((item, i) => (
                    <TouchableOpacity key={item.id ?? `${i}-${item.recipeId ?? ""}-${item.name}`} onPress={() => onChipTap(item)}
                      style={[s.chip, s.chipArchive]}>
                      <Text style={{ fontSize: 14 }}>{getEmoji(item.name)}</Text>
                      <Text style={[s.chipText, { color: "#8a8079" }]}>{item.name}</Text>
                      {hasListedRecipe(item) && <Text style={{ fontSize: 10, opacity: 0.6 }}>📖</Text>}
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}
