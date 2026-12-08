// 最外層的版面：決定 App 有哪些「頁面堆疊」
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { CustomerProvider } from '../src/context/CustomerContext';

export default function RootLayout() {
  return (
    <CustomerProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="register" />
        <Stack.Screen name="reset-password" />
        <Stack.Screen name="setup-profile" options={{ gestureEnabled: false }} />
        <Stack.Screen name="terms" options={{ presentation: 'modal' }} />
        <Stack.Screen name="onboarding" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="customer/[id]" />
        <Stack.Screen name="customer-section" />
        <Stack.Screen name="customer-edit" options={{ presentation: 'modal' }} />
        <Stack.Screen name="customer-list/[status]" />
        <Stack.Screen name="followups" />
        <Stack.Screen name="recordings" />
        <Stack.Screen name="calendar" />
        <Stack.Screen name="todo-add" options={{ presentation: 'modal' }} />
        <Stack.Screen name="summary" />
        <Stack.Screen name="revisit" />
        <Stack.Screen name="record/pick" options={{ presentation: 'transparentModal', animation: 'fade' }} />
        <Stack.Screen name="record/live" options={{ presentation: 'fullScreenModal', gestureEnabled: false }} />
        <Stack.Screen name="record/analyzing" options={{ gestureEnabled: false }} />
        <Stack.Screen name="record/review" options={{ gestureEnabled: false }} />
        <Stack.Screen name="record/new-customer" options={{ gestureEnabled: false }} />
        <Stack.Screen name="transcript" />
        <Stack.Screen name="add-customer" options={{ presentation: 'modal' }} />
        <Stack.Screen name="consent" options={{ presentation: 'modal' }} />
        <Stack.Screen name="privacy" />
        <Stack.Screen name="vocabulary" />
        <Stack.Screen name="crm" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="profile-edit" />
      </Stack>
    </CustomerProvider>
  );
}
