// The comment editor, bundled into public/_artc/vendor/comment-kit.js by `pnpm build`. It is ProseMirror with the
// Markdown schema: typing Markdown turns into formatting as you write (`**bold**`, `- ` lists, `# ` headings…), images
// are pasted or picked and uploaded, and the text is kept as Markdown. Comments are shown by the platform's own
// sanitizing renderer (public/_artc/preview.js), not by this module.
import MarkdownIt from 'markdown-it';
import { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
  wrappingInputRule,
} from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import {
  defaultMarkdownParser,
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
  schema as markdownSchema,
} from 'prosemirror-markdown';
import { Schema, Slice } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem } from 'prosemirror-schema-list';
import { EditorState, Plugin, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';

/** The Markdown schema plus strikethrough. */
export const schema = new Schema({
  nodes: markdownSchema.spec.nodes,
  marks: markdownSchema.spec.marks.addToEnd('strike', {
    parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }, { style: 'text-decoration=line-through' }],
    toDOM: () => ['del', 0],
  }),
});

const tokenizer = MarkdownIt('commonmark', { html: false }).enable('strikethrough');
const parser = new MarkdownParser(schema, tokenizer, {
  ...defaultMarkdownParser.tokens,
  s: { mark: 'strike' },
  // Comments are shown with single line breaks kept (like the plain-text comments they used to be).
  softbreak: { node: 'hard_break' },
});
const serializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    // `-` bullets, as people (and the input rule) write them.
    bullet_list: (state, node) => state.renderList(node, '  ', () => '- '),
  },
  {
    ...defaultMarkdownSerializer.marks,
    strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
  },
);

/** Markdown text to a document; null when it cannot be parsed. */
export function parseMarkdown(text) {
  try {
    return parser.parse(text);
  } catch {
    return null;
  }
}

export function toMarkdown(doc) {
  return serializer.serialize(doc).trim();
}

/** Plain text that is probably Markdown (pasted from an editor or an agent), rather than prose. */
export function looksLikeMarkdown(text) {
  return /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|---\s*$)|\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|~~[^~\n]+~~/.test(
    text,
  );
}

const { nodes, marks } = schema;

/** `**text**` → bold, and the like: the delimiters go, the mark stays. */
function markRule(pattern, markType) {
  return new InputRule(pattern, (state, match, start, end) => {
    const [whole, inner] = match;
    if (!inner) return null;
    const textStart = start + whole.indexOf(inner);
    const tr = state.tr;
    tr.delete(textStart + inner.length, end);
    tr.delete(start, textStart);
    tr.addMark(start, start + inner.length, markType.create());
    tr.removeStoredMark(markType);
    return tr;
  });
}

