// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
// The transitively imported ../stream/demo.ts only needs Bun.argv.
// The local Pi workspace provides Node types but no @types/bun.
declare namespace Bun {
  const argv: string[]
}
