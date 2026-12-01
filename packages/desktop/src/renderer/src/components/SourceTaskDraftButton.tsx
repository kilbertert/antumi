import { useEffect, useState } from 'react'
import type { SourceTaskDraft, TaskSource } from '@antumi/protocol'
import { setNewTaskOpen, useCore } from '../core-store'
import { t } from '../i18n'

export function SourceTaskDraftButton({ id, source }: { id: string; source: TaskSource }) {
  const rpc = useCore((s) => s.rpc)
  const [draft, setDraft] = useState<SourceTaskDraft | null>(null)
  const imported = useCore((s) => Object.values(s.tasks).some((task) =>
    task.source?.provider === source.provider && task.source.instance === source.instance && task.source.key === source.key))
  useEffect(() => {
    setDraft(null)
    if (!rpc?.features.includes('source-task-drafts')) return
    let current = 0
    const load = () => {
      const request = ++current
      void rpc.call('sources.taskDraft', { id }).then((result) => {
        if (request === current) setDraft(result)
      }).catch(() => {
        if (request === current) setDraft(null)
      })
    }
    const stop = rpc.on('sources.autoInvestigationChanged', ({ run }) => {
      if (run?.id === id) load()
    })
    load()
    return () => { ++current; stop() }
  }, [id, rpc])
  if (!draft || imported) return null
  const { task } = draft
  return <button type="button" className="link-button" onClick={() => setNewTaskOpen(true, {
    title: task.title, repos: task.repos.map(({ path }) => path), agent: task.agent,
    sourceDraft: { conversationId: id, source, draft }
  })}>{t('SourceTaskDraft.review')}</button>
}
