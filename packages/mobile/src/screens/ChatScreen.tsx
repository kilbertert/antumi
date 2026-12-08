import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, ActivityIndicator, FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useKeyboardState, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import * as DocumentPicker from 'expo-document-picker'
import { File as ExpoFile } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import { ArrowUp, ChevronDown, MessageSquare, Plus, SlidersHorizontal, Square, Users, X } from 'lucide-react-native'
import { MAX_ATTACHMENT_BYTES, MAX_CHAT_FILES, MAX_CHAT_IMAGES, agentQuestionCallIds, chatItemKey, formatTokens, isSubagent, type ChatContextUse, type ChatItem, type ChatOption, type Conversation } from '@antumi/protocol'
import {
  ApprovalDock, AssistantText, ChatFileCard, ChatImageView, ChatNotice, NoticeLine, ProjectRoots, QuestionDock, ReasoningLine, RequestLine, TodosCard, ToolGroup, TurnEnd, TurnHead, UsageLimitLine, UserMessage,
  WorkingLine, type Tool
} from '../components/chat'
import { ComposerInput, expandSaved, useSavedCommands } from '../components/ComposerInput'
import { CallerQuestionsDock, DelegationQuestions, HandedOutContext, TaskReviews, WaitersDock, useHandedOut } from '../components/handed-out'
import { ChoiceList, Sheet } from '../components/sheet'
import { EmptyState, IconButton, Muted, Screen, confirmTap, tap } from '../components/ui'
import { t } from '../i18n'
import { ProviderChoice, useStartOptions } from '../components/pickers'
import { switchProvider } from '../session'
import { agentName, effortName, modeName, where } from '../labels'
import { pop, push, useNavigation } from '../navigation'
import { canHandOff, canOperate, cancelQueued, computerOf, EMPTY_DRAFT, interrupt, isCurrentPairing, loadOlder, releaseQueued, restoreDelivery, synchronizeDelivery, submitDraft, setDraft, setDraftText, setOption, unwatch, uploadFile, uploadImage, useSession, viewsOnly, watch } from '../session'
import { withDeliveries } from '../chat-deliveries'
import { composerBusy, turnRunning } from '../conversation-actions'
import { memberModeSwitchable, offeredPermissionModes, optionLocks } from '../conversation-options'
import { openRequest } from '../open-request'
import { showingConversation } from '../push'
import { radius, space, type, useTheme } from '../theme'
import { textWithoutUploadedFiles, uploadedFiles } from '../uploaded-files'
import { handOffable } from './HandoffScreen'

type StateItem = Extract<ChatItem, { kind: 'state' }>

async function bytesWithin(file: ExpoFile, limit: number): Promise<Uint8Array | null> {
  const reader = file.readableStream().getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

type Row =
  | { key: string; kind: 'item'; item: ChatItem }
  // solo: a call shown on its own, never joined by the next (one that changed files, a subagent).
  | { key: string; kind: 'tools'; tools: Tool[]; solo: boolean }
  | { key: string; kind: 'turn' }
  | { key: string; kind: 'working' }

// The stage's own state item says which modes, models and efforts it offers now.
function latestState(items: readonly ChatItem[]): StateItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'state') return item
  }
  return null
}

// Where the conversation runs, then how full its context is: by share of the window, or only the
// tokens where the agent reports no window. Tinted as it nears full, at the desktop's thresholds.
function Subtitle({ place, context }: { place: string; context: ChatContextUse | null }) {
  const theme = useTheme()
  const ratio = context?.window ? Math.min(1, context.used / context.window) : null
  const color = ratio === null || ratio < 0.6 ? theme.textMuted : ratio < 0.85 ? theme.waiting : theme.danger
  return (
    <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={1}>
      {place}
      {context ? <> · <Text style={{ color }}>{t('contextUse', { value: ratio === null ? formatTokens(context.used) : `${Math.round(ratio * 100)}%` })}</Text></> : null}
    </Text>
  )
}

