import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { getDateKey } from "../utils/helpers";

/** 今日の日付（YYYY-MM-DD）。開いたまま0時を過ぎたとき・アプリに戻ったときに更新する */
export function useTodayKey(): string {
  const [todayKey, setTodayKey] = useState(() => getDateKey(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const check = (): void => {
      clearTimeout(timer);
      const now = new Date();
      setTodayKey(getDateKey(now));
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      timer = setTimeout(check, next.getTime() - now.getTime());
    };
    check();
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") check(); });
    return () => { clearTimeout(timer); sub.remove(); };
  }, []);
  return todayKey;
}
