/**
 * Inicio, Novedades and Biblioteca: kept alive side by side, so switching
 * between them is instant (no screen is built again). The tab bar is our own
 * (TabBar's BottomDock, drawn by each screen); Buscar and Salas are stack
 * screens because they also open from elsewhere.
 */
import { Tabs } from 'expo-router';

export default function TabsLayout() {
  return (
    <Tabs
      tabBar={() => null}
      backBehavior="firstRoute"
      // Hidden tabs stay in place (invisible, frozen): showing one again costs no rebuild of its views.
      detachInactiveScreens={false}
      screenOptions={{
        headerShown: false,
        // Instant: the fade between two live tabs dropped a quarter of its frames.
        animation: 'none',
        lazy: true,
        // A hidden tab stops rendering until you come back.
        freezeOnBlur: true,
        sceneStyle: { backgroundColor: 'transparent' },
      }}
    >
      <Tabs.Screen name="index" />
      <Tabs.Screen name="novedades" />
      <Tabs.Screen name="biblioteca" />
    </Tabs>
  );
}
