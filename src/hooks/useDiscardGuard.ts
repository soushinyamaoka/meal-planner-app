import { MutableRefObject, useEffect, useRef } from "react";
import { Alert } from "react-native";

export type DirtyRef = MutableRefObject<boolean>;

/** 入力があれば、確認してから進む（入力が無ければすぐ進む） */
export function confirmDiscard(dirtyRef: DirtyRef, onDiscard: () => void): void {
  if (!dirtyRef.current) { onDiscard(); return; }
  Alert.alert("入力した内容を破棄しますか？", "まだ保存していません。", [
    { text: "入力を続ける", style: "cancel" },
    { text: "破棄する", style: "destructive", onPress: onDiscard },
  ]);
}

/** 入力フォームを開く側: 入力があれば、確認してから閉じる */
export function useDiscardGuard(onClose: () => void): { dirtyRef: DirtyRef; guardedClose: () => void } {
  const dirtyRef = useRef(false);
  return { dirtyRef, guardedClose: () => confirmDiscard(dirtyRef, onClose) };
}

/** 入力フォームの側: 開いたときから内容が変わったかを知らせる */
export function useReportDirty(dirtyRef: DirtyRef, values: unknown[]): void {
  const current = JSON.stringify(values);
  const initialRef = useRef(current);
  useEffect(() => { dirtyRef.current = current !== initialRef.current; }, [current, dirtyRef]);
  useEffect(() => () => { dirtyRef.current = false; }, [dirtyRef]);
}
