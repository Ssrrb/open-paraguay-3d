/// <reference types="vite/client" />

declare global {
  interface Scheduler {
    yield?: () => Promise<void>;
  }
  var scheduler: Scheduler | undefined;
}

export {};
