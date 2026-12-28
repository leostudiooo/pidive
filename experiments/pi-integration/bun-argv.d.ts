// SPDX-License-Identifier: MIT
// The transitively imported ../stream/demo.ts only needs Bun.argv.
// The local Pi workspace provides Node types but no @types/bun.
declare namespace Bun {
  const argv: string[]
}
