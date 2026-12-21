// Named documents saved on the host PC through store-server/server.mjs.
// The open document's name is in the URL (`?doc=<name>`), and while one is
// open every change is saved to it a moment later.
import {
  MainMenu,
  loadFromBlob,
  serializeAsJSON,
  useExcalidrawAPI,
} from "@excalidraw/excalidraw/index";
import React, { useCallback, useEffect, useRef, useState } from "react";

type DocInfo = { name: string; updated: string; size: number };

const API = "/api/docs";
const AUTOSAVE_MS = 1500;

export const cleanDocName = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/\.excalidraw$/, "")
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/^[-/]+|[-/]+$/g, "");

const docFromUrl = () =>
  cleanDocName(new URLSearchParams(window.location.search).get("doc") || "");

const setDocInUrl = (name: string | null) => {
  const url = new URL(window.location.href);
  if (name) {
    url.searchParams.set("doc", name);
  } else {
    url.searchParams.delete("doc");
  }
  window.history.replaceState(null, "", url.toString());
};

const docUrl = (name: string) =>
  `${API}/${name.split("/").map(encodeURIComponent).join("/")}`;

/** Holds the open document's name and saves to it; shared by the menu and the badge. */
let current: string | null = null;
const listeners = new Set<() => void>();
const setCurrent = (name: string | null) => {
  current = name;
  setDocInUrl(name);
  document.title = name ? `${name} · Excalidraw` : "Excalidraw";
  listeners.forEach((l) => l());
};

const useCurrent = () => {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return current;
};

let status = "";
const setStatus = (s: string) => {
  status = s;
  listeners.forEach((l) => l());
};

const loading = { current: false };

/** Save and open; no side effects of its own. */
export const useServerDocs = () => {
  const api = useExcalidrawAPI();

  const save = useCallback(
    async (name: string) => {
      if (!api) {
        return;
      }
      const json = serializeAsJSON(
        api.getSceneElements(),
        api.getAppState(),
        api.getFiles(),
        "local",
      );
      setStatus("saving…");
      const res = await fetch(docUrl(name), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: json,
      });
      if (!res.ok) {
        setStatus(`save failed (${res.status})`);
        throw new Error(`save failed: ${res.status}`);
      }
      setStatus(`saved ${new Date().toLocaleTimeString()}`);
    },
    [api],
  );

  const open = useCallback(
    async (name: string) => {
      if (!api) {
        return;
      }
      const res = await fetch(docUrl(name));
      if (!res.ok) {
        window.alert(`No document named "${name}".`);
        return;
      }
      loading.current = true;
      const blob = new Blob([await res.text()], { type: "application/json" });
      const scene = await loadFromBlob(blob, api.getAppState(), null);
      api.updateScene({
        elements: scene.elements,
        appState: { ...scene.appState, isLoading: false },
        captureUpdate: "NEVER" as any,
      });
      if (scene.files) {
        api.addFiles(Object.values(scene.files));
      }
      api.history.clear();
      setCurrent(name);
      setStatus("opened");
      window.setTimeout(() => {
        loading.current = false;
      }, 300);
    },
    [api],
  );

  return { save, open };
};

/** Mounted once (by the badge): opens `?doc=` on start and autosaves. */
const useServerDocsSync = () => {
  const api = useExcalidrawAPI();
  const { save, open } = useServerDocs();
  const saving = useRef<number | null>(null);
  // Open `?doc=` on start; save the open document a moment after each change.
  useEffect(() => {
    if (!api) {
      return;
    }
    const fromUrl = docFromUrl();
    if (fromUrl && current !== fromUrl) {
      open(fromUrl).catch(() => {});
    }
    let last = "";
    return api.onChange((elements) => {
      if (loading.current) {
        return;
      }
      if (!current) {
        // A drawing nobody named yet is still saved, as drafts/<date-time>,
        // from its first real edit (not the scene restored on load).
        const sig0 = elements.map((e) => `${e.id}:${e.version}`).join(",");
        const first = last === "";
        last = sig0;
        if (first || !elements.some((e) => !e.isDeleted)) {
          return;
        }
        last = "";
        const d = new Date();
        const pad = (n: number) => String(n).padStart(2, "0");
        setCurrent(
          `drafts/${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(
            d.getDate(),
          )}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`,
        );
      }
      const sig = elements.map((e) => `${e.id}:${e.version}`).join(",");
      if (sig === last) {
        return;
      }
      last = sig;
      if (saving.current) {
        window.clearTimeout(saving.current);
      }
      const name = current as string;
      saving.current = window.setTimeout(() => {
        save(name).catch(() => {});
      }, AUTOSAVE_MS);
    });
  }, [api, open, save]);
};

