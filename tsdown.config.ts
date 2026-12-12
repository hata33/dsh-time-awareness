import { defineConfig, type UserConfig } from 'tsdown'

/**
 * Build the published entry: one Node ESM file plus its bundled declarations.
 * `dependencies` and `peerDependencies` stay external, so the host resolves
 * them at runtime.
 */
const config: UserConfig = defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  dts: true,
  clean: true,
  fixedExtension: false,
})

export default config
