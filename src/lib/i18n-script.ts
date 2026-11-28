import type { UiLanguage } from "../types";

/**
 * 字符型“逆天语言”只做字形转写：界面先取英文基准，再把拉丁字母换成目标文字。
 * 这样不依赖系统是否装了对应字体，也不把正文顺序倒过来。
 */
export const SCRIPT_LANGUAGES = [
  "grc",
  "cune",
  "runes",
  "ogham",
  "coptic",
  "gothic",
  "deseret",
  "shavian",
  "tifinagh",
  "cherokee",
  "nushu",
  "hiero",
  "braille",
] as const;

export type ScriptLanguage = (typeof SCRIPT_LANGUAGES)[number];

const SCRIPT_SET = new Set<string>(SCRIPT_LANGUAGES);

export function isScriptLanguage(lang: UiLanguage): lang is ScriptLanguage {
  return SCRIPT_SET.has(lang);
}

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const MAPS: Record<ScriptLanguage, string> = {
  // 古希腊语：多调希腊字母（字体随系统，Noto/Segoe 均可显示）。
  grc: "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ",
  // 楔形文字：Unicode Cuneiform 区段的 26 个真实字符，随包携带 Noto Sans Cuneiform。
  cune: "𒀀𒀁𒀂𒀃𒀄𒀅𒀆𒀇𒀈𒀉𒀊𒀋𒀌𒀍𒀎𒀏𒀐𒀑𒀒𒀓𒀔𒀕𒀖𒀗𒀘𒀙",
  runes: "ᚨᛒᚲᛞᛖᚠᚷᚺᛁᛃᚲᛚᛗᚾᛟᛈᚲᚱᛋᛏᚢᚢᚹᛪᛃᛉ",
  ogham: "ᚐᚁᚉᚇᚓᚃᚌᚆᚔᚔᚊᚂᚋᚅᚑᚚᚊᚏᚄᚈᚒᚃᚃᚙᚔᚎ",
  coptic: "ⲀⲂⲤⲆⲈⲊⲌⲎⲐⲒⲔⲖⲘⲚⲞⲠⲢⲤⲦⲨⲪⲬⲮⲰϢϤ",
  gothic: "𐌰𐌱𐌲𐌳𐌴𐌵𐌶𐌷𐌸𐌹𐌺𐌻𐌼𐌽𐌾𐌿𐍀𐍁𐍂𐍃𐍄𐍅𐍆𐍇𐍈𐍉",
  deseret: "𐐀𐐁𐐂𐐃𐐄𐐅𐐆𐐇𐐈𐐉𐐊𐐋𐐌𐐍𐐎𐐏𐐐𐐑𐐒𐐓𐐔𐐕𐐖𐐗𐐘𐐙",
  shavian: "𐑨𐑚𐑒𐑛𐑧𐑓𐑜𐑣𐑦𐑡𐑒𐑤𐑥𐑯𐑪𐑐𐑹𐑕𐑑𐑵𐑝𐑢𐑦𐑒𐑳𐑟",
  tifinagh: "ⴰⴱⴲⴳⴴⴵⴶⴷⴸⴹⴺⴻⴼⴽⴾⴿⵀⵁⵂⵃⵄⵅⵆⵇⵈⵉ",
  cherokee: "ᎠᎡᎢᎣᎤᎥᎦᎧᎨᎩᎪᎫᎬᎭᎮᎯᎰᎱᎲᎳᎴᎵᎶᎷᎸᎹ",
  nushu: "𛅰𛅱𛅲𛅳𛅴𛅵𛅶𛅷𛅸𛅹𛅺𛅻𛅼𛅽𛅾𛅿𛆀𛆁𛆂𛆃𛆄𛆅𛆆𛆇𛆈𛆉",
  hiero: "𓀀𓀁𓀂𓀃𓀄𓀅𓀆𓀇𓀈𓀉𓀊𓀋𓀌𓀍𓀎𓀏𓀐𓀑𓀒𓀓𓀔𓀕𓀖𓀗𓀘𓀙",
  braille: "⠁⠃⠉⠙⠑⠋⠛⠓⠊⠚⠅⠇⠍⠝⠕⠏⠟⠗⠎⠞⠥⠧⠺⠭⠽⠵",
};

const LETTER = new Map<string, string>();
const GLYPHS = new Map<ScriptLanguage, string[]>();
for (const lang of SCRIPT_LANGUAGES) {
  const map = MAPS[lang];
  const glyphs = Array.from(map);
  GLYPHS.set(lang, glyphs);
  for (let i = 0; i < UPPER.length; i += 1) {
    const glyph = glyphs[i] ?? UPPER[i];
    LETTER.set(`${lang}:${UPPER[i]}`, glyph);
    LETTER.set(`${lang}:${UPPER[i].toLowerCase()}`, glyph);
  }
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff\u{30000}-\u{3134f}]/u;

/** 保留占位符、数字与标点，只换字母；不反转顺序。
 *  没有英文词条的中文（旧文案、用户自定义名）也逐字落到目标字符表里，
 *  否则选“楔形文字”后界面会一半楔形一半汉字。这里只是字形转写，不是翻译。 */
export function scriptText(lang: ScriptLanguage, text: string): string {
  const glyphs = GLYPHS.get(lang) ?? [];
  const parts = text.split(/(\{[a-zA-Z0-9_]+\})/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      let out = "";
      for (const ch of part) {
        const mapped = LETTER.get(`${lang}:${ch}`);
        if (mapped) {
          out += mapped;
          continue;
        }
        if (glyphs.length && CJK.test(ch)) {
          // 用码位做稳定哈希：同一个汉字每次落到同一个字形，刷新不会乱跳。
          let hash = 0;
          for (const unit of Array.from(ch)) hash = (hash * 131 + (unit.codePointAt(0) ?? 0)) % 104729;
          out += glyphs[hash % glyphs.length];
          continue;
        }
        out += ch;
      }
      return out;
    })
    .join("");
}