const DocsDialog: React.FC<{
  onPick: (name: string) => void;
  onClose: () => void;
}> = ({ onPick, onClose }) => {
  const [docs, setDocs] = useState<DocInfo[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(API)
      .then((r) => r.json())
      .then(setDocs)
      .catch((e) => setError(String(e)));
  }, []);
  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.35)",
        zIndex: 100,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "var(--island-bg-color, #fff)",
          color: "var(--text-primary-color, #1b1b1f)",
          borderRadius: 8,
          padding: 16,
          width: 420,
          maxHeight: "70vh",
          overflow: "auto",
          boxShadow: "0 8px 30px rgba(0,0,0,0.3)",
          fontFamily: "inherit",
        }}
      >
        <div style={{ fontWeight: 600, marginBottom: 8 }}>Open document</div>
        {error && <div>{error}</div>}
        {docs && docs.length === 0 && <div>No documents yet.</div>}
        {docs?.map((d) => (
          <button
            key={d.name}
            onClick={() => onPick(d.name)}
            style={{
              display: "flex",
              justifyContent: "space-between",
              width: "100%",
              padding: "8px 10px",
              margin: "2px 0",
              border: "1px solid var(--default-border-color, #ddd)",
              borderRadius: 6,
              background: "transparent",
              color: "inherit",
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <span>{d.name}</span>
            <span style={{ opacity: 0.6, fontSize: 12 }}>
              {new Date(d.updated).toLocaleString()}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

const askName = (initial = "") => {
  const raw = window.prompt(
    "Document name (letters, digits, - and _; use / for folders, e.g. icestation/demo-flow):",
    initial,
  );
  const name = raw ? cleanDocName(raw) : "";
  return name || null;
};

/** The "Documents" items for the main menu. */
export const ServerDocsMenuItems: React.FC = () => {
  const { save, open } = useServerDocs();
  const name = useCurrent();
  const [picking, setPicking] = useState(false);
  return (
    <>
      <MainMenu.Item onSelect={() => setPicking(true)}>
        Open document…
      </MainMenu.Item>
      <MainMenu.Item
        onSelect={() => {
          const target = name || askName();
          if (target) {
            save(target)
              .then(() => setCurrent(target))
              .catch((e) => window.alert(String(e)));
          }
        }}
      >
        {name ? `Save "${name}"` : "Save as document…"}
      </MainMenu.Item>
      {name && (
        <MainMenu.Item
          onSelect={() => {
            const target = askName(name);
            if (target) {
              save(target)
                .then(() => setCurrent(target))
                .catch((e) => window.alert(String(e)));
            }
          }}
        >
          Save as new document…
        </MainMenu.Item>
      )}
      {name && (
        <MainMenu.Item onSelect={() => setCurrent(null)}>
          Close document (stop autosave)
        </MainMenu.Item>
      )}
      {picking && (
        <DocsDialog
          onClose={() => setPicking(false)}
          onPick={(n) => {
            setPicking(false);
            open(n).catch((e) => window.alert(String(e)));
          }}
        />
      )}
    </>
  );
};

/** A small badge with the open document's name and save status. */
export const ServerDocsBadge: React.FC = () => {
  useServerDocsSync();
  const name = useCurrent();
  if (!name) {
    return null;
  }
  return (
    <div
      style={{
        position: "fixed",
        bottom: 8,
        left: "50%",
        transform: "translateX(-50%)",
        fontSize: 13,
        opacity: 0.85,
        padding: "2px 8px",
        borderRadius: 6,
        background: "var(--island-bg-color, rgba(255,255,255,0.8))",
        pointerEvents: "none",
        zIndex: 5,
      }}
    >
      {name} · autosaves · {status || "ready"}
    </div>
  );
};
