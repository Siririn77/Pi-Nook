// Auto-generated locale registry. Add keys to en.ts first, then every built-in locale.
import type { BuiltinLocaleId } from "../lib/locale-spec";
import en from "./en";
import zh_CN from "./zh-CN";
import hi from "./hi";
import es from "./es";
import fr from "./fr";
import ar from "./ar";
import pt_BR from "./pt-BR";
import ru from "./ru";
import bn from "./bn";
import ur from "./ur";
import id from "./id";
import de from "./de";

export type TranslationKey = keyof typeof en;

export const BUILTIN_STRINGS: Record<string, Record<string, string>> = {
  "en": en,
  "zh-CN": zh_CN,
  "hi": hi,
  "es": es,
  "fr": fr,
  "ar": ar,
  "pt-BR": pt_BR,
  "ru": ru,
  "bn": bn,
  "ur": ur,
  "id": id,
  "de": de,
};

export const BASE_STRINGS: Record<string, string> = en as unknown as Record<string, string>;
