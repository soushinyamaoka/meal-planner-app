import { useEffect, useRef } from "react";
import { BackHandler } from "react-native";

// Android の「戻る」操作。開いている画面のうち、いちばん内側のものだけに効かせる。
// （BackHandler は後から登録した方が先に呼ばれるが、React では外側の部品が後に登録されるため、深さで順番を決める）
// <Modal> を開いている間は、その Modal の onRequestClose が呼ばれ、ここには来ない。
type Entry = { depth: number; run: () => void };
const entries: Entry[] = [];
let subscription: { remove: () => void } | null = null;

function handleBack(): boolean {
  const top = entries.reduce<Entry | null>((best, entry) => (!best || entry.depth >= best.depth ? entry : best), null);
  if (!top) return false; // 何も開いていなければ、今までどおりアプリから抜ける
  top.run();
  return true;
}

/** 戻る操作の深さ。数字の大きい方を先に閉じる */
export const BACK_TAB = 0;
export const BACK_SCREEN = 1;
export const BACK_INNER = 2;

/** active の間だけ、「戻る」で onBack を呼ぶ */
export function useBack(active: boolean, onBack: () => void, depth: number = BACK_SCREEN): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { depth, run: () => onBackRef.current() };
    entries.push(entry);
    subscription ??= BackHandler.addEventListener("hardwareBackPress", handleBack);
    return () => {
      entries.splice(entries.indexOf(entry), 1);
      if (entries.length === 0) { subscription?.remove(); subscription = null; }
    };
  }, [active, depth]);
}
