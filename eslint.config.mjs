import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const eslintConfig = [
  // demo/ is a separate Next.js project with its own lint config. Build output and the
  // app's own runtime directory are not sources: linting them turned every packaging run
  // into thousands of errors.
  { ignores: ["demo/**", "dist/**", ".next/**", "runtime/**", "test-results/**", "out/**"] },
  ...coreWebVitals,
  ...typescript,
  {
    // The Electron main process and the build hooks are CommonJS by design: they are
    // loaded by Electron's or electron-builder's own runtime before any bundler exists,
    // so `require` is the correct form there.
    files: ["electron/**/*.cjs", "scripts/**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    rules: {
      "react-hooks/immutability": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
];

export default eslintConfig;