// Chat items in reading order as rows: runs of tool calls become one, each turn opens with the
// agent's name, and the working line closes it while the agent is at it.
function rowsOf(items: readonly ChatItem[], working: boolean, docked: ChatItem | null): Row[] {
  const rows: Row[] = []
  let afterUser = true
  for (const item of items) {
    // The open request is answered in the dock; the stream keeps it once it is.
    if (item.kind === 'state' || item === docked) continue
    if (item.kind === 'user') {
      afterUser = true
      rows.push({ key: chatItemKey(item), kind: 'item', item })
      continue
    }
    if (afterUser) {
      rows.push({ key: `turn:${chatItemKey(item)}`, kind: 'turn' })
      afterUser = false
    }
    const last = rows[rows.length - 1]
    if (item.kind === 'tool') {
      // A call with changes, a subagent or pictures stands alone, where nothing folds it away.
      const solo = item.diffs.length > 0 || isSubagent(item.name) || Boolean(item.images?.length)
      if (last?.kind === 'tools' && !last.solo && !solo) last.tools.push(item)
      else rows.push({ key: `tools:${chatItemKey(item)}`, kind: 'tools', tools: [item], solo })
      continue
    }
    rows.push({ key: chatItemKey(item), kind: 'item', item })
  }
  if (working) {
    if (afterUser) rows.push({ key: 'turn:working', kind: 'turn' })
    rows.push({ key: 'working', kind: 'working' })
  }
  return rows
}

function ItemView({ item, conversation }: { item: ChatItem; conversation: Conversation }) {
  switch (item.kind) {
    // Questions its members or tasks asked it read as a row, answered in its place where still open.
    case 'user': return agentQuestionCallIds(item).length > 0 ? <DelegationQuestions item={item} /> : <DeliveryMessage item={item} conversation={conversation} />
    case 'assistant': return <AssistantText text={item.text} />
    case 'reasoning': return <ReasoningLine item={item} />
    case 'approval':
    case 'question': return <RequestLine item={item} />
    case 'notice': return <ChatNotice item={item} conversationId={conversation.id} />
    case 'usageLimit': return <UsageLimitLine item={item} />
    case 'turn': return <TurnEnd item={item} agent={conversation.agent} />
    case 'todos': return <TodosCard item={item} />
    default: return null
  }
}

function DeliveryMessage({ item, conversation }: { item: Extract<ChatItem, { kind: 'user' }>; conversation: Conversation }) {
  const theme = useTheme()
  const delivery = useSession((s) => s.deliveries[conversation.id]?.find((each) => `u:${each.ref}` === item.id))
  return (
    <View style={styles.delivery}>
      <UserMessage item={item} agent={conversation.agent} />
      {delivery ? (
        <View style={styles.deliveryStatus}>
          {delivery.phase === 'sending' ? <ActivityIndicator size="small" color={theme.textMuted} /> : null}
          <Text style={[type.caption, styles.statusText, { color: delivery.phase === 'failed' ? theme.danger : theme.textMuted }]}>
            {t(delivery.phase === 'sending' ? 'messageSending' : delivery.phase === 'sent' ? 'messageSent' : delivery.uncertain ? 'messageFailed' : 'messageNotSent')}
            {delivery.error ? ` · ${delivery.error}` : ''}
          </Text>
          {delivery.phase === 'failed' && canOperate() ? <Pressable accessibilityRole="button" onPress={() => delivery.uncertain ? void synchronizeDelivery(conversation.id, delivery.ref) : restoreDelivery(conversation.id, delivery.ref)}><Text style={[type.caption, { color: theme.accent }]}>{t(delivery.uncertain ? 'syncDelivery' : 'restoreMessage')}</Text></Pressable> : null}
        </View>
      ) : item.delivery === 'undelivered' ? <Text style={[type.caption, { color: theme.danger, textAlign: 'right' }]}>{t('messageNotSent')}</Text> : null}
    </View>
  )
}

