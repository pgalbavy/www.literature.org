interface Navigator {
  msMaxTouchPoints?: number;
}

// Reader Settings, owned by reader-settings.ts and shared with reader-mode.ts
interface ReaderSettings {
  width: "narrow" | "normal" | "wide";
  font: "open-sans" | "karla" | "literata" | "georgia" | "times" | "arial" | "verdana" | "opendyslexic";
  size: number;
  theme: "light" | "dark" | "system";
  lineSpacing: "normal" | "medium" | "double";
  resumeLastLocation: boolean;
  mode: "scroll" | "page";
  bookMode: boolean;
  letterKeys: boolean;
}

// detail of the "reader-settings-changed" window event
interface ReaderSettingsChange {
  settings: ReaderSettings;
  changed: (keyof ReaderSettings)[];
}

interface LiteratureReader {
  getSettings(): ReaderSettings;
  updateSettings(changes: Partial<ReaderSettings>, message?: string): void;
  visibleParagraph(): HTMLParagraphElement | undefined;
  visibleParagraphs(): HTMLParagraphElement[];
  ensureParagraphIds(): HTMLParagraphElement[];
  openSettings(): void;
}

interface Window {
  w3_open?: () => void;
  w3_close?: () => void;
  w3_toggle?: () => void;
  w3_nextPage?: () => void;
  w3_prevPage?: () => void;
  initializeReaderMode?: () => void;
  // Load a page of this site in place (page-loader.ts), so full screen
  // survives; falls back to a normal page load
  literatureNavigate?: (href: string, options?: { openAtEnd?: boolean }) => void;
  __literatureHomeClick?: () => void;
  initializeReaderSettings?: (drawer: HTMLElement | null) => void;
  literatureReader?: LiteratureReader;
  // Opening book files (import.ts, loaded when needed by loaders.ts)
  literatureImport?: {
    importFiles(files: File[], report: (message: string) => void, shell?: Document): Promise<string[]>;
    importInbox(report: (message: string) => void): Promise<void>;
  };
  // The My books page (my-books.ts, loaded when needed by loaders.ts)
  literatureShelf?: {
    show(): void;
    // Fills an Info dialog list (data-shelf-book / data-shelf-author)
    fillInfo(box: HTMLElement): void;
  };
}

// A book opened from a file on the reader's device (import.ts), as kept at
// /local/<id>/book.json in LOCAL_BOOKS_CACHE_NAME and listed on My books
// (my-books.ts)
interface LocalBookRecord {
  id: string;
  url: string;            // "/local/<id>/", its contents page
  title: string;
  author: string;
  language: string;
  format: string;         // "EPUB", "FB2", "HTML", "Text"
  direction?: "ltr" | "rtl";   // of its text (not kept before 2026-12-01: left to right)
  fileName: string;
  imported: string;       // ISO date
  chapters: { title: string; url: string }[];
  pages: string[];        // every address kept for it, pictures included
  size: number;           // bytes kept for it (not kept before 2026-12-01: my-books.ts adds it)
}

// From hugo/data/releases.json, written into the bundle (baseof.html)
declare const SITE_RELEASES: { version: string; date: string; notes: string[] }[];
