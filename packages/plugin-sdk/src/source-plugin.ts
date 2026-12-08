import type { LoginNotice, LoginPrompt, SourceIssue } from '../../protocol/src/source.js'
import type { SourceCommentOptions, SourceCommentPage } from '../../protocol/src/source-comments.js'
import type { PluginCredential, PluginResult } from '../../protocol/src/plugin.js'
import type { SourceCommentResult, SourceStatusResult, SourceTransitions, SourceUser } from '../../protocol/src/source-writeback.js'

export type SourceSettings = Readonly<Record<string, string>>
// read: bytes so far. total: the size the source expects, or null when it cannot say.
export type SourceProgress = (read: number, total: number | null) => void
export type SourceCredential = PluginCredential
// An attachment a source lists but does not send: the snapshot carries its identity and size, and
// the bytes are read only when someone asks. Unlike images, these are frequently larger than a
// snapshot budget and often never opened at all, so sending them with the text would be waste.
export type SourceAttachment = { id: string; name: string; size: number | null }
export type SourceIssueDetail = Omit<PluginResult<'fetch'>, 'images'> & {
  images?: readonly { name: string; bytes: Uint8Array }[]
  attachments?: readonly SourceAttachment[]
}
export type SourceFetchOptions = { images: boolean }
export type LoginSession = {
  prompt(prompt: LoginPrompt): Promise<string>
  notify(notice: LoginNotice): void
}

export type SourcePlugin = {
  readonly id: string
  comments?(settings: SourceSettings, credential: SourceCredential, key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage>
  // The bytes of an image a comment names in its images, asked for when Antumi sends the comment to
  // an agent. Required once comments name images.
  image?(settings: SourceSettings, credential: SourceCredential, key: string, id: string, signal: AbortSignal): Promise<{ name: string; bytes: Uint8Array }>
  // Writing back, for a source declaring writeback: 1 (SDK 0.5.0): the statuses the issue can move
  // to now, a move to one of them by the id transitions gave, and a comment in Markdown. writeId is
  // unique per write; pass it on where the tracker can dedupe by it. A tracker that takes no comments
  // through its API declares writebackComment: false and leaves comment out.
  // From SDK 0.7.0 the answer may also say who the issue is with and what it is (viewer, assignees,
  // reporter, type, scope, statusId): Antumi writes back by rule only to an issue that is the user's.
  // From SDK 0.8.0 a source declaring commentMentions: 1 gets whom to mention with a comment, by the
  // ids it reports for viewer and assignees, and writes them as the tracker's own mentions.
  transitions?(settings: SourceSettings, credential: SourceCredential, key: string, signal: AbortSignal): Promise<SourceTransitions>
  transition?(settings: SourceSettings, credential: SourceCredential, key: string, id: string, signal: AbortSignal): Promise<SourceStatusResult>
  comment?(settings: SourceSettings, credential: SourceCredential, key: string, comment: { markdown: string; writeId: string; mentions?: readonly SourceUser[] }, signal: AbortSignal): Promise<SourceCommentResult>
  // One attachment's bytes, read on demand. key is the issue, because a file id is only meaningful
  // within the permissions of the item it hangs off.
  // progress: how far the bytes have been read, for a file large enough to take a while. A source
  // that cannot tell may leave it alone; core then shows an indeterminate state.
  attachment?(settings: SourceSettings, credential: SourceCredential, key: string, id: string, signal: AbortSignal, progress?: SourceProgress): Promise<{ name: string; bytes: Uint8Array }>
  normalizeSettings(values: SourceSettings): Record<string, string> | Promise<Record<string, string>>
  normalizeKey?(key: string): string | Promise<string>
  envCredential?(env: Readonly<Record<string, string | undefined>>): SourceCredential | null
  login(session: LoginSession, settings: SourceSettings, signal: AbortSignal): Promise<{ credential: SourceCredential; account: string }>
  list(settings: SourceSettings, credential: SourceCredential, signal: AbortSignal): Promise<SourceIssue[]>
  // images false: Antumi wants the issue's text at once and asks for the images in a later call; a
  // plugin that honours it leaves them out and counts them in imagesDeferred. Absent means true.
  fetch(settings: SourceSettings, credential: SourceCredential, key: string, signal: AbortSignal, options?: SourceFetchOptions): Promise<SourceIssueDetail>
}
