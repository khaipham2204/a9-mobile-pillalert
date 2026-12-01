import type { RootStackParamList } from "@/types/navigation";
import { createNavigationContainerRef } from "@react-navigation/native";

export const navigationRef = createNavigationContainerRef<RootStackParamList>();

// ---- OVERLOADS ----

// Case: No params
export function navigate<RouteName extends keyof RootStackParamList>(
  name: RouteName,
): void;

// Case: With params
export function navigate<RouteName extends keyof RootStackParamList>(
  name: RouteName,
  params: RootStackParamList[RouteName],
): void;

// ---- IMPLEMENTATION ----
export function navigate<RouteName extends keyof RootStackParamList>(
  name: RouteName,
  params?: RootStackParamList[RouteName],
) {
  if (navigationRef.isReady()) {
    // `pop`: go BACK to the screen when it is already in the stack. Without it
    // React Navigation 7 pushes a second copy: connecting from "Connect your
    // pillbox" stacked a new Tabs (a second Home) on top of a still-mounted
    // device screen, whose Bluetooth alerts then popped up over Today.
    navigationRef.navigate(name as any, params as any, { pop: true });
  }
}