function QueuedMessages({ conversation, state, canInsert }: { conversation: Conversation; state: StateItem | null; canInsert: boolean }) {
  const theme = useTheme()
  const queue = state?.queue ?? []
  if (!queue.length) return null
  return (
    <ScrollView style={styles.queue} contentContainerStyle={styles.queueContent} keyboardShouldPersistTaps="handled">
      <Muted>{t('queuedMessages', { count: queue.length })}</Muted>
      {queue.map((entry) => {
        const text = textWithoutUploadedFiles(entry.text, entry.references)
        const files = uploadedFiles(entry.references)
        return (
          <View key={entry.ref} style={styles.queueEntry}>
            <View style={styles.deliveryText}>
              {text ? <Text style={[type.secondary, { color: theme.text }]} numberOfLines={3}>{text}</Text> : null}
              {entry.images.length || files.length ? <View style={styles.attachments}>
                {entry.images.map((image) => <ChatImageView key={image.id} image={image} size={40} />)}
                {files.map((file) => <ChatFileCard key={file.path} file={file} width={180} />)}
              </View> : null}
              {entry.held ? <Muted>{t('queueHeld')}</Muted> : null}
            </View>
            {canOperate() && !conversation.parentConversationId ? <>
              {canInsert ? <Pressable accessibilityRole="button" onPress={() => void releaseQueued(conversation.id, entry.ref, true)}><Text style={[type.caption, { color: theme.accent }]}>{t('insertNow')}</Text></Pressable> : null}
              {entry.held ? <Pressable accessibilityRole="button" onPress={() => void releaseQueued(conversation.id, entry.ref)}><Text style={[type.caption, { color: theme.accent }]}>{t('send')}</Text></Pressable> : null}
              <IconButton icon={X} label={t('cancelQueued')} onPress={() => void cancelQueued(conversation.id, entry.ref)} />
            </> : null}
          </View>
        )
      })}
    </ScrollView>
  )
}

