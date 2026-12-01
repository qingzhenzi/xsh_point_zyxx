declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<object, object, unknown>;
  export default component;
}

/** 构建时由 vite.config.ts define 注入（用于 SW 注册 URL 的 cache-busting） */
declare const __BUILD_ID__: string;