const URL_RE = /(?:^|\s)(https?:\/\/[^\s<>"'，。；：！？、）」』]+)\s$/;

function rules() {
  return inputRules({
    rules: [
      wrappingInputRule(/^\s*>\s$/, nodes.blockquote),
      wrappingInputRule(/^\s*([-+*])\s$/, nodes.bullet_list),
      wrappingInputRule(
        /^(\d+)\.\s$/,
        nodes.ordered_list,
        (match) => ({ order: Number(match[1]) }),
        (match, node) => node.childCount + node.attrs.order === Number(match[1]),
      ),
      textblockTypeInputRule(/^```$/, nodes.code_block),
      textblockTypeInputRule(/^(#{1,3})\s$/, nodes.heading, (match) => ({ level: match[1].length })),
      new InputRule(/^---$/, (state, _match, start) => {
        const $start = state.doc.resolve(start);
        if ($start.parent.type !== nodes.paragraph || $start.parent.textContent !== '--') return null;
        return state.tr.replaceRangeWith($start.before(), $start.after(), nodes.horizontal_rule.create());
      }),
      markRule(/\*\*([^*\s][^*]*[^*\s]|[^*\s])\*\*$/, marks.strong),
      markRule(/(?:^|[^*])\*([^*\s][^*]*[^*\s]|[^*\s])\*$/, marks.em),
      markRule(/~~([^~\s][^~]*[^~\s]|[^~\s])~~$/, marks.strike),
      markRule(/`([^`]+)`$/, marks.code),
      // [text](https://…) → a link.
      new InputRule(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/, (state, match, start, end) => {
        const [, label, href] = match;
        return state.tr.replaceWith(start, end, schema.text(label, [marks.link.create({ href })]));
      }),
      // An address followed by a space → a link.
      new InputRule(URL_RE, (state, match, _start, end) => {
        const href = match[1].replace(/[.,;:!?)]+$/, '');
        const from = end - match[1].length - 1;
        const to = from + href.length;
        if (state.doc.rangeHasMark(from, to, marks.link)) return null;
        return state.tr.addMark(from, to, marks.link.create({ href })).insertText(' ', end);
      }),
    ],
  });
}

function keys(onSubmit, onCancel) {
  const hardBreak = chainCommands(exitCode, (state, dispatch) => {
    dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
    return true;
  });
  return [
    keymap({
      'Mod-z': undo,
      'Shift-Mod-z': redo,
      'Mod-y': redo,
      Backspace: undoInputRule,
      'Mod-b': toggleMark(marks.strong),
      'Mod-i': toggleMark(marks.em),
      'Mod-e': toggleMark(marks.code),
      'Shift-Mod-x': toggleMark(marks.strike),
      'Shift-Enter': hardBreak,
      'Mod-Enter': () => {
        onSubmit?.();
        return true;
      },
      Escape: () => {
        onCancel?.();
        return Boolean(onCancel);
      },
      Enter: splitListItem(nodes.list_item),
      Tab: sinkListItem(nodes.list_item),
      'Shift-Tab': liftListItem(nodes.list_item),
      'Mod-]': sinkListItem(nodes.list_item),
      'Mod-[': liftListItem(nodes.list_item),
      'Shift-Ctrl-0': setBlockType(nodes.paragraph),
      'Mod->': wrapIn(nodes.blockquote),
    }),
    keymap(baseKeymap),
  ];
}

function placeholder(text) {
  return new Plugin({
    props: {
      decorations(state) {
        const { doc } = state;
        const empty = doc.childCount === 1 && doc.firstChild.isTextblock && doc.firstChild.content.size === 0;
        if (!empty) return null;
        return DecorationSet.create(doc, [
          Decoration.node(0, doc.firstChild.nodeSize, { class: 'is-empty', 'data-placeholder': text }),
        ]);
      },
    },
  });
}

/**
 * A comment editor.
 * - `upload(file)` stores an image and resolves with its path (`/api/v1/comment-images/…`).
 * - `isAllowedImage(src)`: images that may stay in pasted content (others are dropped).
 * - `onError(error)`: an upload failed.
 * Returns { dom, view, markdown(), isEmpty(), isUploading(), whenUploaded(), focus(), pickImage(), destroy() }.
 */
export function createEditor({
  initial = '',
  placeholder: hint = '',
  label = '',
  upload,
  isAllowedImage = () => false,
  onError = () => {},
  onSubmit,
  onCancel,
  onChange,
}) {
  const dom = document.createElement('div');
  dom.className = 'comment-editor';
  const pending = new Map();
  /** Uploads that failed since the last check: the comment should not go out without the writer seeing it. */
  let failures = 0;

  const insertImages = (view, files, at = null) => {
    for (const file of files) {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) continue;
      const local = URL.createObjectURL(file);
      const node = nodes.image.create({ src: local, alt: file.name?.replace(/\.[a-z0-9]+$/i, '') || 'image' });
      const { tr } = view.state;
      // An image after text starts on a line of its own.
      const $from = at === null ? tr.selection.$from : tr.doc.resolve(at);
      if (at !== null) tr.setSelection(TextSelection.near($from));
      if (tr.selection.$from.parentOffset > 0) tr.replaceSelectionWith(nodes.hard_break.create(), false);
      tr.replaceSelectionWith(node, false);
      view.dispatch(tr.scrollIntoView());
      const job = upload(file)
        .then((src) => replaceSrc(view, local, src))
        .catch((error) => {
          failures += 1;
          removeSrc(view, local);
          onError(error);
        })
        .finally(() => {
          pending.delete(local);
          URL.revokeObjectURL(local);
          dom.classList.toggle('is-uploading', pending.size > 0);
          onChange?.();
        });
      pending.set(local, job);
      dom.classList.add('is-uploading');
    }
  };

  const view = new EditorView(dom, {
    state: EditorState.create({
      doc: parseMarkdown(initial) ?? undefined,
      schema,
      plugins: [rules(), ...keys(() => onSubmit?.(), onCancel), history(), placeholder(hint)],
    }),
    attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, class: 'comment-editor-body' },
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
      if (tr.docChanged) onChange?.();
    },
    handlePaste(view, event) {
      const files = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'));
      const text = event.clipboardData?.getData('text/plain') ?? '';
      const html = event.clipboardData?.getData('text/html') ?? '';
      if (files.length > 0 && !text) {
        insertImages(view, files);
        return true;
      }
      // Text copied from an editor (no formatting) that reads like Markdown goes in as Markdown.
      if (text && (!html || !/<(b|strong|em|i|a|h\d|ul|ol|li|code|pre|blockquote|table)\b/i.test(html))) {
        if (looksLikeMarkdown(text)) {
          const doc = parseMarkdown(text);
          if (doc) {
            view.dispatch(view.state.tr.replaceSelection(new Slice(doc.content, 1, 1)).scrollIntoView());
            return true;
          }
        }
      }
      // A link pasted over selected text links it.
      if (/^https?:\/\/\S+$/.test(text.trim()) && !view.state.selection.empty) {
        const { from, to } = view.state.selection;
        view.dispatch(view.state.tr.addMark(from, to, marks.link.create({ href: text.trim() })));
        return true;
      }
      return false;
    },
    handleDrop(view, event) {
      const files = [...(event.dataTransfer?.files ?? [])].filter((file) => file.type.startsWith('image/'));
      if (files.length === 0) return false;
      event.preventDefault();
      const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
      insertImages(view, files, at);
      return true;
    },
    // Formatted paste keeps its structure, but not images from elsewhere: readers would load them from other sites.
    transformPasted(slice) {
      const strip = (fragment) => {
        const kept = [];
        fragment.forEach((node) => {
          if (node.type === nodes.image && !isAllowedImage(node.attrs.src)) {
            if (node.attrs.alt) kept.push(schema.text(`[${node.attrs.alt}]`));
            return;
          }
          kept.push(node.isLeaf ? node : node.copy(strip(node.content)));
        });
        return fragment.constructor.from(kept);
      };
      return new Slice(strip(slice.content), slice.openStart, slice.openEnd);
    },
    clipboardTextParser(text, $context) {
      const doc = parseMarkdown(text);
      if (doc && looksLikeMarkdown(text)) return new Slice(doc.content, 1, 1);
      // Plain text: blank lines separate paragraphs, single line breaks stay.
      const paragraphs = text.split(/\r?\n\s*\r?\n/).map((block) => {
        const parts = [];
        block.split(/\r?\n/).forEach((line, i) => {
          if (i > 0) parts.push(nodes.hard_break.create());
          if (line) parts.push(schema.text(line, $context.marks()));
        });
        return nodes.paragraph.create(null, parts);
      });
      return new Slice(schema.nodes.doc.create(null, paragraphs).content, 1, 1);
    },
  });

  function replaceSrc(view, from, to) {
    const { tr } = view.state;
    view.state.doc.descendants((node, pos) => {
      if (node.type === nodes.image && node.attrs.src === from) tr.setNodeMarkup(pos, null, { ...node.attrs, src: to });
    });
    if (tr.docChanged) view.dispatch(tr);
  }
  function removeSrc(view, src) {
    const ranges = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type === nodes.image && node.attrs.src === src) ranges.push(pos);
    });
    const { tr } = view.state;
    for (const pos of ranges.reverse()) tr.delete(pos, pos + 1);
    if (tr.docChanged) view.dispatch(tr);
  }

  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/png,image/jpeg,image/gif,image/webp';
  picker.multiple = true;
  picker.hidden = true;
  picker.addEventListener('change', () => {
    insertImages(view, [...(picker.files ?? [])]);
    picker.value = '';
    view.focus();
  });
  dom.append(picker);

  return {
    dom,
    view,
    markdown: () => toMarkdown(view.state.doc),
    isEmpty: () => view.state.doc.textContent.trim() === '' && !hasImage(view.state.doc),
    isUploading: () => pending.size > 0,
    takeFailures: () => {
      const count = failures;
      failures = 0;
      return count;
    },
    whenUploaded: () => Promise.allSettled([...pending.values()]),
    focus: () => view.focus(),
    pickImage: () => picker.click(),
    clear: () => {
      const { tr } = view.state;
      tr.replaceWith(0, tr.doc.content.size, nodes.paragraph.create());
      view.dispatch(tr);
    },
    destroy: () => view.destroy(),
  };
}

function hasImage(doc) {
  let found = false;
  doc.descendants((node) => {
    if (node.type === nodes.image) found = true;
    return !found;
  });
  return found;
}
