// Markdown cards: an embeddable element whose `link` is `markdown://card`
// and whose raw Markdown source is plain text in `customData.markdown`.
// The editor draws it as HTML (marked + DOMPurify) over the canvas.
import { CaptureUpdateAction, MainMenu } from "@excalidraw/excalidraw/index";
import { useExcalidrawAPI } from "@excalidraw/excalidraw/index";
import { ROUNDNESS } from "@excalidraw/common";
import {
  MARKDOWN_CARD_LINK,
  isMarkdownCardElement,
  newElementWith,
  newEmbeddableElement,
} from "@excalidraw/element";
import DOMPurify from "dompurify";
import { marked } from "marked";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  ExcalidrawElement,
  ExcalidrawEmbeddableElement,
  NonDeleted,
} from "@excalidraw/element/types";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import "./MarkdownCards.scss";

const STARTER_MARKDOWN = `# Heading

- first point with **bold** and *italic*
- second point with \`code\`
- [ ] a task to tick
- [x] a finished task

1. one
2. two

[a link](https://excalidraw.com)
`;

const sourceOf = (element: ExcalidrawElement): string =>
  typeof element.customData?.markdown === "string"
    ? element.customData.markdown
    : "";

// --- rendering --------------------------------------------------------------

let hookInstalled = false;
const renderMarkdown = (source: string): string => {
  if (!hookInstalled) {
    hookInstalled = true;
    DOMPurify.addHook("afterSanitizeAttributes", (node) => {
      if (node.tagName === "INPUT") {
        // task boxes come out disabled; a click on a card ticks them
        node.removeAttribute("disabled");
      }
      if (node.tagName === "A") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    });
  }
  const raw = marked.parse(source, { async: false, gfm: true }) as string;
  return DOMPurify.sanitize(raw);
};

/** Flips the Nth `[ ]` / `[x]` task marker in the source, skipping code fences. */
const toggleTask = (source: string, index: number): string => {
  const lines = source.split("\n");
  let fenced = false;
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      continue;
    }
    const m = lines[i].match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/);
    if (m) {
      if (seen === index) {
        lines[i] = lines[i].replace(
          m[0],
          `${m[1]}${m[2] === " " ? "x" : " "}${m[3]}`,
        );
        break;
      }
      seen++;
    }
  }
  return lines.join("\n");
};

// --- shared state: API + the open editor ---------------------------------------

let apiRef: ExcalidrawImperativeAPI | null = null;
let editingId: string | null = null;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());

export const openMarkdownEditor = (id: string) => {
  editingId = id;
  notify();
};
const closeMarkdownEditor = () => {
  editingId = null;
  notify();
};

