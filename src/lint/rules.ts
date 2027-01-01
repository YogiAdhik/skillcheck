import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SkillFile } from '../skill.js'

export interface Finding {
  rule: string
  severity: 'error' | 'warning'
  message: string
  file: string
}

export type Rule = (skill: SkillFile) => Finding[]

function finding(s: SkillFile, rule: string, severity: Finding['severity'], message: string): Finding {
  return { rule, severity, message, file: s.path }
}

export const frontmatterFields: Rule = (s) => {
  const out: Finding[] = []
  if (typeof s.frontmatter.name !== 'string' || !s.frontmatter.name.trim())
    out.push(finding(s, 'frontmatter-fields', 'error', 'frontmatter is missing a name'))
  if (!s.description.trim())
    out.push(finding(s, 'frontmatter-fields', 'error', 'frontmatter is missing a description'))
  return out
}

export const descriptionQuality: Rule = (s) => {
  const d = s.description.trim()
  if (!d) return []
  const out: Finding[] = []
  if (d.length < 20)
    out.push(finding(s, 'description-quality', 'warning', 'description under 20 chars; unlikely to trigger reliably'))
  if (d.length > 1024)
    out.push(finding(s, 'description-quality', 'error', 'description over 1024 chars; exceeds the Skills spec max and will be rejected'))
  // claude code truncates description + when_to_use at 1536 chars combined
  const whenToUse = typeof s.frontmatter.when_to_use === 'string' ? s.frontmatter.when_to_use : ''
  if (d.length + whenToUse.length > 1536)
    out.push(finding(s, 'description-quality', 'warning', 'description over 1536 chars (counting when_to_use); gets truncated in listings'))
  if (!/\b(use|when|for|trigger)\b/i.test(d))
    out.push(finding(s, 'description-quality', 'warning', 'description has no trigger language ("use when ...") — the agent decides from this text alone'))
  return out
}

const RESERVED_NAME_WORDS = /(^|-)(anthropic|claude)($|-)/i

export const nameFormat: Rule = (s) => {
  const name = s.frontmatter.name
  if (typeof name !== 'string' || !name.trim()) return []
  const out: Finding[] = []
  if (name.length > 64) out.push(finding(s, 'name-format', 'error', 'name over 64 chars (max is 64)'))
  if (!/^[a-z0-9-]+$/.test(name))
    out.push(finding(s, 'name-format', 'error', 'name must contain only lowercase letters, numbers and hyphens'))
  if (RESERVED_NAME_WORDS.test(name))
    out.push(finding(s, 'name-format', 'error', 'name contains a reserved word (anthropic/claude)'))
  return out
}

export const tokenBudget: Rule = (s) => {
  const tokens = Math.round(s.raw.length / 4)
  if (tokens > 10_000)
    return [finding(s, 'token-budget', 'warning', `skill is roughly ${tokens} tokens; every invocation pays this cost`)]
  return []
}

// links inside fenced blocks or inline code are examples, not references
function proseOnly(body: string): string {
  const kept: string[] = []
  let inFence = false
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (!inFence) kept.push(line)
  }
  return kept.join('\n').replace(/`[^`\n]*`/g, '')
}

export const relativeLinks: Rule = (s) => {
  const out: Finding[] = []
  for (const m of proseOnly(s.body).matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = m[1]
    if (/^(https?:|mailto:|#)/.test(target)) continue
    // templated targets like {baseDir}/x.md resolve at runtime; can't judge them
    if (target.includes('{')) continue
    // a destination with a raw space never parses as a markdown link; it's placeholder prose
    if (/\s/.test(target)) continue
    if (!existsSync(resolve(s.dir, target.split('#')[0])))
      out.push(finding(s, 'relative-links', 'error', `broken relative link: ${target}`))
  }
  return out
}

const DANGEROUS = [
  { re: /rm\s+-rf\s+[~/]/, why: 'destructive rm -rf on a home or root path' },
  { re: /curl[^\n|]*\|\s*(ba)?sh/, why: 'pipes curl to a shell' },
  { re: /--dangerously-skip-permissions/, why: 'tells the agent to skip permission prompts' },
  { re: /\bsudo\b/, why: 'asks for sudo' },
]

export const dangerousPatterns: Rule = (s) => {
  // table rows document patterns (guard lists, allowlists); they aren't instructions to run
  const prose = s.body
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('|'))
    .join('\n')
  const out: Finding[] = []
  for (const { re, why } of DANGEROUS)
    if (re.test(prose)) out.push(finding(s, 'dangerous-patterns', 'warning', why))
  return out
}

export const allRules: Rule[] = [frontmatterFields, descriptionQuality, nameFormat, tokenBudget, relativeLinks, dangerousPatterns]
