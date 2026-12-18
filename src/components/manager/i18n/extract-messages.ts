// The Manager's interface messages, read from the source. Node only (fs, typescript): used by the catalogue
// test and by scripts/manager-i18n-report.ts, never by the application.

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

import { DYNAMIC_MESSAGES } from './dynamic-messages'

/** built: a template string of the code (`Texte trop long : ${limit}…`), read as "Texte trop long : {0}…". */
export type ExtractedMessage = { message: string; files: string[]; inOption: boolean; built: boolean; markupInOption: boolean }

/** The owner-only V2 reference pages and the development fixtures stay French: they are excluded on purpose. */
export const EXCLUDED_SOURCES = [/[\\/]v2[\\/]reference[\\/]/, /CampaignDemo\.tsx$/, /campaign-fixtures/, /[\\/]i18n[\\/]/, /\.test\.tsx?$/]

/**
 * Statements the server stores with the SHA-256 of their exact French text (approval, overlap review, activation):
 * shown in French by design, marked lang="fr". Translating them would change what the owner signs (backend contract).
 * Their other labels are still catalogued. Statements v2 (`calculated-approval-v2`, `calculated-activation-v2`) and their
 * shared hand formatting stay French too (an Arabic page shows the French statement under a « non relu » notice; no
 * Arabic translation is ever shown as what is approved).
 */
export const STATEMENT_SOURCES = [/calculated-price-(approval|activation|review)-contract(?:-v2)?\.ts$/, /statement-v2-format\.ts$/]

/** Helpers that build "<count> <noun>" (product-editor-model.ts countLabel, CalculatedPriceReadiness.tsx plural). */
const COUNT_HELPERS = new Set(['countLabel', 'plural'])

/** Props that the V2 atoms and shell render through <T> or ts(). */
export const TEXT_PROPS = new Set(['label', 'help', 'title', 'description', 'hint', 'caption', 'legend', 'summary', 'previousLabel', 'nextLabel', 'actionLabel', 'triggerText', 'error', 'message', 'detail'])

// React's JSX text cleaning: lines trimmed, blank lines dropped, lines joined by a space.
export function cleanJsxText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/)
  let lastNonEmpty = 0
  lines.forEach((line, index) => { if (/[^ \t]/.test(line)) lastNonEmpty = index })
  let out = ''
  lines.forEach((source, index) => {
    let line = source.replace(/\t/g, ' ')
    if (index > 0) line = line.replace(/^[ ]+/, '')
    if (index < lines.length - 1) line = line.replace(/[ ]+$/, '')
    if (line) out += index === lastNonEmpty ? line : `${line} `
  })
  return out
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', laquo: '«', raquo: '»', rsquo: '’', ndash: '–', mdash: '—' }
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => name.startsWith('#')
    ? String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10))
    : ENTITIES[name] ?? all)
}

const LETTERS = /[A-Za-zÀ-ÿ]{2,}/
// A label: starts with a capital (or « ), then words; not a code, a path or a time zone.
const LABEL = /^[A-ZÀ-ÖØ-Þ«][a-zà-ÿ’' ]/
const PROSE = /[a-zà-ÿ]{3,}/
// Not a message: Arabic, an identifier, a constant, or a time zone ("Europe/Paris").
const isMessage = (text: string) => LETTERS.test(text) && !/[؀-ۿ]/.test(text) && !/^[a-z0-9_\-./:#]+$/.test(text) && !/^[A-Z0-9_\-.]+$/.test(text) && !/^[A-Z][A-Za-z_]+\/[A-Za-z_]+$/.test(text)

function sourceFiles(root: string): string[] {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry.name) && !EXCLUDED_SOURCES.some((pattern) => pattern.test(full))) files.push(full)
    }
  }
  for (const dir of ['src/components/manager', 'src/app/(manager)']) walk(path.join(root, dir))
  return files
}

/**
 * French text a JSX child shows without <T>: a string or template string in an expression (`{ok ? 'Publié' : 'Brouillon'}`),
 * which would stay French in Arabic, unmarked. catalogue.test.ts expects none.
 */
