/** Unified @mention tokenizer, mention extraction, and unread counter. */
import type { GroupMember, GroupStateSnapshot } from '../protocol'

export interface RichToken {
  kind: 'text' | 'code' | 'mention'
  text: string
  memberId?: string
}

function buildCandidates(membersById: Map<string, GroupMember>): Array<{ token: string; id: string }> {
  const candidates: Array<{ token: string; id: string }> = []
  const seenToken = new Set<string>()
  for (const m of membersById.values()) {
    for (const tok of [m.name, m.id]) {
      if (!tok) continue
      if (!seenToken.has(tok)) {
        seenToken.add(tok)
        candidates.push({ token: tok, id: m.id })
      }
    }
  }
  candidates.sort((a, b) => b.token.length - a.token.length)
  return candidates
}

/**
 * Unified @mention tokenizer. Resolves explicit `@{id}` directly by id FIRST (so two members
 * sharing a nickname are never confused), masks internationalized emails AND inline code before
 * matching `@nickname`/`@id`, and preserves email text verbatim in the output tokens.
 */
export function tokenizeMentions(text: string, membersById: Map<string, GroupMember>): RichToken[] {
  if (!text) return []
  const candidates = buildCandidates(membersById)

  // Special spans, matched left-to-right: inline code, email, explicit @{id}, bare {id}.
  const combined = /`[^`]+`|[^\s@，,。:：、；;！？!（）()\[\]【】《》]+@[^\s@，,。:：、；;！？!（）()\[\]【】《》]+\.[^\s@，,。:：、；;！？!（）()\[\]【】《》]+|@\{[A-Za-z0-9_-]+\}|\{[A-Za-z0-9_-]+\}/g

  const tokens: RichToken[] = []
  const flushPlain = (seg: string): void => {
    let i = 0
    let plainStart = 0
    while (i < seg.length) {
      if (seg[i] === '@') {
        if (i > 0 && /[A-Za-z0-9._%+-]/.test(seg[i - 1])) {
          i++
          continue
        }
        const rest = seg.slice(i + 1)
        let matched: { token: string; id: string } | null = null
        for (const c of candidates) {
          if (!rest.startsWith(c.token)) continue
          const isAscii = /^[\x00-\x7f]+$/.test(c.token)
          if (isAscii && rest.length > c.token.length && /[A-Za-z0-9_-]/.test(rest[c.token.length])) continue
          matched = c
          break
        }
        if (matched) {
          if (plainStart < i) tokens.push({ kind: 'text', text: seg.slice(plainStart, i) })
          tokens.push({ kind: 'mention', text: matched.token, memberId: matched.id })
          i += 1 + matched.token.length
          plainStart = i
          continue
        }
      }
      i++
    }
    if (plainStart < seg.length) tokens.push({ kind: 'text', text: seg.slice(plainStart) })
  }

  let last = 0
  let m: RegExpExecArray | null
  combined.lastIndex = 0
  while ((m = combined.exec(text))) {
    if (m.index > last) flushPlain(text.slice(last, m.index))
    const span = m[0]
    if (span[0] === '`') {
      tokens.push({ kind: 'code', text: span.slice(1, -1) })
    } else if (span[0] === '@') {
      const id = span.slice(2, -1)
      const member = membersById.get(id)
      tokens.push(member ? { kind: 'mention', text: member.name || id, memberId: id } : { kind: 'text', text: span })
    } else if (span[0] === '{') {
      const id = span.slice(1, -1)
      const member = membersById.get(id)
      tokens.push({ kind: 'text', text: member ? member.name : span })
    } else {
      tokens.push({ kind: 'text', text: span })
    }
    last = m.index + span.length
  }
  if (last < text.length) flushPlain(text.slice(last))
  return tokens
}

export function extractMentions(text: string, members: readonly GroupMember[]): string[] {
  if (!text || members.length === 0) return []
  const byId = new Map(members.map((m) => [m.id, m]))
  const found: string[] = []
  const seen = new Set<string>()
  for (const tok of tokenizeMentions(text, byId)) {
    if (tok.kind === 'mention' && tok.memberId && !seen.has(tok.memberId)) {
      seen.add(tok.memberId)
      found.push(tok.memberId)
    }
  }
  return found
}

export function computeUnreadCount(state: GroupStateSnapshot, lastReadSeq: number): number {
  if (!state.active || lastReadSeq >= state.last_seq) return 0
  const bossId = state.members.find((m) => m.role === 'boss')?.id ?? 'boss'
  let count = 0
  for (const msg of state.messages) {
    if (msg.seq <= lastReadSeq) continue
    if (msg.type === 'message' && msg.from && msg.from !== bossId) count++
    else if (msg.type === 'decision') count++
  }
  return count
}
