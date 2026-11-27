// 設定タブ「外部連携（Museなど）」：外部連携用トークンの発行・一覧・書き込み許可の切り替え・取り消しと、拒否の通知の受け取り
// 世帯に管理者の役割が無いため、世帯のメンバーは全員、家族全員の分を切り替え・取り消しできる（発行は本人の分だけ）
import React, { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, TextInput, StyleSheet, ActivityIndicator, Alert, Switch } from "react-native";
import { requireOptionalNativeModule } from "expo";
import {
  ApiToken, createApiToken, isMealApiConfigured, listApiTokens, MealApiFeatures, revokeApiToken, updateApiToken,
} from "../api/mealApi";
import { enablePush, getPushPermission, PushPermission } from "../notifications/push";

const NAME_MAX_LENGTH = 50;

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 古いAPKには expo-clipboard の部品が無い。そのときは false（文字を長押しでコピーしてもらう） */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (requireOptionalNativeModule("ExpoClipboard") == null) return false;
    const Clipboard = require("expo-clipboard") as typeof import("expo-clipboard");
    await Clipboard.setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function ExternalApiPanel() {
  const configured = isMealApiConfigured();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [features, setFeatures] = useState<MealApiFeatures>({ writes: false, coop: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [allowWrite, setAllowWrite] = useState(false);
  const [allowCoop, setAllowCoop] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [copyMsg, setCopyMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [push, setPush] = useState<PushPermission | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!configured) return;
    setLoading(true); setError(null);
    try {
      const data = await listApiTokens();
      setTokens(data.tokens);
      setFeatures(data.features);
    }
    catch (e) { setError("一覧を読み込めませんでした: " + errorText(e)); }
    finally { setLoading(false); }
  }, [configured]);

  useEffect(() => {
    reload();
    getPushPermission().then(setPush);
  }, [reload]);

  const turnOnPush = async (): Promise<void> => {
    setPushBusy(true); setPushMsg(null);
    const result = await enablePush();
    setPush(await getPushPermission());
    setPushMsg(result.ok ? "この端末で通知を受け取ります ✓" : result.message);
    setPushBusy(false);
  };

  const handleIssue = async (): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setIssuing(true); setError(null); setCopyMsg(null);
    try {
      const result = await createApiToken(trimmed, allowWrite && features.writes, allowCoop && features.coop);
      setIssued({ name: trimmed, token: result.token });
      setName(""); setAllowWrite(false); setAllowCoop(false);
      await reload();
      // 初めての発行のとき：拒否の通知を受け取れるよう、通知の許可を求める
      if ((await getPushPermission()) === "undetermined") await turnOnPush();
    } catch (e) {
      setError("発行できませんでした: " + errorText(e));
    } finally {
      setIssuing(false);
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (!issued) return;
    const ok = await copyToClipboard(issued.token);
    setCopyMsg(ok ? "コピーしました ✓" : "このアプリではコピーボタンが使えません。上の文字を長押ししてコピーしてください");
  };

  const closeIssued = (): void => {
    Alert.alert("トークンを閉じますか？", "閉じると、このトークンは二度と表示できません。Museの設定欄に入れ終わってから閉じてください。", [
      { text: "戻る", style: "cancel" },
      { text: "閉じる", onPress: () => { setIssued(null); setCopyMsg(null); } },
    ]);
  };

  const applyChange = async (token: ApiToken, changes: { allowWrite?: boolean; allowCoop?: boolean }): Promise<void> => {
    setBusyId(token.id); setError(null);
    try {
      const updated = await updateApiToken(token.id, changes);
      setTokens((list) => list.map((t) => (t.id === updated.id ? updated : t)));
    } catch (e) {
      setError("切り替えられませんでした: " + errorText(e));
      await reload();
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleWrite = (token: ApiToken, value: boolean): void => {
    if (!value) { applyChange(token, { allowWrite: false }); return; }
    Alert.alert("書き込みを許可しますか？", `「${token.name}」で、献立とレシピの登録・変更ができるようになります。`, [
      { text: "やめる", style: "cancel" },
      { text: "許可する", onPress: () => applyChange(token, { allowWrite: true }) },
    ]);
  };

  // COOPの注文は家全体の購入履歴のため、見せるときは確かめる
  const confirmCoop = (name: string, onOk: () => void): void => {
    Alert.alert("COOPの注文を見せますか？", `「${name}」で、家全体のCOOPの購入履歴（注文日・金額・品目）を見られるようになります。`, [
      { text: "やめる", style: "cancel" },
      { text: "見せる", onPress: onOk },
    ]);
  };

  const handleToggleCoop = (token: ApiToken, value: boolean): void => {
    if (!value) { applyChange(token, { allowCoop: false }); return; }
    confirmCoop(token.name, () => applyChange(token, { allowCoop: true }));
  };

  const handleIssueCoopSwitch = (value: boolean): void => {
    if (!value) { setAllowCoop(false); return; }
    confirmCoop(name.trim() || "新しいトークン", () => setAllowCoop(true));
  };

  const handleRevoke = (token: ApiToken): void => {
    const whose = token.isMine ? "" : `（${token.owner.name}さんが発行）`;
    Alert.alert("取り消しますか？", `「${token.name}」${whose}は、すぐに使えなくなります。元には戻せません。`, [
      { text: "やめる", style: "cancel" },
      {
        text: "取り消す", style: "destructive", onPress: async () => {
          setBusyId(token.id); setError(null);
          try {
            await revokeApiToken(token.id);
            setTokens((list) => list.filter((t) => t.id !== token.id));
          } catch (e) {
            setError("取り消せませんでした: " + errorText(e));
            await reload();
          } finally {
            setBusyId(null);
          }
        },
      },
    ]);
  };

  return (
    <View style={{ marginTop: 20, gap: 8 }}>
      <Text style={st.sectionTitle}>🔗 外部連携（Museなど）</Text>
      <Text style={st.desc}>
        AI（Muse など）から、献立・レシピ・保育園の献立を見られるようにします。
        {features.writes ? "献立とレシピの登録・変更も許可できます。" : "献立・レシピの登録・変更は準備中です（今は見るだけ）。"}
        {features.coop ? "COOPの注文は、許可したトークンだけが見られます。" : ""}
        連携先ごとにトークンを発行して、連携先の設定欄に入れてください。
      </Text>

      {!configured ? (
        <View style={st.notice}><Text style={st.noticeText}>外部連携のサーバーはまだ準備中です。</Text></View>
      ) : (
        <>
          <View style={st.warn}>
            <Text style={st.warnText}>
              ⚠️ トークンはパスワードと同じです。連携先の設定欄にだけ入れて、チャットやメモには貼らないでください。
              心当たりのない使われ方をしたら、ここで取り消してください。
            </Text>
          </View>

          {/* 発行したトークン（この1回だけ表示） */}
          {issued && (
            <View style={st.issuedCard}>
              <Text style={st.issuedTitle}>「{issued.name}」のトークン</Text>
              <Text style={st.desc}>この画面を閉じると二度と表示できません。今すぐ連携先の設定欄に入れてください。</Text>
              <Text style={st.tokenText} selectable>{issued.token}</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <TouchableOpacity style={[st.primaryBtn, { flex: 1 }]} onPress={handleCopy}>
                  <Text style={st.primaryBtnText}>コピーする</Text>
                </TouchableOpacity>
                <TouchableOpacity style={st.subBtn} onPress={closeIssued}>
                  <Text style={st.subBtnText}>閉じる</Text>
                </TouchableOpacity>
              </View>
              {copyMsg && <Text style={st.small}>{copyMsg}</Text>}
            </View>
          )}

          {/* 発行 */}
          <Text style={st.label}>新しく発行する</Text>
          <TextInput
            style={st.input}
            value={name}
            onChangeText={(t) => setName(t.slice(0, NAME_MAX_LENGTH))}
            placeholder="名前（例：Muse）"
            placeholderTextColor="#c9a88c"
            editable={!issuing}
          />
          {features.writes && (
            <View style={st.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={st.switchLabel}>書き込みを許可する</Text>
                <Text style={st.small}>オフ：見るだけ／オン：献立とレシピの登録・変更もできる（レシピの削除はできません）</Text>
              </View>
              <Switch value={allowWrite} onValueChange={setAllowWrite} disabled={issuing} />
            </View>
          )}
          {features.coop && (
            <View style={st.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={st.switchLabel}>COOPの注文を見せる</Text>
                <Text style={st.small}>オフ：見せない／オン：家全体のCOOPの購入履歴（注文日・金額・品目）を見られる</Text>
              </View>
              <Switch value={allowCoop} onValueChange={handleIssueCoopSwitch} disabled={issuing} />
            </View>
          )}
          <TouchableOpacity
            style={[st.primaryBtn, (!name.trim() || issuing) && st.btnDisabled]}
            onPress={handleIssue}
            disabled={!name.trim() || issuing}
          >
            {issuing ? <ActivityIndicator color="#fff" /> : <Text style={st.primaryBtnText}>発行する</Text>}
          </TouchableOpacity>

          {error && <Text style={st.errorText}>{error}</Text>}

          {/* 一覧 */}
          <View style={{ flexDirection: "row", alignItems: "center", marginTop: 12 }}>
            <Text style={st.label}>発行済み（家族全員の分）</Text>
            <TouchableOpacity onPress={reload} disabled={loading} style={{ marginLeft: "auto" }}>
              <Text style={st.link}>{loading ? "読み込み中…" : "更新"}</Text>
            </TouchableOpacity>
          </View>
          {!loading && tokens.length === 0 && <Text style={st.small}>まだありません</Text>}
          {tokens.map((t) => (
            <View key={t.id} style={[st.tokenCard, busyId === t.id && st.btnDisabled]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={st.tokenName} numberOfLines={1}>{t.name}</Text>
                <Text style={[st.badge, t.allowWrite ? st.badgeWrite : st.badgeRead]}>
                  {t.allowWrite ? "書き込み可" : "見るだけ"}
                </Text>
                {t.allowCoop && <Text style={[st.badge, st.badgeWrite]}>COOP可</Text>}
              </View>
              <Text style={st.small}>
                {t.tokenPrefix}…　発行：{t.isMine ? "自分" : `${t.owner.name}さん`}
              </Text>
              <Text style={st.small}>
                発行日 {formatDateTime(t.createdAt)}　最終利用 {t.lastUsedAt ? formatDateTime(t.lastUsedAt) : "未使用"}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 4 }}>
                {/* 書き込みを止めている間は、許可を外すことだけできる */}
                {(features.writes || t.allowWrite) && (
                  <>
                    <Text style={st.switchLabel}>書き込みを許可</Text>
                    <Switch
                      value={t.allowWrite}
                      onValueChange={(v) => handleToggleWrite(t, v)}
                      disabled={busyId !== null || (!features.writes && !t.allowWrite)}
                      style={{ marginLeft: 8 }}
                    />
                  </>
                )}
                <TouchableOpacity onPress={() => handleRevoke(t)} disabled={busyId !== null} style={{ marginLeft: "auto" }}>
                  <Text style={st.revokeText}>取り消す</Text>
                </TouchableOpacity>
              </View>
              {/* COOP連携を止めている間は、許可を外すことだけできる */}
              {(features.coop || t.allowCoop) && (
                <View style={{ flexDirection: "row", alignItems: "center", marginTop: 4 }}>
                  <Text style={st.switchLabel}>COOPの注文を見せる</Text>
                  <Switch
                    value={t.allowCoop}
                    onValueChange={(v) => handleToggleCoop(t, v)}
                    disabled={busyId !== null || (!features.coop && !t.allowCoop)}
                    style={{ marginLeft: 8 }}
                  />
                </View>
              )}
            </View>
          ))}

          {/* 拒否の通知 */}
          <Text style={[st.label, { marginTop: 12 }]}>拒否の通知</Text>
          <Text style={st.small}>
            自分が発行したトークンで、許可していない操作が試されたときに、この端末へ通知します（同じトークンにつき1日1回まで）。
          </Text>
          {push === "unsupported" ? (
            <Text style={st.small}>このアプリでは通知を受け取れません。アプリの更新（新しいAPKの入れ直し）が必要です。</Text>
          ) : push === "granted" && !pushMsg ? (
            <Text style={st.okText}>この端末で通知を受け取ります ✓</Text>
          ) : (
            <TouchableOpacity style={[st.subBtn, pushBusy && st.btnDisabled]} onPress={turnOnPush} disabled={pushBusy}>
              {pushBusy ? <ActivityIndicator /> : <Text style={st.subBtnText}>この端末で通知を受け取る</Text>}
            </TouchableOpacity>
          )}
          {pushMsg && <Text style={st.small}>{pushMsg}</Text>}
        </>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  sectionTitle: { fontSize: 15, fontWeight: "700", color: "#4a3f36", marginBottom: 4 },
  desc: { fontSize: 13, color: "#a08979", lineHeight: 18 },
  small: { fontSize: 12, color: "#a08979", lineHeight: 17 },
  label: { fontSize: 13, fontWeight: "700", color: "#8a7e72" },
  link: { fontSize: 13, color: "#d4725c", fontWeight: "600" },
  notice: { padding: 12, backgroundColor: "#f5ebe2", borderRadius: 10 },
  noticeText: { fontSize: 13, color: "#8a7e72" },
  warn: { padding: 12, backgroundColor: "#fff3e6", borderRadius: 10, borderWidth: 1, borderColor: "#f0c9a0" },
  warnText: { fontSize: 12, color: "#8a5a2e", lineHeight: 18 },
  issuedCard: {
    padding: 14, gap: 8, backgroundColor: "#fff7ef", borderRadius: 12, borderWidth: 2, borderColor: "#e8956e",
  },
  issuedTitle: { fontSize: 14, fontWeight: "700", color: "#d4725c" },
  tokenText: {
    fontSize: 13, fontFamily: "monospace", color: "#4a3f36", padding: 10,
    backgroundColor: "#fff", borderRadius: 8, borderWidth: 1, borderColor: "#e8c8ae",
  },
  input: {
    padding: 12, paddingHorizontal: 14, fontSize: 14, borderWidth: 1.5, borderColor: "#e8c8ae",
    borderRadius: 12, backgroundColor: "#fffaf5", color: "#4a3f36",
  },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  switchLabel: { fontSize: 13, color: "#4a3f36", fontWeight: "600" },
  primaryBtn: { padding: 13, backgroundColor: "#d4725c", borderRadius: 12, alignItems: "center" },
  primaryBtnText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  subBtn: { padding: 12, backgroundColor: "#f5ebe2", borderRadius: 12, alignItems: "center", paddingHorizontal: 18 },
  subBtnText: { color: "#8a7e72", fontWeight: "600", fontSize: 14 },
  btnDisabled: { opacity: 0.45 },
  errorText: { fontSize: 13, color: "#c0564e" },
  okText: { fontSize: 13, color: "#5a8a4a" },
  tokenCard: {
    padding: 12, gap: 2, backgroundColor: "#fffcf8", borderRadius: 10, borderWidth: 1, borderColor: "rgba(220,200,180,0.5)",
  },
  tokenName: { fontSize: 14, fontWeight: "700", color: "#4a3f36", flexShrink: 1 },
  badge: { fontSize: 11, fontWeight: "700", paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, overflow: "hidden" },
  badgeRead: { backgroundColor: "#eef3ea", color: "#5a8a4a" },
  badgeWrite: { backgroundColor: "#fbe7e1", color: "#c0564e" },
  revokeText: { fontSize: 13, color: "#c0564e", fontWeight: "600" },
});
