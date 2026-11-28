/**
 * Clinical design tokens for places that need raw values (icons, native
 * headers). Mirrors the Tailwind palette in tailwind.config.js.
 */
export const C = {
  canvas: "#F4F6F8",
  surface: "#FFFFFF",
  rule: "#DCE1E7",
  ink: "#1B2530",
  ink2: "#4B5563",
  ink3: "#7C8693",
  brand: "#0A5BA8",
  brandDeep: "#084A89",
  ok: "#1D7A46",
  danger: "#B42318",
} as const;

export const FONT = {
  regular: "IBMPlexSans_400Regular",
  medium: "IBMPlexSans_500Medium",
  semibold: "IBMPlexSans_600SemiBold",
} as const;

/** Dose times are told apart by name and clock time, not by colour. */
export const SLOT_NAMES = ["Morning", "Noon", "Evening"] as const;
