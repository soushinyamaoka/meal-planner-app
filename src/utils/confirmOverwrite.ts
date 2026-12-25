import { Alert } from "react-native";

/** 編集中に相手も同じ項目を変えていたら、確認してから保存する（ぶつかっていなければすぐ保存する） */
export function confirmOverwrite(conflicts: string[], onSave: () => void): void {
  if (conflicts.length === 0) { onSave(); return; }
  Alert.alert(
    "上書きしますか？",
    `編集している間に、他の人が「${conflicts.join("」「")}」を変更しています。保存すると、あなたの内容で上書きします。`,
    [
      { text: "編集に戻る", style: "cancel" },
      { text: "上書きする", style: "destructive", onPress: onSave },
    ]
  );
}