// The agent leads, for a handoff where the chat's agent is the user's to change; what the stage
// offers follows, once it has said.
function OptionsSheet({ conversation, state, handoff, onClose }: { conversation: Conversation; state: StateItem | null; handoff: boolean; onClose: () => void }) {
  const { id, agent } = conversation
  const next = conversation.chatOptions
  // A session outlives its agent process: chat is there only while one is attached to answer.
  const live = conversation.chat !== null
  const pendingOptions = useStartOptions(conversation.providerChangePending ? agent : null, { modelProvider: conversation.modelProvider ?? null })
  const models = conversation.providerChangePending ? pendingOptions?.models ?? [] : state?.models ?? []
  // What the computer reports. No live agent, that is the next start's choices, which it answers
  // at once; a live one reports them with the state it sends, which takes a moment to come back.
  const reportedPermissionMode = (live ? state?.permissionMode : next?.permissionMode ?? state?.permissionMode) ?? null
  const reportedModelId = (conversation.providerChangePending ? next?.model : live ? state?.model : next?.model ?? state?.model) ?? null
  const reportedEffort = (conversation.providerChangePending ? next?.effort : live ? state?.effort : next?.effort ?? (next?.model && next.model !== state?.model ? null : state?.effort)) ?? null
  // A pick shows at once, then gives way as soon as the computer reports a new value, so a slow
  // agent confirmation does not read as a missed tap.
  const [picked, setPicked] = useState<Partial<Record<ChatOption, string>>>({})
  // A change may restart the agent; the rest wait for it rather than race it.
  const [saving, setSaving] = useState(0)
  useEffect(() => {
    setPicked((current) => {
      const rest = { ...current }
      let changed = false
      if (rest.permissionMode !== undefined && rest.permissionMode !== reportedPermissionMode) { delete rest.permissionMode; changed = true }
      if (rest.model !== undefined && rest.model !== reportedModelId) { delete rest.model; changed = true }
      if (rest.effort !== undefined && rest.effort !== reportedEffort) { delete rest.effort; changed = true }
      return changed ? rest : current
    })
  }, [reportedPermissionMode, reportedModelId, reportedEffort])
  const permissionMode = picked.permissionMode ?? reportedPermissionMode
  const modelId = picked.model ?? reportedModelId
  const effort = picked.effort ?? reportedEffort
  const model = models.find((each) => each.id === modelId)
  // What the computer refuses (a task or team sets them) or would only take later.
  const switching = saving > 0
  const memberMode = useSession((s) => memberModeSwitchable(conversation, s.welcome?.features ?? []))
  const locks = optionLocks(conversation, live, switching, memberMode)
  const modes = offeredPermissionModes(conversation, state?.permissionModes ?? [], memberMode)
  const note = locks.note ? t(locks.note) : null
  const pick = (option: ChatOption) => (value: string) => {
    setPicked((current) => ({ ...current, [option]: value }))
    setSaving((count) => count + 1)
    void setOption(id, option, value).then((saved) => {
      setSaving((count) => count - 1)
      // Refused: back to what the computer still reports. A newer pick for it stays.
      if (saved) return
      setPicked((current) => {
        if (current[option] !== value) return current
        const { [option]: _refused, ...rest } = current
        return rest
      })
    })
  }
  return (
    <Sheet title={t('options')} onClose={onClose}>
      {handoff ? (
        <ChoiceList title={t('agent')} choices={[{ value: agent, label: agentName(agent), detail: t('handOffAction') }]} current={null}
          onPick={() => { onClose(); push({ name: 'handoff', id }) }} />
      ) : null}
      {note ? <Muted>{note}</Muted> : null}
      <ProviderChoice agent={agent} value={conversation.modelProvider ?? null}
        disabled={switching || Boolean(conversation.profile || conversation.helperOf || conversation.squadRunId || conversation.parentConversationId || conversation.discussionId || conversation.starting || conversation.archivedAt) || Boolean(conversation.sessionId && conversation.chat?.turn !== 'idle')}
        onChange={(provider) => Alert.alert(t('provider'), t('providerSwitchConfirm'), [{ text: t('back'), style: 'cancel' }, { text: t('switchProvider'), onPress: () => void switchProvider(id, provider) }])} />
      {state ? (
        <>
          <ChoiceList title={t('permissionMode')} choices={modes.map((mode) => ({ value: mode, label: modeName(agent, mode) }))} current={permissionMode} onPick={pick('permissionMode')} disabled={locks.permissionMode} />
          <ChoiceList title={t('model')} choices={models.map((each) => ({ value: each.id, label: each.label, detail: each.description }))} current={modelId} onPick={pick('model')} disabled={locks.model} />
          <ChoiceList title={t('effort')} choices={(model?.efforts ?? []).map((effort) => ({ value: effort, label: effortName(effort) }))} current={effort} onPick={pick('effort')} disabled={locks.model} />
        </>
      ) : null}
    </Sheet>
  )
}