const setCardSource = (id: string, markdown: string) => {
  const api = apiRef;
  if (!api) {
    return;
  }
  api.updateScene({
    elements: api.getSceneElementsIncludingDeleted().map((el) =>
      el.id === id
        ? newElementWith(el, {
            customData: { ...el.customData, markdown },
          })
        : el,
    ),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
};

// --- props for <Excalidraw> ------------------------------------------------------

export const validateMarkdownEmbeddable = (url: string) =>
  url.startsWith("markdown://") ? true : undefined;

export const handleMarkdownDoubleClick = (
  element: NonDeleted<ExcalidrawEmbeddableElement>,
) => {
  if (isMarkdownCardElement(element)) {
    openMarkdownEditor(element.id);
    return true;
  }
  return false;
};

export const renderMarkdownEmbeddable = (
  element: NonDeleted<ExcalidrawEmbeddableElement>,
  appState: AppState,
) =>
  isMarkdownCardElement(element) ? (
    <MarkdownCard
      element={element}
      selected={
        appState.selectedElementIds[element.id] === true &&
        Object.keys(appState.selectedElementIds).length === 1
      }
    />
  ) : null;

const MarkdownCard = ({
  element,
  selected,
}: {
  element: ExcalidrawElement;
  selected: boolean;
}) => {
  const source = sourceOf(element);
  const html = useMemo(() => renderMarkdown(source), [source]);
  const bodyRef = useRef<HTMLDivElement>(null);

  const onClick = (event: React.MouseEvent) => {
    const target = event.target as HTMLElement;
    if (target instanceof HTMLInputElement && target.type === "checkbox") {
      const boxes = Array.from(
        bodyRef.current?.querySelectorAll('input[type="checkbox"]') ?? [],
      );
      const index = boxes.indexOf(target);
      if (index >= 0) {
        event.preventDefault();
        setCardSource(element.id, toggleTask(source, index));
      }
    }
  };

  return (
    <div className="markdown-card">
      <div
        ref={bodyRef}
        className="markdown-card__body"
        onClick={onClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {selected && (
        <button
          type="button"
          className="markdown-card__edit"
          onClick={() => openMarkdownEditor(element.id)}
          title="Edit Markdown (double-click or Enter)"
        >
          Edit
        </button>
      )}
    </div>
  );
};

// --- creating cards ----------------------------------------------------------

const createCard = (
  x: number,
  y: number,
  width: number,
  height: number,
  markdown: string,
) =>
  newEmbeddableElement({
    type: "embeddable",
    x,
    y,
    width,
    height,
    link: MARKDOWN_CARD_LINK,
    customData: { markdown },
    strokeColor: "#868e96",
    backgroundColor: "transparent",
    strokeWidth: 1,
    roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS },
  });

const addCard = (
  api: ExcalidrawImperativeAPI,
  card: ReturnType<typeof createCard>,
  removeIds: string[] = [],
) => {
  api.updateScene({
    elements: [
      ...api
        .getSceneElementsIncludingDeleted()
        .map((el) =>
          removeIds.includes(el.id)
            ? newElementWith(el, { isDeleted: true })
            : el,
        ),
      card,
    ],
    appState: { selectedElementIds: { [card.id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
};

export const insertMarkdownCard = (api: ExcalidrawImperativeAPI) => {
  const { scrollX, scrollY, zoom, width, height } = api.getAppState();
  const w = 360;
  const h = 280;
  const card = createCard(
    width / 2 / zoom.value - scrollX - w / 2,
    height / 2 / zoom.value - scrollY - h / 2,
    w,
    h,
    STARTER_MARKDOWN,
  );
  addCard(api, card);
  openMarkdownEditor(card.id);
};

/** @returns how many text elements were converted */
export const convertTextToMarkdownCard = (api: ExcalidrawImperativeAPI) => {
  const selected = api.getAppState().selectedElementIds;
  const texts = api
    .getSceneElements()
    .filter(
      (el) =>
        selected[el.id] &&
        el.type === "text" &&
        !(el as { containerId?: string | null }).containerId,
    );
  for (const text of texts) {
    const source =
      (text as { originalText?: string }).originalText ??
      (text as { text?: string }).text ??
      "";
    addCard(
      api,
      createCard(
        text.x - 16,
        text.y - 16,
        Math.max(text.width + 32, 240),
        Math.max(text.height + 32, 100),
        source,
      ),
      [text.id],
    );
  }
  return texts.length;
};

// --- menu + editor host --------------------------------------------------------------

const cardIcon = (
  <svg
    viewBox="0 0 24 24"
    width="1em"
    height="1em"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M7 15V9l2.5 3L12 9v6M15 9v6m0 0 2-2m-2 2-2-2" />
  </svg>
);

export const MarkdownMenuItems = () => {
  const api = useExcalidrawAPI();
  return (
    <>
      <MainMenu.Item
        icon={cardIcon}
        shortcut="Alt+Shift+M"
        onSelect={() => api && insertMarkdownCard(api)}
      >
        Insert Markdown card
      </MainMenu.Item>
      <MainMenu.Item
        icon={cardIcon}
        onSelect={() => {
          if (api && convertTextToMarkdownCard(api) === 0) {
            window.alert("Select a text element first.");
          }
        }}
      >
        Convert text to Markdown card
      </MainMenu.Item>
    </>
  );
};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** Put once inside <Excalidraw>: shortcuts and the editor dialog. */
export const MarkdownCardsHost = () => {
  const api = useExcalidrawAPI();
  const [, force] = useState(0);

  useEffect(() => {
    apiRef = api;
    return () => {
      apiRef = null;
    };
  }, [api]);

  useEffect(() => {
    const l = () => force((n) => n + 1);
    subs.add(l);
    return () => {
      subs.delete(l);
    };
  }, []);

  useEffect(() => {
    if (!api) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (editingId || isTyping(event.target)) {
        return;
      }
      if (event.altKey && event.shiftKey && event.code === "KeyM") {
        event.preventDefault();
        insertMarkdownCard(api);
      } else if (
        event.key === "Enter" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !api.getAppState().editingTextElement
      ) {
        const picked = api
          .getSceneElements()
          .filter((el) => api.getAppState().selectedElementIds[el.id]);
        if (picked.length === 1 && isMarkdownCardElement(picked[0])) {
          event.preventDefault();
          openMarkdownEditor(picked[0].id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [api]);

  if (!api || !editingId) {
    return null;
  }
  const card = api.getSceneElements().find((el) => el.id === editingId);
  if (!card || !isMarkdownCardElement(card)) {
    return null;
  }
  return (
    <MarkdownEditor
      key={card.id}
      initial={sourceOf(card)}
      onSave={(text) => {
        if (text !== sourceOf(card)) {
          setCardSource(card.id, text);
        }
        closeMarkdownEditor();
      }}
      onCancel={closeMarkdownEditor}
    />
  );
};

const MarkdownEditor = ({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}) => {
  const [text, setText] = useState(initial);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const preview = useMemo(() => renderMarkdown(text), [text]);

  useEffect(() => {
    areaRef.current?.focus();
  }, []);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        onSave(text);
      }
    },
    [onCancel, onSave, text],
  );

  return (
    <div className="markdown-editor__backdrop" onPointerDown={onCancel}>
      <div
        className="markdown-editor"
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="markdown-editor__title">Edit Markdown card</div>
        <div className="markdown-editor__panes">
          <textarea
            ref={areaRef}
            className="markdown-editor__text"
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
          />
          <div
            className="markdown-card__body markdown-editor__preview"
            dangerouslySetInnerHTML={{ __html: preview }}
          />
        </div>
        <div className="markdown-editor__actions">
          <span className="markdown-editor__hint">
            Ctrl+Enter saves, Esc cancels
          </span>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="markdown-editor__save"
            onClick={() => onSave(text)}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
};
