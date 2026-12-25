// 通信の待ち時間の上限と、「圏外」の見分け

export class NetworkTimeoutError extends Error {
  code = "network-timeout";
  constructor() {
    super("通信が時間内に終わりませんでした");
    this.name = "NetworkTimeoutError";
  }
}

/** ms 以内に終わらなければ NetworkTimeoutError にする（元の処理は止まらない） */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new NetworkTimeoutError()), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err: unknown) => { clearTimeout(timer); reject(err); }
    );
  });
}

const NETWORK_ERROR_CODES = ["unavailable", "network-timeout", "auth/network-request-failed"];

/** 電波が届かないための失敗か（待って送り直せば直る） */
export function isNetworkError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && NETWORK_ERROR_CODES.includes(code);
}
