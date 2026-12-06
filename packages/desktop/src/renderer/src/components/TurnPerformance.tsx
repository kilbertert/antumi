import { useCallback, useState, type ReactNode } from 'react'
import { agentDescriptor, formatTps, formatTtfb, turnPerformance, turnPerformanceVisibility, type AgentKind, type ChatItem } from '@antumi/protocol'
import { workedFor } from '../chat-tools'
import { t } from '../i18n'
import { ChevronDownIcon, ClockIcon, GaugeIcon } from './icons'
import { Popover } from './Popover'

type TurnItem = Extract<ChatItem, { kind: 'turn' }>

export function formatTurnTtfb(ttfbMs: number | null): string {
  return formatTtfb(
    ttfbMs,
    workedFor,
    (seconds) => t('chatTools.s', { value1: seconds }),
    t('ConversationChat.noMetricData')
  )
}

export function formatTurnTps(tps: number | null): string {
  return formatTps(tps, t('ConversationChat.noMetricData'))
}

// In a reply's action bar (collapsible), a narrow chat folds the metrics into the request list:
// styles.css decides that by the chat's own width, so a long chat watches no sizes itself.
export function TurnPerformance({ turn, agent, collapsible = false }: { turn: TurnItem; agent: AgentKind; collapsible?: boolean }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const capability = agentDescriptor(agent).capabilities.turnMetrics
  const perf = turnPerformance(turn)
  const { visible, showTtfb, showTps } = turnPerformanceVisibility(turn, capability, perf)
  if (!visible) return null
  const multiple = perf.requests.length > 1
  const showTrigger = multiple || collapsible
  const summaryParts = [
    ...(showTtfb ? [t('ConversationChat.ttfb', { value: formatTurnTtfb(perf.ttfbMs) })] : []),
    ...(showTps ? [t('ConversationChat.tps', { value: formatTurnTps(perf.tps) })] : [])
  ]

  return (
    <span className="chat-turn-performance" data-collapsible={collapsible || undefined} data-multiple={multiple || undefined}>
      {showTtfb && <Metric icon={<ClockIcon />} value={formatTurnTtfb(perf.ttfbMs)} label={t('ConversationChat.ttfb', { value: formatTurnTtfb(perf.ttfbMs) })} />}
      {showTps && <Metric icon={<GaugeIcon />} value={formatTurnTps(perf.tps)} label={t('ConversationChat.tps', { value: formatTurnTps(perf.tps) })} />}
      {showTrigger && (
        <span className="chat-turn-requests-toggle">
          <span className="menu-anchor chat-turn-requests-anchor">
            <button
              type="button"
              className="chat-turn-requests-button"
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen((current) => !current)}
            >
              {t('ConversationChat.modelRequests', { count: perf.requests.length })}
              <ChevronDownIcon />
            </button>
            {open && (
              <Popover label={t('ConversationChat.modelRequestsLabel')} onClose={close} side="above">
                <div className="chat-turn-requests-popover">
                  <div className="chat-turn-requests-title">
                    <span>{t('ConversationChat.modelRequestsLabel')}</span>
                    {multiple && summaryParts.length > 0 && (
                      <span className="chat-turn-requests-summary">{summaryParts.join(' · ')}</span>
                    )}
                  </div>
                  {perf.requests.map((request) => {
                    const requestParts = [
                      ...(showTtfb ? [t('ConversationChat.ttfb', { value: formatTurnTtfb(request.ttfbMs) })] : []),
                      ...(showTps ? [t('ConversationChat.tps', { value: formatTurnTps(request.tps) })] : [])
                    ]
                    return (
                      <div key={request.index} className="chat-turn-request-row">
                        <span className="chat-turn-request-name">{t('ConversationChat.modelRequestIndex', { index: request.index })}</span>
                        <span className="chat-turn-request-values">{requestParts.join(' · ')}</span>
                      </div>
                    )
                  })}
                </div>
              </Popover>
            )}
          </span>
        </span>
      )}
    </span>
  )
}

// An icon in place of the metric's name, which the request list spells out; the name is still
// read aloud and shown on hover.
function Metric({ icon, value, label }: { icon: ReactNode; value: string; label: string }) {
  return (
    <span className="chat-turn-metric" title={label}>
      {icon}
      <span aria-hidden="true">{value}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  )
}