function Composer({ conversation, state, canInsert, onOptions }: { conversation: Conversation; state: StateItem | null; canInsert: boolean; onOptions: () => void }) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  // Over the keyboard, the navigation bar's inset is the keyboard's own.
  const keyboardOpen = useKeyboardState((state) => state.isVisible)
  const { text, images, files = [] } = useSession((s) => s.drafts[conversation.id]) ?? EMPTY_DRAFT
  const supportsFiles = useSession((s) => Boolean(s.welcome?.features.includes('mobile-file-attachments') && s.welcome.features.includes('chat-references')))
  const saved = useSavedCommands(conversation.projectPaths)
  const setText = (next: string) => setDraftText(conversation.id, next)
  const [uploading, setUploading] = useState(false)
  const [adding, setAdding] = useState(false)
  // Only the turn counts: an open delegation, or background work between two turns, leaves a message to start the next one.
  const running = composerBusy(conversation)
  const empty = !text.trim() && images.length === 0 && files.length === 0
  const canSend = !empty && !uploading
  const picking = useRef(false)
  // Before an agent is live, the toolbar shows what the next start will use, which the computer
  // answers at once; while one is, what it reports.
  const chosen = conversation.chatOptions
  const live = conversation.chat !== null
  const modelId = live ? state?.model : chosen?.model ?? state?.model
  const permissionMode = live ? state?.permissionMode : chosen?.permissionMode ?? state?.permissionMode
  const modelLabel = state && modelId ? state.models.find((each) => each.id === modelId)?.label ?? modelId : null
  const chip = [modelLabel, permissionMode ? modeName(conversation.agent, permissionMode) : null].filter(Boolean).join(' · ')
  const pickImage = async () => {
    const computer = computerOf()
    if (!computer || picking.current) return
    if (images.length >= MAX_CHAT_IMAGES) { Alert.alert(t('draftImagesFull', { count: MAX_CHAT_IMAGES })); return }
    picking.current = true
    setUploading(true)
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 0.8 })
      if (picked.canceled || !isCurrentPairing(computer)) return
      const asset = picked.assets[0]
      if (!asset?.base64) { Alert.alert(t('imagePickFailed')); return }
      const uploaded = await uploadImage(asset.base64, computer)
      if (!uploaded || !isCurrentPairing(computer)) return
      const { id, width, height } = uploaded
      setDraft(conversation.id, (draft) => draft.images.length >= MAX_CHAT_IMAGES || draft.images.some((image) => image.id === id)
        ? draft : { ...draft, images: [...draft.images, { id, width, height }] })
    } catch {
      if (isCurrentPairing(computer)) Alert.alert(t('imagePickFailed'))
    } finally {
      picking.current = false
      setUploading(false)
    }
  }
  const pickFile = async () => {
    const computer = computerOf()
    if (!computer || picking.current) return
    picking.current = true
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true })
      if (picked.canceled || !isCurrentPairing(computer)) return
      const room = MAX_CHAT_FILES - (useSession.getState().drafts[conversation.id]?.files?.length ?? 0)
      if (room <= 0) { Alert.alert(t('draftFilesFull', { count: MAX_CHAT_FILES })); return }
      const chosen = picked.assets.slice(0, room)
      if (picked.assets.length > room) Alert.alert(t('draftFilesFull', { count: MAX_CHAT_FILES }))
      setUploading(true)
      for (const asset of chosen) {
        if (!isCurrentPairing(computer)) return
        if ((asset.size ?? 0) > MAX_ATTACHMENT_BYTES) {
          Alert.alert(t('fileTooLarge', { size: `${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB` }))
          continue
        }
        const file = new ExpoFile(asset.uri)
        const bytes = asset.size ? await file.bytes() : await bytesWithin(file, MAX_ATTACHMENT_BYTES)
        if (!bytes || !isCurrentPairing(computer)) {
          if (!bytes && isCurrentPairing(computer)) Alert.alert(t('fileTooLarge', { size: `${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB` }))
          continue
        }
        const uploaded = await uploadFile(bytes, asset.name, conversation.id, computer)
        if (!uploaded || !isCurrentPairing(computer)) continue
        setDraft(conversation.id, (draft) => {
          const current = draft.files ?? []
          if (current.length >= MAX_CHAT_FILES || current.some((each) => each.path === uploaded.path)) return draft
          return { ...draft, files: [...current, uploaded] }
        })
      }
    } catch {
      if (isCurrentPairing(computer)) Alert.alert(t('filePickFailed'))
    } finally {
      picking.current = false
      setUploading(false)
    }
  }
  const chooseAttachment = (kind: string) => {
    setAdding(false)
    // The sheet is a native modal; let it finish closing before opening the system picker.
    setTimeout(() => { void (kind === 'photos' ? pickImage() : pickFile()) }, 250)
  }
  const submit = (steer = false) => {
    if (picking.current || !canSend || (steer && !canInsert)) return
    confirmTap()
    submitDraft(conversation.id, expandSaved(text, saved) ?? undefined, steer)
  }
  return (
    <View style={[styles.composerWrap, { paddingBottom: keyboardOpen ? space.sm : Math.max(insets.bottom, space.sm) }]}>
      <View style={[styles.composer, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        {images.length > 0 || files.length > 0 || uploading ? (
          <View style={styles.attachments}>
            {images.map((image) => (
              <View key={image.id}>
                <ChatImageView image={image} size={56} />
                <Pressable accessibilityLabel={t('close')} onPress={() => setDraft(conversation.id, (draft) => ({ ...draft, images: draft.images.filter((each) => each.id !== image.id) }))} style={[styles.remove, { backgroundColor: theme.text }]}>
                  <X size={11} color={theme.bg} strokeWidth={3} />
                </Pressable>
              </View>
            ))}
            {files.map((file) => (
              <View key={file.path}>
                <ChatFileCard file={file} width={210} />
                <Pressable accessibilityLabel={t('removeFile')} onPress={() => setDraft(conversation.id, (draft) => ({ ...draft, files: (draft.files ?? []).filter((each) => each.path !== file.path) }))} style={[styles.remove, { backgroundColor: theme.text }]}>
                  <X size={11} color={theme.bg} strokeWidth={3} />
                </Pressable>
              </View>
            ))}
            {uploading ? <View style={[styles.uploading, { backgroundColor: theme.raised }]}><ActivityIndicator size="small" color={theme.textMuted} /></View> : null}
          </View>
        ) : null}
        <ComposerInput id={conversation.id} agent={conversation.agent} projects={conversation.projectPaths} commands={state?.commands} saved={saved}
          style={[type.body, styles.input, { color: theme.text }]}
          placeholder={running ? t('queuePlaceholder') : t('messagePlaceholder')}
          placeholderTextColor={theme.text3}
          value={text}
          onChangeText={setText}
          multiline
        />
        <View style={styles.composerBar}>
          <Pressable accessibilityLabel={t(supportsFiles ? 'addAttachment' : 'addImage')} disabled={uploading} onPress={() => { if (supportsFiles) { tap(); setAdding(true) } else void pickImage() }} style={({ pressed }) => [styles.round, { backgroundColor: theme.raised, opacity: uploading ? 0.5 : pressed ? 0.7 : 1 }]}>
            <Plus size={19} color={theme.text} />
          </Pressable>
          {state ? (
            <Pressable onPress={onOptions} style={({ pressed }) => [styles.modelChip, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
              <SlidersHorizontal size={14} color={theme.textMuted} />
              <Text style={[type.caption, styles.chipText, { color: theme.text }]} numberOfLines={1}>{chip || t('options')}</Text>
              <ChevronDown size={14} color={theme.textMuted} />
            </Pressable>
          ) : null}
          {canInsert && canSend ? (
            <Pressable accessibilityRole="button" onPress={() => submit(true)} style={({ pressed }) => [styles.insert, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
              <Text style={[type.caption, { color: theme.accent }]}>{t('insertNow')}</Text>
            </Pressable>
          ) : null}
          {running && empty ? (
            <Pressable accessibilityLabel={t('interrupt')} onPress={() => { confirmTap(); void interrupt(conversation.id) }} style={({ pressed }) => [styles.send, { backgroundColor: theme.text, opacity: pressed ? 0.7 : 1 }]}>
              <Square size={13} color={theme.bg} fill={theme.bg} />
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel={t(running ? 'queueMessage' : 'send')} disabled={!canSend} onPress={() => submit()} style={({ pressed }) => [styles.send, { backgroundColor: canSend ? theme.accent : theme.sunken, opacity: pressed ? 0.75 : 1 }]}>
              <ArrowUp size={19} color={canSend ? theme.accentText : theme.text3} strokeWidth={2.5} />
            </Pressable>
          )}
        </View>
      </View>
      {adding ? (
        <Sheet title={t('addAttachment')} onClose={() => setAdding(false)}>
          <ChoiceList choices={[
            { value: 'photos', label: t('photos'), detail: t('photosHint') },
            { value: 'files', label: t('files'), detail: t('filesHint') }
          ]} current={null} onPick={chooseAttachment} />
        </Sheet>
      ) : null}
    </View>
  )
}

// Padded by the keyboard's height as it is now, the chat reaching the window's bottom edge. The
// library's KeyboardAvoidingView scales the height an opening set out with instead, so a keyboard
// that grows a toolbar while it opens (WeChat's, on some phones) ends up over the composer.
function KeyboardLift({ children }: { children: ReactNode }) {
  const { height } = useReanimatedKeyboardAnimation()
  const lift = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -height.value) }))
  return <Animated.View style={[styles.flex, lift]}>{children}</Animated.View>
}

// Back the way the user came when that was the caller's chat, rather than stacking it again.
function openCaller(id: string): void {
  const { stack } = useNavigation.getState()
  const below = stack[stack.length - 2]
  if (below?.name === 'chat' && below.id === id) pop()
  else if (below?.name === 'delegations' && below.id === id) {
    pop()
    pop()
  }
  else push({ name: 'chat', id })
}

export function ChatScreen({ id }: { id: string }) {
  const theme = useTheme()
  const conversation = useSession((s) => s.conversations[id])
  const chat = useSession((s) => s.chats[id])
  const status = useSession((s) => s.status)
  const delegationsSupported = useSession((s) => s.welcome?.features.includes('mobile-agent-calls') ?? false)
  const focused = useIsFocused()
  const locked = useSession((s) => s.locked)
  const [options, setOptions] = useState(false)
  // A native stack keeps the screens below the top mounted; watch and report only while shown.
  useEffect(() => {
    if (!focused || locked || status !== 'online') return
    void watch(id)
    return () => unwatch(id)
  }, [focused, id, locked, status])
  useEffect(() => {
    if (!focused || locked) return
    showingConversation(id)
    return () => showingConversation(null)
  }, [focused, id, locked])
  const deliveries = useSession((s) => s.deliveries[id])
  const items = useMemo(() => withDeliveries(chat?.items ?? [], deliveries ?? []), [chat?.items, deliveries])
  const request = useMemo(() => openRequest(items), [items])
  const state = useMemo(() => latestState(items), [items])
  // A question asked in passing leaves the agent at work.
  const working = conversation ? turnRunning(conversation) && (!request || (request.kind === 'question' && request.async === true)) : false
  const rows = useMemo(() => rowsOf(items, working, request).reverse(), [items, working, request])
  // A delegated member's chat hands nothing out of its own.
  const handedOut = useHandedOut(id, Boolean(conversation && !conversation.parentConversationId))
  if (!conversation) {
    // Opened from a push, the conversation arrives once the computer is reached.
    return <Screen title={t('appName')} onBack={() => pop()}><Muted>{t(status === 'connecting' ? 'connecting' : 'noConversations')}</Muted></Screen>
  }
  // A delegated member's chat is driven by its caller: here it is only read and its requests answered.
  const caller = conversation.parentConversationId ?? null
  const operate = canOperate()
  const turn = conversation.chat?.turn
  const canInsert = operate && status === 'online' && !caller && !conversation.squadRunId && state?.steerable === true &&
    (turn === 'running' || turn === 'awaiting') && !conversation.chat?.betweenTurns
  const handoff = canHandOff() && handOffable(conversation)
  return (
    <Screen
      title={conversation.title || where(conversation)}
      subtitle={<Subtitle place={where(conversation)} context={state?.context ?? conversation.context ?? null} />}
      onBack={() => pop()}
      scroll={false}
      actions={<>
        {delegationsSupported && !caller && !conversation.discussionId && !conversation.squadRunId && !conversation.helperOf && !conversation.routineId
          ? <IconButton icon={Users} label={t('delegations')} onPress={() => push({ name: 'delegations', id })} /> : null}
        {operate && !caller && (state || handoff) ? <IconButton icon={SlidersHorizontal} label={t('options')} onPress={() => setOptions(true)} /> : null}
      </>}
    >
      <ProjectRoots.Provider value={conversation.projectPaths}>
      <HandedOutContext.Provider value={handedOut}>
      <KeyboardLift>
        <FlatList
          inverted
          data={rows}
          keyExtractor={(row) => row.key}
          contentContainerStyle={[styles.list, rows.length === 0 && styles.grow]}
          ListEmptyComponent={chat ? <View style={styles.flipped}><EmptyState icon={MessageSquare} title={t('noMessages')} /></View> : undefined}
          renderItem={({ item: row }) => (
            <View style={styles.rowGap}>
              {row.kind === 'turn' ? <TurnHead agent={conversation.agent} />
                : row.kind === 'tools' ? <ToolGroup tools={row.tools} />
                : row.kind === 'working' ? <WorkingLine doing={conversation.chat?.doing?.title ?? null} />
                : <ItemView item={row.item} conversation={conversation} />}
            </View>
          )}
          ListFooterComponent={chat?.before || chat?.truncated ? (
            <View style={styles.top}>
              {chat.before ? <Pressable onPress={() => void loadOlder(id)} style={[styles.older, { backgroundColor: theme.raised }]}><Text style={[type.caption, { color: theme.text, fontWeight: '600' }]}>{t('loadOlder')}</Text></Pressable> : null}
              {chat.truncated ? <NoticeLine text={t('truncated')} tone="info" /> : null}
            </View>
          ) : undefined}
        />
        <QueuedMessages conversation={conversation} state={state} canInsert={canInsert} />
        <TaskReviews handedOut={handedOut} />
        <WaitersDock id={conversation.id} handedOut={handedOut} />
        <CallerQuestionsDock handedOut={handedOut} />
        {request && request.kind === 'approval' ? <ApprovalDock key={request.requestId} item={request} conversation={conversation} /> : null}
        {request && request.kind === 'question' ? <QuestionDock key={request.requestId} item={request} conversation={conversation} /> : null}
        {caller ? (
          <Pressable accessibilityRole="button" onPress={() => { tap(); openCaller(caller) }} style={[styles.viewOnly, { borderTopColor: theme.border }]}>
            <Text style={[type.secondary, styles.link, { color: theme.accent }]}>{t('backToCaller')}</Text>
          </Pressable>
        ) : operate ? <Composer key={id} conversation={conversation} state={state} canInsert={canInsert} onOptions={() => setOptions(true)} /> : viewsOnly() ? (
          <View style={[styles.viewOnly, { borderTopColor: theme.border }]}><Muted center>{t('viewOnly')}</Muted></View>
        ) : null}
      </KeyboardLift>
      </HandedOutContext.Provider>
      </ProjectRoots.Provider>
      {options && !caller && (state || handoff) ? <OptionsSheet conversation={conversation} state={state} handoff={handoff} onClose={() => setOptions(false)} /> : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  delivery: { gap: space.xs },
  deliveryStatus: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space.sm },
  deliveryText: { flex: 1 },
  statusText: { flexShrink: 1 },
  queue: { maxHeight: 180, flexGrow: 0 },
  queueContent: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.sm },
  queueEntry: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  // Undoes the list's inversion, which on Android flips both axes (see VirtualizedList).
  flipped: { flex: 1, justifyContent: 'center', transform: Platform.OS === 'android' ? [{ scale: -1 }] : [{ scaleY: -1 }] },
  grow: { flexGrow: 1 },
  list: { paddingHorizontal: space.lg, paddingVertical: space.md },
  rowGap: { paddingVertical: 6 },
  top: { gap: space.sm, paddingBottom: space.md, alignItems: 'center' },
  older: { borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm },
  composerWrap: { paddingHorizontal: space.md, paddingTop: space.xs },
  composer: { borderRadius: radius.xl, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: space.sm, gap: space.sm },
  attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  remove: { position: 'absolute', top: -5, right: -5, width: 20, height: 20, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  uploading: { width: 56, height: 56, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  input: { maxHeight: 150, paddingHorizontal: space.xs, paddingVertical: 0 },
  composerBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  round: { width: 36, height: 36, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  modelChip: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, borderRadius: radius.pill, paddingHorizontal: space.md },
  chipText: { flexShrink: 1, fontWeight: '600' },
  insert: { height: 36, justifyContent: 'center', borderRadius: radius.pill, paddingHorizontal: space.sm },
  send: { width: 36, height: 36, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', marginLeft: 'auto' },
  viewOnly: { borderTopWidth: StyleSheet.hairlineWidth, padding: space.lg },
  link: { textAlign: 'center', fontWeight: '600' }
})
