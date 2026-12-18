/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Slicer server URL when the web app is hosted elsewhere (e.g. Vercel + Render). */
  readonly VITE_API_URL?: string;
}