export function rawJsxTexts(root: string): string[] {
  const found: string[] = []
  for (const full of sourceFiles(root)) {
    if (!full.endsWith('.tsx')) continue
    const sf = ts.createSourceFile(full, readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const where = (node: ts.Node) => `${path.relative(root, full).split(path.sep).join('/')}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
    const look = (node: ts.Node, at: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) { if (PROSE.test(node.text)) found.push(`${where(at)} ${node.text}`) }
      else if (ts.isTemplateExpression(node)) { if (PROSE.test(node.head.text + node.templateSpans.map((span) => ` ${span.literal.text}`).join(''))) found.push(`${where(at)} ${node.getText(sf)}`) }
      else if (ts.isConditionalExpression(node)) { look(node.whenTrue, at); look(node.whenFalse, at) }
      else if (ts.isParenthesizedExpression(node)) look(node.expression, at)
      else if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.PlusToken].includes(node.operatorToken.kind)) { look(node.left, at); look(node.right, at) }
    }
    const visit = (node: ts.Node) => {
      if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
        const tag = ts.isJsxElement(node.parent) ? node.parent.openingElement.tagName.getText(sf) : ''
        if (tag !== 'T') look(node.expression, node)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return found
}

/** Every message of the Manager's interface, with the files that use it. */
export function extractMessages(root: string): Map<string, ExtractedMessage> {
  const found = new Map<string, ExtractedMessage>()
  const add = (message: string, file: string, inOption = false, listed = false, built = false, markupInOption = false) => {
    const text = message.trim()
    if (!listed && !isMessage(text)) return
    const entry = found.get(text) ?? { message: text, files: [], inOption: false, built: false, markupInOption: false }
    if (!entry.files.includes(file)) entry.files.push(file)
    entry.inOption ||= inOption
    entry.built ||= built
    entry.markupInOption ||= markupInOption
    found.set(text, entry)
  }
  for (const full of sourceFiles(root)) {
    const file = path.relative(root, full).split(path.sep).join('/')
    const source = readFileSync(full, 'utf8')
    const sf = ts.createSourceFile(full, source, ts.ScriptTarget.Latest, true, full.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const strings = (node: ts.Node | undefined): string[] => {
      if (!node) return []
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text]
      if (ts.isConditionalExpression(node)) return [...strings(node.whenTrue), ...strings(node.whenFalse)]
      if (ts.isParenthesizedExpression(node)) return strings(node.expression)
      if (ts.isJsxExpression(node)) return strings(node.expression)
      return []
    }
    const insideOption = (node: ts.Node) => {
      for (let parent = node.parent; parent; parent = parent.parent) if (ts.isJsxElement(parent)) return parent.openingElement.tagName.getText(sf) === 'option'
      return false
    }
    // A template string that is not code: not an error for developers, a log, a tagged template or a class name.
    const builtMessage = (node: ts.TemplateExpression): string | null => {
      if (STATEMENT_SOURCES.some((pattern) => pattern.test(full)) || ts.isTaggedTemplateExpression(node.parent)) return null
      for (let parent: ts.Node = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
        if (ts.isThrowStatement(parent) || (ts.isNewExpression(parent) && /Error$/.test(parent.expression.getText(sf)))) return null
        if (ts.isCallExpression(parent) && /^console\./.test(parent.expression.getText(sf))) return null
        if (ts.isJsxAttribute(parent) && /^(className|href|key|id|htmlFor|src|style)$/.test(parent.name.getText(sf))) return null
        if (ts.isFunctionLike(parent)) break
      }
      const text = node.head.text + node.templateSpans.map((span, index) => `{${index}}${span.literal.text}`).join('')
      // Code, not text: a path, a query, a cookie, a selector, an id or a property path ("ready-tax-{0}", "{0}.category").
      const pieces = text.split(/\{\d+\}/).filter(Boolean)
      if (pieces.some((piece) => /[/=[\]]/.test(piece)) || pieces.every((piece) => /^[A-Za-z0-9_.-]*$/.test(piece))) return null
      return PROSE.test(pieces.join(' ')) ? text : null
    }
    // The phrases a built message takes as values ("au moins", "a été déconnectée"), catalogued with the built messages
    // so that only they, never a name, are translated inside a sentence. Single words are left to whole templates.
    const fragments = (node: ts.Node) => {
      if (ts.isTemplateExpression(node)) return
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /\S\s+\S/.test(node.text) && PROSE.test(node.text)) add(node.text, file, false, false, true)
      ts.forEachChild(node, fragments)
    }
    const visit = (node: ts.Node) => {
      if (ts.isTemplateExpression(node)) {
        const text = builtMessage(node)
        if (text !== null) {
          add(text, file, insideOption(node), false, true)
          for (const span of node.templateSpans) fragments(span.expression)
        }
      }
      // countLabel(n, 'photo', 'photos') and plural(…) build "3 photos": catalogued as "{0} photo" and "{0} photos".
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && COUNT_HELPERS.has(node.expression.text)) {
        for (const argument of node.arguments.slice(1)) for (const text of strings(argument)) add(`{0} ${text}`, file, false, true, true)
      }
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node
        const tag = opening.tagName.getText(sf)
        if (tag === 'T') {
          const m = opening.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'm') as ts.JsxAttribute | undefined
          // In an <option>, a sentence with values must be plain text (<T plain>): an option holds no markup.
          const has = (pattern: RegExp) => opening.attributes.properties.some((p) => ts.isJsxAttribute(p) && pattern.test(p.name.getText(sf)))
          const markup = insideOption(node) && has(/^v\d+$/) && !has(/^plain$/)
          if (m?.initializer) for (const text of strings(m.initializer)) add(ts.isStringLiteral(m.initializer) ? decodeEntities(text) : text, file, insideOption(node), false, false, markup)
          else if (ts.isJsxElement(node)) {
            const text = node.children.filter(ts.isJsxText).map((child) => decodeEntities(cleanJsxText(child.text))).join('')
            if (node.children.every((child) => ts.isJsxText(child))) add(text, file, insideOption(node))
            // <T>{ok ? 'Publié' : 'Brouillon'}</T>: the texts of an expression child.
            for (const child of node.children) if (ts.isJsxExpression(child)) for (const literal of strings(child.expression)) add(literal, file, insideOption(node))
          }
        } else if (/^[A-Z]/.test(tag)) {
          for (const property of opening.attributes.properties) {
            if (ts.isJsxAttribute(property) && TEXT_PROPS.has(property.name.getText(sf)) && property.initializer) for (const text of strings(property.initializer)) add(ts.isStringLiteral(property.initializer) ? decodeEntities(text) : text, file)
          }
        }
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'ts') for (const text of strings(node.arguments[0])) add(text, file)
      // Rows of [label, value] ([['Référence', slug], ['Créé', date]], the dashboard's metrics): each capitalized label.
      if (ts.isArrayLiteralExpression(node) && node.elements.length > 0 && node.elements.every((row) => ts.isArrayLiteralExpression(row) && row.elements.length > 0 && ts.isStringLiteral(row.elements[0]))) {
        for (const row of node.elements) if (ts.isArrayLiteralExpression(row)) for (const text of strings(row.elements[0])) if (LABEL.test(text)) add(text, file)
      }
      // A text prop's default: Pagination({ previousLabel = 'Précédente' }).
      if (ts.isBindingElement(node) && node.initializer && TEXT_PROPS.has(node.name.getText(sf))) for (const text of strings(node.initializer)) add(text, file)
      if (ts.isPropertyAssignment(node)) {
        // A text prop, or a label in a map keyed by code (statuses, categories, outcomes): a capitalized French label.
        const named = TEXT_PROPS.has(node.name.getText(sf).replace(/['"]/g, ''))
        for (const text of strings(node.initializer)) if (named || LABEL.test(text)) add(text, file)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  // Listed on purpose, so taken as they are ("arabe" would otherwise read as an identifier).
  for (const message of DYNAMIC_MESSAGES) add(message, 'src/components/manager/i18n/dynamic-messages.ts', false, true)
  return found
}
