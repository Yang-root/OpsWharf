import { sql } from '@codemirror/lang-sql'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, Facet, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { basicSetup } from 'codemirror'
import { useEffect, useRef } from 'react'
import { useResolvedTheme, useSettingsStore } from '../../stores/settings.store'
import {
  SQL_DIALECTS,
  sqlSemanticRanges,
  type SqlHighlightDialect
} from '../../lib/sql-highlight'

interface SqlEditorProps {
  active?: boolean
  dialect: SqlHighlightDialect
  value: string
  onChange: (value: string) => void
  onRun: () => void
  onSelectionChange: (selection: string) => void
}

const baseTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'transparent',
    color: 'var(--cm-text)'
  },
  '.cm-scroller': {
    fontFamily: 'var(--app-font-mono)',
    overflow: 'auto',
    lineHeight: '1.72'
  },
  '.cm-content': { padding: '14px 0 24px' },
  '.cm-line': { padding: '0 16px' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'var(--app-muted)',
    opacity: '0.55',
    paddingLeft: '6px'
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--app-brand)',
    opacity: '1'
  },
  '&.cm-focused': { outline: 'none' }
})

const highlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--cm-keyword)', fontWeight: '600' },
  { tag: tags.special(tags.string), color: 'var(--cm-quoted-identifier)' },
  { tag: tags.string, color: 'var(--cm-string)' },
  { tag: [tags.number, tags.integer, tags.float], color: 'var(--cm-number)' },
  { tag: [tags.bool, tags.null], color: 'var(--cm-bool)' },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--cm-comment)',
    fontStyle: 'italic'
  },
  { tag: tags.operator, color: 'var(--cm-operator)' },
  { tag: [tags.punctuation, tags.separator], color: 'var(--cm-punctuation)' },
  { tag: [tags.paren, tags.brace, tags.squareBracket], color: 'var(--cm-bracket)' },
  { tag: tags.standard(tags.name), color: 'var(--cm-builtin)' },
  { tag: tags.special(tags.name), color: 'var(--cm-variable)' },
  {
    tag: [tags.name, tags.variableName, tags.propertyName, tags.definition(tags.name)],
    color: 'var(--cm-identifier)'
  },
  { tag: [tags.typeName, tags.className], color: 'var(--cm-type)' },
  { tag: tags.invalid, color: 'var(--app-danger)' }
])

const sqlDialectFacet = Facet.define<SqlHighlightDialect, SqlHighlightDialect>({
  combine: (values) => values[values.length - 1] ?? 'mysql'
})

function sqlLanguageExtensions(dialect: SqlHighlightDialect): Extension {
  return [sqlDialectFacet.of(dialect), sql({ dialect: SQL_DIALECTS[dialect] })]
}

const aliasMark = Decoration.mark({
  attributes: { style: 'color: var(--cm-alias)' }
})
const functionMark = Decoration.mark({
  attributes: { style: 'color: var(--cm-builtin)' }
})

function buildSqlSemanticDecorations(view: EditorView): DecorationSet {
  const ranges = sqlSemanticRanges(view.state.doc.toString(), view.state.facet(sqlDialectFacet))
  if (!ranges.length) return Decoration.none
  return Decoration.set(
    ranges.map((range) =>
      (range.role === 'alias' ? aliasMark : functionMark).range(range.from, range.to)
    ),
    true
  )
}

const sqlSemanticHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildSqlSemanticDecorations(view)
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.startState.facet(sqlDialectFacet) !== update.state.facet(sqlDialectFacet)
      ) {
        this.decorations = buildSqlSemanticDecorations(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

function fontTheme(size: number): ReturnType<typeof EditorView.theme> {
  return EditorView.theme({
    '&': { fontSize: `${size}px` }
  })
}

export function SqlEditor({
  active = true,
  dialect,
  value,
  onChange,
  onRun,
  onSelectionChange
}: SqlEditorProps) {
  const fontSize = useSettingsStore((s) => s.editorFontSize)
  const wrap = useSettingsStore((s) => s.editorWrap)
  const resolved = useResolvedTheme()

  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onRunRef = useRef(onRun)
  const onSelectionChangeRef = useRef(onSelectionChange)

  const languageCompartment = useRef(new Compartment()).current
  const themeCompartment = useRef(new Compartment()).current
  const fontCompartment = useRef(new Compartment()).current
  const wrapCompartment = useRef(new Compartment()).current

  const initialRef = useRef({ fontSize, wrap, resolved, dialect })
  initialRef.current = { fontSize, wrap, resolved, dialect }

  onChangeRef.current = onChange
  onRunRef.current = onRun
  onSelectionChangeRef.current = onSelectionChange

  useEffect(() => {
    if (!hostRef.current) return
    const initial = initialRef.current

    const view = new EditorView({
      doc: value,
      parent: hostRef.current,
      extensions: [
        basicSetup,
        languageCompartment.of(sqlLanguageExtensions(initial.dialect)),
        baseTheme,
        syntaxHighlighting(highlightStyle),
        sqlSemanticHighlighter,
        themeCompartment.of(EditorView.darkTheme.of(initial.resolved === 'dark')),
        fontCompartment.of(fontTheme(initial.fontSize)),
        wrapCompartment.of(initial.wrap ? EditorView.lineWrapping : []),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              onRunRef.current()
              return true
            }
          }
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString())
          if (update.selectionSet || update.docChanged) {
            const range = update.state.selection.main
            onSelectionChangeRef.current(update.state.sliceDoc(range.from, range.to))
          }
        })
      ]
    })

    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // 编辑器按 Tab 实例化，外部 value 变化由下方 effect 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (active) viewRef.current?.requestMeasure()
  }, [active])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (value !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
    }
  }, [value])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: languageCompartment.reconfigure(sqlLanguageExtensions(dialect))
    })
  }, [dialect, languageCompartment])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompartment.reconfigure(EditorView.darkTheme.of(resolved === 'dark'))
    })
  }, [resolved, themeCompartment])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: fontCompartment.reconfigure(fontTheme(fontSize)) })
  }, [fontSize, fontCompartment])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : [])
    })
  }, [wrap, wrapCompartment])

  return <div ref={hostRef} className="h-full w-full overflow-hidden" />
}
