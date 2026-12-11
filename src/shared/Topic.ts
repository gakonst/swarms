import * as Limits from './Limits.ts'
import * as Prose from './Prose.ts'

export const guards = {
  stripBoilerplate: true,
}

const boilerplateLead =
  /^(?:(?:P\s*(?:=|vs\.?|versus)\s*NP|[A-Z][\w\s-]{1,40})\s+is\s+(?:still\s+open|not\s+solved(?:\s+and\s+remains\s+open)?|unresolved)[.;:,—–-]*\s*|this\s+turn\s+(?:only\s+)?(?:finished\s+the\s+(?:three|two|one|\d+)\s+board\s+items?[,:;—–-]*\s*|worked\s+(?:on\s+)?(?:the\s+(?:three|two|one|\d+)\s+items?(?:\s+left\s+from\s+last\s+turn)?[,:;—–-]*\s*)?)?|context:\s*a\s+public\s+research\s+swarm\s+on\s+[^\n.]+(?:\([^)]*\))?[.;:,—–-]*\s*|all\s+prior\s+artifacts\s+are\s+in\s+the\s+swarm\s+bucket[^\n.]*[.;:,—–-]*\s*)+/i

function capitalize(text: string) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text
}

function stripMarkers(line: string) {
  return line
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^([-*+]|\d+[.)])\s+/, '')
    .replace(/^\[[ x]\]\s*/i, '')
    .replace(/^\*\*([^*]+)\*\*\s*[:—–-]?\s*/, '$1: ')
    .replace(/:\s*$/, '')
    .trim()
}

function clipTitle(text: string) {
  const clean = capitalize(Prose.line(text))
  if (clean.length <= Limits.SharedTopic.titleChars) return clean
  const cut = clean.slice(0, Limits.SharedTopic.titleChars)
  const boundary = cut.lastIndexOf(' ')
  return (boundary >= Limits.SharedTopic.minTitleChars ? cut.slice(0, boundary) : cut).replace(/[,:;—–-]+$/, '') + '…'
}

export function subagentTask(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const afterUpper = trimmed.replace(/^\s*CONTEXT\.[\s\S]*?\n\n/, '').trim()
  if (afterUpper !== trimmed && afterUpper) return afterUpper
  if (guards.stripBoilerplate) {
    const afterContext = trimmed.replace(/^\s*Context:\s*[^\n]*(?:\n+(?:All\s+prior\s+artifacts[^\n]*))*\n+/i, '').trim()
    if (afterContext && afterContext !== trimmed && afterContext.length >= Limits.SharedTopic.minTitleChars) return afterContext
    const stripped = trimmed.replace(boilerplateLead, '').trim()
    if (stripped && stripped.length >= Limits.SharedTopic.minTitleChars) return stripped
  }
  return trimmed.replace(/^CONTEXT\.\s*/i, '').trim()
}

export function splitTitle(raw: string): { detail: string; title: string } {
  const text = raw.trim()
  if (!text) return { detail: '', title: '' }
  const lines = text.split('\n')
  const first = lines[0]?.trim() ?? ''
  const rest = lines.slice(1).join('\n').trim()

  const boldMatch = /^\*\*([^*\n]{3,120})\*\*(?:\s*[:—–·-]\s*|\s+|$)([\s\S]*)$/.exec(first)
  if (boldMatch) {
    const title = clipTitle(boldMatch[1]!)
    const tail = (boldMatch[2] ?? '').replace(/^[·•—–:-]\s*/, '').trim()
    const detail = [tail, rest].filter(Boolean).join('\n').trim()
    return { detail, title }
  }

  const headingMatch = /^#{1,6}\s+(.+)$/.exec(first)
  if (headingMatch) {
    return { detail: rest, title: clipTitle(headingMatch[1]!) }
  }

  const titlePrefix = /^Title:\s*(.+)$/i.exec(first)
  if (titlePrefix) {
    return { detail: rest, title: clipTitle(titlePrefix[1]!) }
  }

  const cleaned = guards.stripBoilerplate ? text.replace(boilerplateLead, '').trim() : text
  const source = cleaned || text
  const firstCleanLine =
    source
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? source

  const colonMatch = /^([^:\n]{4,88}):\s+([\s\S]+)$/.exec(firstCleanLine)
  if (colonMatch && !/^https?$/i.test(colonMatch[1]!.trim())) {
    const title = clipTitle(stripMarkers(colonMatch[1]!))
    const remainingLines = source.split('\n').slice(1).join('\n').trim()
    const detail = [colonMatch[2]!.trim(), remainingLines].filter(Boolean).join('\n').trim()
    return { detail, title }
  }

  const dashMatch = /^([^—–\n]{4,88})\s+[—–]\s+([\s\S]+)$/.exec(firstCleanLine)
  if (dashMatch) {
    const title = clipTitle(stripMarkers(dashMatch[1]!))
    const remainingLines = source.split('\n').slice(1).join('\n').trim()
    const detail = [dashMatch[2]!.trim(), remainingLines].filter(Boolean).join('\n').trim()
    return { detail, title }
  }

  const dotSplit = /^([^·\n]{4,96})\s+·\s+([\s\S]+)$/.exec(firstCleanLine)
  if (dotSplit) {
    const title = clipTitle(stripMarkers(dotSplit[1]!))
    const remainingLines = source.split('\n').slice(1).join('\n').trim()
    const detail = [dotSplit[2]!.trim(), remainingLines].filter(Boolean).join('\n').trim()
    return { detail, title }
  }

  const sentences = Prose.sentences(Prose.line(source))
  const lead = stripMarkers(sentences[0] ?? firstCleanLine)
  const title = clipTitle(lead)
  const detail =
    sentences.length > 1
      ? sentences
          .slice(1)
          .join(' ')
          .replace(/^[·•—–:-]\s*/, '')
          .trim()
      : ''
  return { detail, title }
}
