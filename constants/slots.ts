/**
 * Visual identity of each dose time. Every screen that shows a slot uses the
 * same colour so "evening" always looks like evening: strong colour only for
 * stripes / dots, text always in the dark `ink` shade on the light `wash`.
 *
 * Class names are written out in full so NativeWind can see them at build time.
 */
export type SlotTheme = {
  name: string;
  icon: "wb-twilight" | "wb-sunny" | "nights-stay";
  color: string;
  ink: string;
  wash: string;
  stripe: string; // bg-* strong colour
  washBg: string; // bg-* light colour
  inkText: string; // text-* dark colour
};

export const SLOT_THEMES: SlotTheme[] = [
  {
    name: "Morning",
    icon: "wb-twilight",
    color: "#C9821F",
    ink: "#6B4208",
    wash: "#FBEFD9",
    stripe: "bg-dawn",
    washBg: "bg-dawn-wash",
    inkText: "text-dawn-ink",
  },
  {
    name: "Noon",
    icon: "wb-sunny",
    color: "#2F7FB8",
    ink: "#13466B",
    wash: "#E1EEF8",
    stripe: "bg-noon",
    washBg: "bg-noon-wash",
    inkText: "text-noon-ink",
  },
  {
    name: "Evening",
    icon: "nights-stay",
    color: "#5A4C9C",
    ink: "#2F2560",
    wash: "#EAE7F5",
    stripe: "bg-dusk",
    washBg: "bg-dusk-wash",
    inkText: "text-dusk-ink",
  },
];

export const INK = "#1B2A33";
export const INK_SOFT = "#4E5F69";
export const INK_FAINT = "#8A989F";
export const PINE = "#1F5C4E";
export const PAPER = "#F6F8F7";
export const LINE = "#DCE3E0";
