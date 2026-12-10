/// <reference types="vite/client" />
// Vite's client types declare CSS and asset imports (such as `import './index.css'`)
// and import.meta.env. TypeScript 6+ checks side-effect imports by default, so
// without this the CSS import in main.tsx fails to typecheck.
