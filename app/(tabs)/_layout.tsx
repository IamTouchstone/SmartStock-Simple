import { Tabs } from 'expo-router';
import { Image, StyleSheet, View, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEffect } from 'react';
import { requestNotificationPermission } from '../../services/alertsService';

export default function TabsLayout() {
  const insets = useSafeAreaInsets();

  useEffect(() => { requestNotificationPermission(); }, []);

  return (
    <View style={styles.container}>
      <Tabs
        id="tabs"
        backBehavior="history"
        screenOptions={{
          headerShown: true,
          headerTitle: () => (
            <Image source={require('../../assets/images/logo-horizontal-light.png')} style={styles.logo} resizeMode="contain" />
          ),
          headerStyle: { backgroundColor: '#0B3B2E' },
          headerTintColor: '#FDF6E9',
          tabBarStyle: {
            backgroundColor: '#0B3B2E',
            borderTopWidth: 0,
            height: 68 + insets.bottom,
            paddingBottom: insets.bottom > 0 ? insets.bottom : 8,
            paddingTop: 8,
          },
          tabBarActiveTintColor: '#FDF6E9',
          tabBarInactiveTintColor: '#8AA99B',
          tabBarLabelStyle: { fontSize: 11, fontWeight: '600', marginTop: 2 },
          tabBarHideOnKeyboard: true,
        }}
      >
        <Tabs.Screen
          name="dashboard"
          options={{
            title: 'Dashboard',
            tabBarLabel: 'Home',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'home' : 'home-outline'} size={24} color={focused ? '#FDF6E9' : '#8AA99B'} />
            ),
          }}
        />
        <Tabs.Screen
          name="inventory"
          options={{
            title: 'Inventory',
            tabBarLabel: 'Stock',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'cube' : 'cube-outline'} size={24} color={focused ? '#FDF6E9' : '#8AA99B'} />
            ),
          }}
        />
        {/* CENTRE - POS, raised like OPay */}
        <Tabs.Screen
          name="pos"
          options={{
            title: 'POS',
            tabBarLabel: 'Sell',
            tabBarIcon: ({ focused }) => (
              <View style={styles.centerBtn}>
                <Ionicons name="calculator" size={28} color="#0B3B2E" />
              </View>
            ),
          }}
        />
        <Tabs.Screen
          name="agent"
          options={{
            title: 'Agent',
            tabBarLabel: 'Agent',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'chatbubble-ellipses' : 'chatbubble-ellipses-outline'} size={24} color={focused ? '#FDF6E9' : '#8AA99B'} />
            ),
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Profile',
            tabBarLabel: 'Me',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'person' : 'person-outline'} size={24} color={focused ? '#FDF6E9' : '#8AA99B'} />
            ),
          }}
        />

        {/* Hidden - reachable from Home Quick Actions + Me menu, NOT bottom bar.
            Note: In Expo Router 58+, href:null sets hidden:true which redirects away on focus;
            hide via tabBarItemStyle + tabBarButton so push('/add-item') etc. remain navigable. */}
        <Tabs.Screen name="orders" options={{ title: 'Orders', tabBarItemStyle: { display: 'none' }, tabBarButton: () => null }} />
        <Tabs.Screen name="shelf" options={{ title: 'Shelf Display', tabBarItemStyle: { display: 'none' }, tabBarButton: () => null }} />
        <Tabs.Screen name="requests" options={{ title: 'Requests', tabBarItemStyle: { display: 'none' }, tabBarButton: () => null }} />
        <Tabs.Screen name="add-item" options={{ title: 'Add Item', tabBarItemStyle: { display: 'none' }, tabBarButton: () => null }} />
        <Tabs.Screen name="index" options={{ href: null }} />
        <Tabs.Screen name="add-request" options={{ tabBarItemStyle: { display: 'none' }, tabBarButton: () => null }} />
        <Tabs.Screen name="expiry-history" options={{ title: 'Expiry History', tabBarItemStyle: { display: 'none' }, tabBarButton: () => null }} />
        <Tabs.Screen name="market" options={{ title: 'Market Buy', tabBarItemStyle: { display: 'none' }, tabBarButton: () => null }} />
      </Tabs>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  logo: { width: 160, height: 42, marginLeft: 4 },
  centerBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#F59E0B',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -22,
    borderWidth: 4,
    borderColor: '#0B3B2E',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 6,
  },
});