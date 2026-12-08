import { useEffect } from 'react'
import { DefaultTheme, NavigationContainer, StackActions, createNavigationContainerRef, type Theme as NavTheme } from '@react-navigation/native'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { useColorScheme } from 'react-native'
import { setNavigationAdapter, syncNativeRoutes, useNavigation, type RootParamList, type RouteName } from './navigation'
import { useTheme } from './theme'
import { QuotaScreen } from './components/quota'
import { AgentScreen, AgentsScreen } from './screens/AgentsScreen'
import { ChatScreen } from './screens/ChatScreen'
import { ComputersScreen } from './screens/ComputersScreen'
import { ConversationsScreen } from './screens/ConversationsScreen'
import { DelegationsScreen } from './screens/DelegationsScreen'
import { HandoffScreen } from './screens/HandoffScreen'
import { NewConversationScreen } from './screens/NewConversationScreen'
import { NewTaskScreen } from './screens/NewTaskScreen'
import { PairScreen } from './screens/PairScreen'
import { RoutineScreen } from './screens/RoutineScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { TaskScreen } from './screens/TaskScreen'
import { TasksScreen } from './screens/TasksScreen'

type Props<K extends RouteName> = NativeStackScreenProps<RootParamList, K>

const Stack = createNativeStackNavigator<RootParamList>()
const navigationRef = createNavigationContainerRef<RootParamList>()

function PairRoute({ route }: Props<'pair'>) {
  const current = useNavigation((state) => state.stack.at(-1))
  return <PairScreen key={route.key} route={current?.name === 'pair' ? current : { name: 'pair', link: route.params?.link }} />
}

function RoutineRoute({ route }: Props<'routine'>) { return <RoutineScreen id={route.params.id} /> }
function ChatRoute({ route }: Props<'chat'>) { return <ChatScreen id={route.params.id} /> }
function DelegationsRoute({ route }: Props<'delegations'>) { return <DelegationsScreen id={route.params.id} /> }
function AgentRoute({ route }: Props<'agent'>) { return <AgentScreen id={route.params.id} /> }
function HandoffRoute({ route }: Props<'handoff'>) { return <HandoffScreen id={route.params.id} /> }
function QuotaRoute({ route }: Props<'quota'>) { return <QuotaScreen target={route.params.target} /> }
function TaskRoute({ route }: Props<'task'>) { return <TaskScreen id={route.params.id} /> }
function SettingsRoute({ route }: Props<'settings'>) { return <SettingsScreen app={route.params?.app ?? false} /> }

function sync(): void {
  syncNativeRoutes(navigationRef.getState()?.routes.map((route) => ({ key: route.key, name: route.name, params: route.params as Record<string, unknown> | undefined })) ?? [])
}

// React Navigation's action types cannot express the dynamic route union its screens share.
function installAdapter(): void {
  setNavigationAdapter({
    push: (name, params) => navigationRef.dispatch(StackActions.push(name, params)),
    goBack: () => {
      if (!navigationRef.isReady() || !navigationRef.canGoBack()) return false
      navigationRef.goBack()
      return true
    },
    reset: (routes) => navigationRef.reset({ index: routes.length - 1, routes: routes.map((each) => ({ name: each.name, params: each.params })) })
  })
}

export function NativeNavigator() {
  const theme = useTheme()
  const dark = useColorScheme() === 'dark'
  useEffect(() => () => setNavigationAdapter(null), [])
  const navTheme: NavTheme = {
    ...DefaultTheme,
    dark,
    colors: { ...DefaultTheme.colors, background: theme.bg, card: theme.bg, text: theme.text, border: theme.border, primary: theme.accent, notification: theme.accent }
  }
  return (
    <NavigationContainer ref={navigationRef} theme={navTheme} onReady={() => { installAdapter(); sync() }} onStateChange={sync}>
      <Stack.Navigator screenOptions={{ headerShown: false, animation: 'default', gestureEnabled: true, contentStyle: { backgroundColor: theme.bg } }}>
        <Stack.Screen name="computers" component={ComputersScreen} />
        <Stack.Screen name="pair" component={PairRoute} />
        <Stack.Screen name="conversations" component={ConversationsScreen} />
        <Stack.Screen name="routine" component={RoutineRoute} />
        <Stack.Screen name="chat" component={ChatRoute} />
        <Stack.Screen name="delegations" component={DelegationsRoute} />
        <Stack.Screen name="agents" component={AgentsScreen} />
        <Stack.Screen name="agent" component={AgentRoute} />
        <Stack.Screen name="handoff" component={HandoffRoute} />
        <Stack.Screen name="new" component={NewConversationScreen} />
        <Stack.Screen name="quota" component={QuotaRoute} />
        <Stack.Screen name="tasks" component={TasksScreen} />
        <Stack.Screen name="task" component={TaskRoute} />
        <Stack.Screen name="newTask" component={NewTaskScreen} />
        <Stack.Screen name="settings" component={SettingsRoute} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}
