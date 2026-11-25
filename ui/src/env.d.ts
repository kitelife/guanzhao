/// <reference types="vite/client" />

import type { GuanzhaoAPI } from "@guanzhao/protocol";

declare global {
  interface Window {
    guanzhao: GuanzhaoAPI;
  }
}

export {};
