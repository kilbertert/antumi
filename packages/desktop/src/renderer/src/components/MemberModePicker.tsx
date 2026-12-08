import { useEffect } from 'react'
import { ChatPermissionMode, heldMode, startModes, type AgentKind, type AgentProfile, type ChatModel } from '@antumi/protocol'
import { t } from '../i18n'
import { memberMode } from '../discussion-member-mode'
import { modeDescription, modeOptions, modeTone, useAgentBackend } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'

type Props = {
  agent: AgentKind
  model: ChatModel | undefined
  onProvider: boolean
  // While the model list loads the modes it offers are not known yet: nothing settles.
  loading: boolean
  value: ChatPermissionMode | undefined
  disabled: boolean
  placement?: 'above' | 'below'
  size?: 'field'
  onChange: (mode: ChatPermissionMode) => void
}

// A member's permission mode beside its agent and model (a group chat's, a team's developer), of
// those its agent and model offer before a start. The pick settles to what `settle` makes of them
// once it is not offered, so what the form holds is what it sends. offer: which of them the member
// may work in. held: the label it shows, not to be changed, where the saved agent it is holds it to
// a mode.
export function MemberModePicker({ agent, model, onProvider, loading, value, disabled, placement, size, onChange, offer, settle, held }: Props & {
  offer?: (modes: ChatPermissionMode[]) => ChatPermissionMode[]
  settle: (offered: readonly ChatPermissionMode[]) => ChatPermissionMode
  held?: ((mode: ChatPermissionMode) => string) | null
}) {
  const backend = useAgentBackend(agent, onProvider)
  const modes = startModes(agent, model, backend, onProvider)
  const offered = offer ? offer(modes) : modes
  const mode = settle(offered)
  useEffect(() => {
    if (!loading && !held && value !== mode) onChange(mode)
  }, [loading, held, value, mode, onChange])
  return (
    <ChatPicker
      label={t('ChatHandoff.permissionMode')}
      value={mode}
      placeholder={t('ChatHandoff.permissionMode')}
      placement={placement}
      size={size}
      options={held ? [{ value: mode, label: held(mode) }] : modeOptions(agent, offered)}
      tone={modeTone(mode)}
      title={modeDescription(agent, mode) ?? undefined}
      disabled={disabled || Boolean(held)}
      onChange={(next) => {
        const picked = ChatPermissionMode.safeParse(next)
        if (picked.success) onChange(picked.data)
      }}
    />
  )
}

// A group chat member's: what the user picked, else the mode the saved agent it is holds it to,
// else the one its agent asks least in.
export function DiscussionMemberModePicker({ profile, ...props }: Props & { profile?: Pick<AgentProfile, 'permissions' | 'delegationMode'> | null }) {
  return <MemberModePicker {...props} settle={(offered) => memberMode(props.agent, offered, props.value ?? (profile ? heldMode(profile, offered) : null))} />
}
