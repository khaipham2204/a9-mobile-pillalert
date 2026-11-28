import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { DefaultTheme, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import "react-native-reanimated";

import { GluestackUIProvider } from "./components/ui/gluestack-ui-provider";
import "./global.css";

import {
  AtkinsonHyperlegible_400Regular,
  AtkinsonHyperlegible_700Bold,
  useFonts,
} from "@expo-google-fonts/atkinson-hyperlegible";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { Dimensions, Image, View } from "react-native";
import { HapticTab } from "./components/haptic-tab";
import { DISCLAIMER_KEY } from "./constants/theme";
import { INK, INK_FAINT, LINE, PAPER, PINE } from "./constants/slots";
import BleDevicesScreen from "./screens/ble-devices";
import CameraScreen from "./screens/camera";
import HomeScreen from "./screens/home";
import SettingsScreen from "./screens/settings";

import { DisclaimerModal } from "./components/home/DisclamerModel";
import { useBluetoothStore } from "./store/bluetoothStore";
import { storage } from "./store/storage";
import { RootStackParamList, TabParamList } from "./types/navigation";
import { navigationRef } from "./utils/NavigationService";

// Giữ splash native hiển thị cho tới khi ta chủ động ẩn.
// PHẢI gọi ở global scope (không await, không đặt trong component).
SplashScreen.preventAutoHideAsync();

// The redesign is a light, paper-and-ink interface on every phone setting.
const NAV_THEME = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: PINE,
    background: PAPER,
    card: PAPER,
    text: INK,
    border: LINE,
  },
};

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<TabParamList>();

function TabNavigator() {
  const init = useBluetoothStore((s) => s.init);
  useEffect(() => init(), [init]);

  return (
    <Tab.Navigator
      screenOptions={{
        tabBarActiveTintColor: PINE,
        tabBarInactiveTintColor: INK_FAINT,
        tabBarStyle: {
          backgroundColor: "#FFFFFF",
          borderTopColor: LINE,
        },
        tabBarLabelStyle: {
          fontFamily: "AtkinsonHyperlegible_700Bold",
          fontSize: 13,
        },
        headerShown: false,
        tabBarButton: HapticTab,
      }}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{
          title: "Today",
          tabBarIcon: ({ color }) => (
            <MaterialIcons size={28} name="today" color={color} />
          ),
        }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsScreen}
        options={{
          title: "Settings",
          tabBarIcon: ({ color }) => (
            <MaterialIcons size={28} name="settings" color={color} />
          ),
        }}
      />
    </Tab.Navigator>
  );
}

export default function App() {
  const [showDisclaimer, setShowDisclaimer] = useState(
    () => !storage.getBoolean(DISCLAIMER_KEY),
  );
  const [appIsReady, setAppIsReady] = useState(false);
  // A missing font must never block the app: fall back to the system face.
  const [fontsLoaded, fontError] = useFonts({
    AtkinsonHyperlegible_400Regular,
    AtkinsonHyperlegible_700Bold,
  });

  const handleAgree = () => {
    storage.set(DISCLAIMER_KEY, true);
    setShowDisclaimer(false);
  };

  useEffect(() => {
    async function prepare() {
      try {
        // TODO: thay bằng logic thật: load font, init Bluetooth, check permission...
        await new Promise((resolve) => setTimeout(resolve, 1500));
      } finally {
        setAppIsReady(true);
      }
    }
    prepare();
  }, []);

  // Ẩn splash NATIVE (icon nhỏ) ngay khi custom splash JS đã render xong,
  // không đợi tới lúc app thật sẵn sàng -> icon nhỏ chỉ lóe lên rất ngắn.
  const onCustomSplashLayout = useCallback(() => {
    SplashScreen.hideAsync();
  }, []);

  if (!appIsReady || (!fontsLoaded && !fontError)) {
    const { width, height } = Dimensions.get("window");
    return (
      <View
        style={{ flex: 1, backgroundColor: "#020B1C" }}
        onLayout={onCustomSplashLayout}
      >
        <Image
          // Kiểm tra kỹ đường dẫn này khớp với vị trí file thật trong project của bạn
          source={require("./assets/images/splashfull.png")}
          style={{ width, height }}
          resizeMode="stretch"
        />
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {/* Dark icons: every screen sits on the light paper background */}
      <StatusBar style="dark" />
      <GluestackUIProvider mode="dark">
        <NavigationContainer
          ref={navigationRef}
          theme={NAV_THEME}
        >
          <Stack.Navigator
            screenOptions={{
              animation: "slide_from_right",
            }}
          >
            <Stack.Screen
              name="Tabs"
              component={TabNavigator}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="BleDevices"
              component={BleDevicesScreen}
              options={{
                title: "Connect your pillbox",
                headerStyle: { backgroundColor: "#F6F8F7" },
                headerTintColor: "#1B2A33",
                headerShadowVisible: false,
                headerTitleStyle: { fontFamily: "AtkinsonHyperlegible_700Bold" },
              }}
            />
            <Stack.Screen
              name="Camera"
              component={CameraScreen}
              options={{
                headerShown: false,
                animation: "slide_from_bottom",
              }}
            />
          </Stack.Navigator>
        </NavigationContainer>
        <DisclaimerModal visible={showDisclaimer} onAgree={handleAgree} />
      </GluestackUIProvider>
    </View>
  );
}
