import { uiText, setLanguage, type Language } from "./language.ts";
import { makePdf } from "./pdf";
import fontPath from "@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-400-normal.woff?url";
self.onmessage = async (
  e: MessageEvent<{ body: string; locale: Language }>,
) => {
  try {
    setLanguage(e.data.locale);
    const response = await fetch(fontPath);
    if (!response.ok) throw Error(uiText("无法加载内置中文字体"));
    const bytes = await makePdf(
      e.data.body,
      new Uint8Array(await response.arrayBuffer()),
    );
    self.postMessage({ bytes }, { transfer: [bytes.buffer] });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
